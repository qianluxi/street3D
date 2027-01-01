import * as THREE from "three";

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function canvasOf(width: number, height: number, fill?: string): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  if (fill) {
    context.fillStyle = fill;
    context.fillRect(0, 0, width, height);
  } else {
    context.clearRect(0, 0, width, height);
  }
  return { canvas, context };
}

function normalCanvasFromHeight(height: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const size = height.width;
  const source = height.getContext("2d")!.getImageData(0, 0, size, size).data;
  const { canvas, context } = canvasOf(size, size, "rgb(128,128,255)");
  const target = context.createImageData(size, size);
  const sample = (x: number, y: number): number => {
    const wx = (x + size) % size;
    const wy = (y + size) % size;
    return source[(wy * size + wx) * 4] / 255;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const length = Math.hypot(dx, dy, 1);
      const offset = (y * size + x) * 4;
      target.data[offset] = Math.round(((-dx / length) * 0.5 + 0.5) * 255);
      target.data[offset + 1] = Math.round(((dy / length) * 0.5 + 0.5) * 255);
      target.data[offset + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
      target.data[offset + 3] = 255;
    }
  }
  context.putImageData(target, 0, 0);
  return canvas;
}

function configureRepeatTexture(texture: THREE.CanvasTexture, anisotropy: number, srgb: boolean): THREE.CanvasTexture {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = Math.min(8, Math.max(1, anisotropy));
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Low-contrast continuous paving/asphalt base. Standing water is intentionally NOT drawn
 * here: repeating puddle silhouettes in a tiled texture caused visible periodic spots.
 */
function createBaseSurfaceMaterial(kind: "ground" | "road", anisotropy: number): THREE.MeshStandardMaterial {
  const size = 512;
  const road = kind === "road";
  const random = seededRandom(road ? 0x51a7e11 : 0x2c8f19d);
  const base = road ? "#535d5e" : "#9ba69e";
  const aggregateLight = road ? "#6f7a7b" : "#bcc6be";
  const aggregateDark = road ? "#3d4749" : "#7c8981";
  const { canvas: colorCanvas, context: color } = canvasOf(size, size, base);
  const { canvas: roughCanvas, context: rough } = canvasOf(size, size, road ? "#d4d4d4" : "#d7d7d7");
  const { canvas: heightCanvas, context: height } = canvasOf(size, size, "#808080");

  const speckles = road ? 8500 : 6000;
  for (let index = 0; index < speckles; index++) {
    const x = random() * size;
    const y = random() * size;
    const radius = 0.4 + random() * (road ? 1.15 : 1.7);
    const light = random() > 0.52;
    color.globalAlpha = 0.02 + random() * 0.05;
    color.fillStyle = light ? aggregateLight : aggregateDark;
    color.fillRect(x, y, radius * 2, radius * (0.5 + random()));
    rough.globalAlpha = 0.04 + random() * 0.07;
    rough.fillStyle = light ? "#dedede" : "#b0b0b0";
    rough.fillRect(x, y, radius * 2, radius);
    const tone = light ? 140 + Math.round(random() * 18) : 116 - Math.round(random() * 16);
    height.globalAlpha = 0.055 + random() * 0.07;
    height.fillStyle = `rgb(${tone},${tone},${tone})`;
    height.fillRect(x, y, radius * 2, radius);
  }
  color.globalAlpha = 1;
  rough.globalAlpha = 1;
  height.globalAlpha = 1;

  // Broad, very low-contrast damp variation only; no circular puddle silhouettes remain.
  for (let index = 0; index < 5; index++) {
    const x = random() * size;
    const y = random() * size;
    const radius = 110 + random() * 150;
    const gradient = color.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(48,60,60,${0.018 + random() * 0.018})`);
    gradient.addColorStop(1, "rgba(48,60,60,0)");
    color.fillStyle = gradient;
    color.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    const roughnessGradient = rough.createRadialGradient(x, y, 0, x, y, radius);
    roughnessGradient.addColorStop(0, `rgba(176,176,176,${0.08 + random() * 0.06})`);
    roughnessGradient.addColorStop(1, "rgba(176,176,176,0)");
    rough.fillStyle = roughnessGradient;
    rough.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  const map = configureRepeatTexture(new THREE.CanvasTexture(colorCanvas), anisotropy, true);
  const roughnessMap = configureRepeatTexture(new THREE.CanvasTexture(roughCanvas), anisotropy, false);
  const normalMap = configureRepeatTexture(
    new THREE.CanvasTexture(normalCanvasFromHeight(heightCanvas, road ? 1.35 : 1.0)),
    anisotropy,
    false,
  );
  // Lower tiling frequency than V1.4's 140 (78 m period instead of 35.7 m) plus much lower
  // contrast removes the repeated-spot reading while preserving near-field aggregate.
  const repeat = road ? 1 : 64;
  map.repeat.set(repeat, repeat);
  roughnessMap.repeat.set(repeat, repeat);
  normalMap.repeat.set(repeat, repeat);

  return new THREE.MeshStandardMaterial({
    name: road ? "wet_road_base_pbr" : "wet_ground_base_pbr",
    map,
    roughnessMap,
    normalMap,
    normalScale: new THREE.Vector2(road ? 0.22 : 0.16, road ? 0.22 : 0.16),
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 1.08,
  });
}

export function createWetStreetSurfaceMaterials(anisotropy: number): {
  ground: THREE.MeshStandardMaterial;
  road: THREE.MeshStandardMaterial;
} {
  return {
    ground: createBaseSurfaceMaterial("ground", anisotropy),
    road: createBaseSurfaceMaterial("road", anisotropy),
  };
}

export type WetnessOverlayStats = {
  puddles: number;
  dampPatches: number;
  widthM: number;
  heightM: number;
  canvasWidth: number;
  canvasHeight: number;
};

type WorldBounds = {
  minEast: number;
  maxEast: number;
  minNorth: number;
  maxNorth: number;
};

function drawSoftEllipse(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  radiusX: number,
  radiusY: number,
  rotation: number,
  centerColor: string,
  edgeColor: string,
): void {
  const radius = Math.max(radiusX, radiusY);
  const gradient = context.createRadialGradient(x, y, radius * 0.08, x, y, radius);
  gradient.addColorStop(0, centerColor);
  gradient.addColorStop(0.58, centerColor);
  gradient.addColorStop(1, edgeColor);
  context.save();
  context.translate(x, y);
  context.rotate(rotation);
  context.scale(radiusX / radius, radiusY / radius);
  context.translate(-x, -y);
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  context.restore();
}

/**
 * One non-tiling wetness overlay limited to the current scene bounds + small buffer.
 * Puddles are clustered irregularly along the route/curb and a few off-route damp patches;
 * there is no 5 km tiled pattern and no periodic repetition.
 */
export function createLocalWetnessOverlay(
  bounds: WorldBounds,
  routes: number[][][],
  anisotropy: number,
  paddingM = 36,
): { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial; stats: WetnessOverlayStats } {
  const minEast = bounds.minEast - paddingM;
  const maxEast = bounds.maxEast + paddingM;
  const minNorth = bounds.minNorth - paddingM;
  const maxNorth = bounds.maxNorth + paddingM;
  const widthM = Math.max(1, maxEast - minEast);
  const heightM = Math.max(1, maxNorth - minNorth);
  const canvasWidth = 1024;
  const canvasHeight = Math.max(256, Math.round((heightM / widthM) * canvasWidth));
  const pixelsPerMetreX = canvasWidth / widthM;
  const pixelsPerMetreY = canvasHeight / heightM;
  const toCanvas = (east: number, north: number): [number, number] => [
    (east - minEast) * pixelsPerMetreX,
    (maxNorth - north) * pixelsPerMetreY,
  ];

  const random = seededRandom(0x2f6e2b1);
  const { canvas: colorCanvas, context: color } = canvasOf(canvasWidth, canvasHeight);
  const { canvas: roughCanvas, context: rough } = canvasOf(canvasWidth, canvasHeight, "#dadada");
  let puddles = 0;
  let dampPatches = 0;

  const lateralChoices = [-2.4, -1.1, 0.5, 1.8, 3.6, -3.7, 4.55, -4.7];
  for (const line of routes) {
    if (!line || line.length < 2) continue;
    let cumulative = 0;
    for (let index = 0; index < line.length - 1; index++) {
      const a = line[index];
      const b = line[index + 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      if (length < 0.2) continue;
      const tx = dx / length;
      const ty = dy / length;
      const nx = -ty;
      const ny = tx;
      const spacing = 11.5;
      const first = spacing * 0.45 - (cumulative % spacing);
      for (let along = first; along < length; along += spacing) {
        const serial = Math.round((cumulative + along) / spacing);
        // Roughly one in three samples gets a puddle: sparse, not wall-to-wall wetness.
        if ((serial * 7 + 3) % 10 >= 3) continue;
        const lateral = lateralChoices[(serial * 5 + 1) % lateralChoices.length];
        const east = a[0] + tx * along + nx * lateral;
        const north = a[1] + ty * along + ny * lateral;
        const [px, py] = toCanvas(east, north);
        const baseRadiusX = (0.9 + random() * 1.7) * pixelsPerMetreX;
        const baseRadiusY = (0.55 + random() * 1.05) * pixelsPerMetreY;
        const rotation = Math.atan2(ty, tx) + (random() - 0.5) * 0.8;
        const strength = 0.55 + random() * 0.35;
        // Irregular multi-lobe clusters avoid the repeated circular stamp look.
        for (let lobe = 0; lobe < 4; lobe++) {
          const shift = (lobe - 1.5) * baseRadiusX * 0.42;
          const lx = px + Math.cos(rotation) * shift + (random() - 0.5) * baseRadiusX * 0.24;
          const ly = py + Math.sin(rotation) * shift + (random() - 0.5) * baseRadiusY * 0.3;
          const rx = baseRadiusX * (0.58 + random() * 0.42);
          const ry = baseRadiusY * (0.68 + random() * 0.5);
          const lerp = lobe === 0 ? 1 : 0.72;
          drawSoftEllipse(
            color,
            lx,
            ly,
            rx,
            ry,
            rotation + (random() - 0.5) * 0.5,
            `rgba(39,52,55,${(0.24 + strength * 0.16) * lerp})`,
            "rgba(39,52,55,0)",
          );
          drawSoftEllipse(
            rough,
            lx,
            ly,
            rx,
            ry,
            rotation + (random() - 0.5) * 0.5,
            `rgba(48,48,48,${0.8 * lerp})`,
            "rgba(122,122,122,0)",
          );
        }
        puddles += 1;
      }

      // A few broad, very faint damp patches off the carriageway (not standing water).
      const patchCount = length > 55 ? 1 : 0;
      for (let patch = 0; patch < patchCount; patch++) {
        const along = length * (0.3 + random() * 0.45);
        const side = random() > 0.5 ? 1 : -1;
        const lateral = side * (8 + random() * 10);
        const east = a[0] + tx * along + nx * lateral;
        const north = a[1] + ty * along + ny * lateral;
        const [px, py] = toCanvas(east, north);
        const rx = (4.5 + random() * 4.5) * pixelsPerMetreX;
        const ry = (2.8 + random() * 3.2) * pixelsPerMetreY;
        drawSoftEllipse(color, px, py, rx, ry, random() * Math.PI, "rgba(49,62,62,.06)", "rgba(49,62,62,0)");
        drawSoftEllipse(rough, px, py, rx, ry, random() * Math.PI, "rgba(170,170,170,.25)", "rgba(170,170,170,0)");
        dampPatches += 1;
      }
      cumulative += length;
    }
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.name = "local_wetness_rgba";
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = Math.min(8, Math.max(1, anisotropy));
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.name = "local_wetness_roughness";
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = Math.min(8, Math.max(1, anisotropy));
  roughnessMap.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    name: "local_wet_puddles_overlay",
    map,
    roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
    envMapIntensity: 1.25,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const geometry = new THREE.PlaneGeometry(widthM, heightM).rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "local_wet_puddles_overlay";
  mesh.position.set((minEast + maxEast) * 0.5, 0.095, -(minNorth + maxNorth) * 0.5);
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  mesh.userData.visualOnly = true;
  mesh.userData.visualOrigin = "procedural_local_wetness";
  mesh.userData.notSurveyed = true;
  mesh.userData.modifiesAuthoritativeData = false;

  return {
    mesh,
    material,
    stats: {
      puddles,
      dampPatches,
      widthM: Math.round(widthM * 10) / 10,
      heightM: Math.round(heightM * 10) / 10,
      canvasWidth,
      canvasHeight,
    },
  };
}
