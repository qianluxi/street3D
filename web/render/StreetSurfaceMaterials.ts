import * as THREE from "three";

type PuddleBlob = {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rotation: number;
  strength: number;
};

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function canvasOf(size: number, fill: string): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.fillStyle = fill;
  context.fillRect(0, 0, size, size);
  return { canvas, context };
}

function wrappedEllipse(
  context: CanvasRenderingContext2D,
  size: number,
  blob: PuddleBlob,
  draw: (offsetX: number, offsetY: number) => void,
): void {
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const x = blob.x + ox * size;
      const y = blob.y + oy * size;
      if (x + blob.rx < 0 || x - blob.rx > size || y + blob.ry < 0 || y - blob.ry > size) continue;
      draw(x, y);
    }
  }
}

function drawBlobGradient(
  context: CanvasRenderingContext2D,
  size: number,
  blob: PuddleBlob,
  center: string,
  edge: string,
): void {
  wrappedEllipse(context, size, blob, (x, y) => {
    const radius = Math.max(blob.rx, blob.ry);
    const gradient = context.createRadialGradient(x, y, radius * 0.15, x, y, radius);
    gradient.addColorStop(0, center);
    gradient.addColorStop(0.62, center);
    gradient.addColorStop(1, edge);
    context.save();
    context.translate(x, y);
    context.rotate(blob.rotation);
    context.scale(blob.rx / radius, blob.ry / radius);
    context.translate(-x, -y);
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
    context.restore();
  });
}

function normalCanvasFromHeight(height: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const size = height.width;
  const source = height.getContext("2d")!.getImageData(0, 0, size, size).data;
  const { canvas, context } = canvasOf(size, "rgb(128,128,255)");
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

function configureTexture(texture: THREE.CanvasTexture, anisotropy: number, srgb: boolean): THREE.CanvasTexture {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = Math.min(8, Math.max(1, anisotropy));
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createSurfaceMaterial(
  kind: "ground" | "road",
  anisotropy: number,
): THREE.MeshStandardMaterial {
  const size = 512;
  const road = kind === "road";
  const random = seededRandom(road ? 0x51a7e11 : 0x2c8f19d);
  const base = road ? "#4d5758" : "#9ba69e";
  const aggregateLight = road ? "#778181" : "#c8cfc8";
  const aggregateDark = road ? "#30393b" : "#6e7b73";
  const { canvas: colorCanvas, context: color } = canvasOf(size, base);
  const { canvas: roughCanvas, context: rough } = canvasOf(size, road ? "#cfcfcf" : "#d3d3d3");
  const { canvas: heightCanvas, context: height } = canvasOf(size, "#808080");

  // Mineral aggregate: fine for the 8 m road tile, slightly broader for the 35 m ground tile.
  const speckles = road ? 9000 : 6500;
  for (let index = 0; index < speckles; index++) {
    const x = random() * size;
    const y = random() * size;
    const radius = 0.45 + random() * (road ? 1.35 : 2.1);
    const light = random() > 0.52;
    color.globalAlpha = 0.035 + random() * 0.085;
    color.fillStyle = light ? aggregateLight : aggregateDark;
    color.fillRect(x, y, radius * 2, radius * (0.5 + random()));
    rough.globalAlpha = 0.06 + random() * 0.1;
    rough.fillStyle = light ? "#e2e2e2" : "#9a9a9a";
    rough.fillRect(x, y, radius * 2, radius);
    const tone = light ? 142 + Math.round(random() * 26) : 112 - Math.round(random() * 24);
    height.globalAlpha = 0.08 + random() * 0.1;
    height.fillStyle = `rgb(${tone},${tone},${tone})`;
    height.fillRect(x, y, radius * 2, radius);
  }
  color.globalAlpha = 1;
  rough.globalAlpha = 1;
  height.globalAlpha = 1;

  // Large damp patches and shallow puddles inspired by Saltline's wet-ground roughness ramps:
  // dark wet albedo, smooth low roughness, flattened normal so sky reflections read as water.
  const blobs: PuddleBlob[] = [];
  const blobCount = road ? 11 : 15;
  for (let index = 0; index < blobCount; index++) {
    blobs.push({
      x: random() * size,
      y: random() * size,
      rx: (road ? 18 : 34) + random() * (road ? 34 : 58),
      ry: (road ? 10 : 22) + random() * (road ? 20 : 42),
      rotation: random() * Math.PI,
      strength: 0.55 + random() * 0.45,
    });
  }
  for (const blob of blobs) {
    drawBlobGradient(color, size, blob, `rgba(29,40,43,${0.2 + blob.strength * 0.22})`, "rgba(29,40,43,0)");
    drawBlobGradient(rough, size, blob, `rgba(35,35,35,${0.72 + blob.strength * 0.22})`, "rgba(124,124,124,0)");
    drawBlobGradient(height, size, blob, "rgba(128,128,128,.94)", "rgba(128,128,128,0)");
  }

  // Subtle broad dampness variation outside the standing water.
  for (let index = 0; index < 9; index++) {
    const x = random() * size;
    const y = random() * size;
    const radius = 70 + random() * 120;
    const gradient = color.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(42,55,55,${0.04 + random() * 0.05})`);
    gradient.addColorStop(1, "rgba(42,55,55,0)");
    color.fillStyle = gradient;
    color.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  const map = configureTexture(new THREE.CanvasTexture(colorCanvas), anisotropy, true);
  const roughnessMap = configureTexture(new THREE.CanvasTexture(roughCanvas), anisotropy, false);
  const normalMap = configureTexture(
    new THREE.CanvasTexture(normalCanvasFromHeight(heightCanvas, road ? 2.4 : 1.7)),
    anisotropy,
    false,
  );
  const repeat = road ? 1 : 140;
  map.repeat.set(repeat, repeat);
  roughnessMap.repeat.set(repeat, repeat);
  normalMap.repeat.set(repeat, repeat);

  const material = new THREE.MeshStandardMaterial({
    name: road ? "wet_road_puddle_pbr" : "wet_ground_puddle_pbr",
    map,
    roughnessMap,
    normalMap,
    normalScale: new THREE.Vector2(road ? 0.38 : 0.28, road ? 0.38 : 0.28),
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 1.2,
  });
  return material;
}

export function createWetStreetSurfaceMaterials(anisotropy: number): {
  ground: THREE.MeshStandardMaterial;
  road: THREE.MeshStandardMaterial;
} {
  return {
    ground: createSurfaceMaterial("ground", anisotropy),
    road: createSurfaceMaterial("road", anisotropy),
  };
}
