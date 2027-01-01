import * as THREE from "three";

export type StreetPostProcessor = {
  render(scene: THREE.Scene, camera: THREE.Camera, timeSeconds: number): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
  postPassCalls: number;
};

const vertexShader = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  uniform float uTime;
  uniform float uExposure;
  uniform float uVignette;
  uniform float uGrain;
  uniform float uSharpen;
  uniform float uGlow;
  uniform float uAspect;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float gradeLuma(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
  }

  vec3 acesFilmic(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  vec3 linearToSrgb(vec3 color) {
    vec3 low = color * 12.92;
    vec3 high = 1.055 * pow(max(color, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    return mix(low, high, step(vec3(0.0031308), color));
  }

  void main() {
    vec3 center = texture2D(tDiffuse, vUv).rgb;
    vec3 nw = texture2D(tDiffuse, vUv + vec2(-1.0, -1.0) * uTexel).rgb;
    vec3 ne = texture2D(tDiffuse, vUv + vec2(1.0, -1.0) * uTexel).rgb;
    vec3 sw = texture2D(tDiffuse, vUv + vec2(-1.0, 1.0) * uTexel).rgb;
    vec3 se = texture2D(tDiffuse, vUv + vec2(1.0, 1.0) * uTexel).rgb;

    // Light unsharp mask on the linear HDR image, mirroring Saltline's final-pass approach
    // while MSAA (samples=4) carries edge antialiasing before tone mapping.
    vec3 blur = (nw + ne + sw + se) * 0.25;
    vec3 color = center + (center - blur) * uSharpen;

    // Budge-free single-pass highlight glow: four wide taps replace an expensive bloom chain.
    vec3 wide = (
      texture2D(tDiffuse, vUv + vec2(3.2, 0.0) * uTexel).rgb
      + texture2D(tDiffuse, vUv + vec2(-3.2, 0.0) * uTexel).rgb
      + texture2D(tDiffuse, vUv + vec2(0.0, 3.2) * uTexel).rgb
      + texture2D(tDiffuse, vUv + vec2(0.0, -3.2) * uTexel).rgb
    ) * 0.25;
    color += max(wide - vec3(1.15), vec3(0.0)) * uGlow;

    color = acesFilmic(max(color, vec3(0.0)) * uExposure);
    color = clamp((color - vec3(0.18)) * 1.055 + vec3(0.18), vec3(0.0), vec3(1.0));

    // Restrained urban grade: cool shade, slightly warm daylight highlights, modest saturation.
    float l = gradeLuma(color);
    color = mix(vec3(l), color, 1.055);
    vec3 shadowTint = vec3(0.985, 0.997, 1.028);
    vec3 highlightTint = vec3(1.032, 1.006, 0.968);
    color *= mix(shadowTint, highlightTint, smoothstep(0.18, 0.86, l));

    color = linearToSrgb(clamp(color, 0.0, 1.0));

    // Saltline-style vignette, animated luminance-weighted grain and sub-LSB dithering.
    vec2 centered = (vUv - 0.5) * vec2(uAspect, 1.0);
    float radius = length(centered);
    float vignette = smoothstep(0.34, 0.92, radius);
    color *= 1.0 - uVignette * vignette * vignette;

    vec2 seed = gl_FragCoord.xy + fract(uTime * vec2(7.31, 3.17)) * vec2(311.7, 173.3);
    float grain = hash12(seed) + hash12(seed + 57.3) - 1.0;
    float srgbLum = gradeLuma(color);
    color += grain * uGrain * mix(1.0, 0.32, smoothstep(0.25, 0.9, srgbLum)) * (0.35 + 0.65 * smoothstep(0.0, 0.08, srgbLum));
    color += (hash12(gl_FragCoord.xy * 1.37 + 11.0) + hash12(gl_FragCoord.xy * 0.71 + 3.0) - 1.0) / 255.0;

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
  }
`;

/**
 * Street-only post pipeline: linear HDR scene -> 4x MSAA target -> one full-screen final pass
 * (tone mapping, mild unsharp/glow, grade, vignette, grain, dither). Data mode still renders
 * directly to the canvas so evidence colors are not graded.
 */
export function createStreetPostProcessor(renderer: THREE.WebGLRenderer): StreetPostProcessor {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 4,
  });
  target.texture.name = "street_post_hdr_msaa";

  const material = new THREE.ShaderMaterial({
    name: "street_final_grade",
    uniforms: {
      tDiffuse: { value: target.texture },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uExposure: { value: 1.02 },
      uVignette: { value: 0.16 },
      uGrain: { value: 0.0065 },
      uSharpen: { value: 0.22 },
      uGlow: { value: 0.10 },
      uAspect: { value: 1 },
    },
    vertexShader,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  const postScene = new THREE.Scene();
  postScene.add(quad);
  const postCamera = new THREE.Camera();

  return {
    postPassCalls: 1,
    render(scene, camera, timeSeconds) {
      material.uniforms.uTime.value = timeSeconds;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(postScene, postCamera);
    },
    setSize(width, height, pixelRatio) {
      const renderWidth = Math.max(1, Math.round(width * pixelRatio));
      const renderHeight = Math.max(1, Math.round(height * pixelRatio));
      target.setSize(renderWidth, renderHeight);
      material.uniforms.uTexel.value.set(1 / renderWidth, 1 / renderHeight);
      material.uniforms.uAspect.value = width / Math.max(1, height);
    },
    dispose() {
      target.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
