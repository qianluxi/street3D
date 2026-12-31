import * as THREE from "three";

/**
 * Procedural outdoor reflection environment: daylight sky dome, sun disc, matte ground and a
 * ring of muted building silhouettes. It intentionally replaces RoomEnvironment (an indoor
 * product/studio lighting rig) for street-facing glazing response. No external HDRI is used.
 */
export function createOutdoorEnvironmentTexture(pmremGenerator: THREE.PMREMGenerator): THREE.Texture {
  const environment = new THREE.Scene();
  const resources: Array<{ dispose(): void }> = [];

  const skyMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      zenith: { value: new THREE.Color("#6f9fc3") },
      horizon: { value: new THREE.Color("#e4ece8") },
      ground: { value: new THREE.Color("#77857c") },
    },
    vertexShader: `
      varying vec3 vDirection;
      void main() {
        vDirection = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 zenith;
      uniform vec3 horizon;
      uniform vec3 ground;
      varying vec3 vDirection;
      void main() {
        float h = normalize(vDirection).y;
        vec3 color = h >= 0.0
          ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.58))
          : mix(horizon, ground, clamp(-h * 4.5, 0.0, 1.0));
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 18), skyMaterial);
  environment.add(dome);
  resources.push(dome.geometry, skyMaterial);

  const groundGeometry = new THREE.CircleGeometry(92, 48).rotateX(-Math.PI / 2);
  const groundMaterial = new THREE.MeshBasicMaterial({ color: "#89958b" });
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  ground.position.y = -1.2;
  environment.add(ground);
  resources.push(groundGeometry, groundMaterial);

  const sunGeometry = new THREE.SphereGeometry(5.4, 20, 14);
  const sunMaterial = new THREE.MeshBasicMaterial({ color: "#fff2c9" });
  const sun = new THREE.Mesh(sunGeometry, sunMaterial);
  sun.position.set(-28, 46, 26);
  environment.add(sun);
  resources.push(sunGeometry, sunMaterial);

  const silhouetteColors = ["#aeb7b2", "#9da9a6", "#b8b3a6", "#919d9d", "#c1b8a8", "#a5aaa1"];
  for (let index = 0; index < 28; index++) {
    const angle = (index / 28) * Math.PI * 2 + (index % 3) * 0.04;
    const radius = 48 + ((index * 17) % 23);
    const width = 7 + ((index * 11) % 10);
    const depth = 6 + ((index * 7) % 7);
    const height = 7 + ((index * 19) % 22);
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const material = new THREE.MeshBasicMaterial({ color: silhouetteColors[index % silhouetteColors.length] });
    const block = new THREE.Mesh(geometry, material);
    block.position.set(Math.cos(angle) * radius, height * 0.5 - 1.2, Math.sin(angle) * radius);
    block.rotation.y = -angle;
    environment.add(block);
    resources.push(geometry, material);
  }

  const target = pmremGenerator.fromScene(environment, 0.045, 0.1, 150);
  environment.clear();
  resources.forEach((resource) => resource.dispose());
  return target.texture;
}
