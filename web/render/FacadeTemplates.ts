import * as THREE from "three";

export type FacadeCategory = "residential" | "commercial" | "public" | "generic";

type FacadePalette = {
  wall: string;
  noise: string;
  joint: string;
  accent: string;
  style: "plaster" | "tile" | "curtain" | "stone";
};

const PALETTES: Record<FacadeCategory, FacadePalette[]> = {
  residential: [
    { wall: "#d7c9b5", noise: "#b7aa97", joint: "#948b7e", accent: "#c5b59e", style: "plaster" },
    { wall: "#d2c5b5", noise: "#ad9f8e", joint: "#877d71", accent: "#bfae99", style: "tile" },
    { wall: "#cec4b2", noise: "#aaa08e", joint: "#8c8376", accent: "#b9ab98", style: "plaster" },
  ],
  commercial: [
    { wall: "#a6b2b7", noise: "#7f9098", joint: "#607078", accent: "#c3ccd0", style: "curtain" },
    { wall: "#9daab0", noise: "#74868f", joint: "#586970", accent: "#b9c4c9", style: "curtain" },
    { wall: "#adb5b4", noise: "#889494", joint: "#667272", accent: "#c6cdcb", style: "stone" },
  ],
  public: [
    { wall: "#cfbea4", noise: "#b09e82", joint: "#887862", accent: "#ddccb2", style: "stone" },
    { wall: "#cbb99d", noise: "#aa987e", joint: "#81715d", accent: "#d8c5a8", style: "stone" },
    { wall: "#d3c1a8", noise: "#b19f87", joint: "#8b7964", accent: "#e0ceb5", style: "plaster" },
  ],
  generic: [
    { wall: "#c5c5bb", noise: "#a1a39a", joint: "#7d8079", accent: "#d0d0c6", style: "plaster" },
    { wall: "#bdc0b8", noise: "#989d96", joint: "#747a74", accent: "#c9cbc3", style: "plaster" },
    { wall: "#c9c7bc", noise: "#a3a196", joint: "#7d7e76", accent: "#d2d0c5", style: "tile" },
  ],
};

const textureCache = new Map<string, HTMLCanvasElement>();
const materialCache = new Map<string, THREE.MeshStandardMaterial>();

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function drawFacadeTexture(category: FacadeCategory, variant: number): HTMLCanvasElement {
  const cacheKey = `${category}-${variant}`;
  const cached = textureCache.get(cacheKey);
  if (cached) return cached;
  const palette = PALETTES[category][variant % PALETTES[category].length];
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d")!;
  const random = seededRandom(0x9e3779b9 ^ (variant * 2654435761) ^ category.length * 7919);

  context.fillStyle = palette.wall;
  context.fillRect(0, 0, 512, 512);

  // Subtle plaster/stone mineral variation.
  for (let index = 0; index < 1500; index++) {
    const x = random() * 512;
    const y = random() * 512;
    const size = 1 + random() * 5;
    context.fillStyle = palette.noise;
    context.globalAlpha = 0.018 + random() * 0.04;
    context.fillRect(x, y, size, size * (0.4 + random()));
  }
  context.globalAlpha = 1;

  if (palette.style === "tile") {
    // Small exterior mosaic tiles, deliberately low contrast.
    for (let y = 0; y < 512; y += 24) {
      context.fillStyle = "rgba(70,65,58,.12)";
      context.fillRect(0, y, 512, 1);
      const offset = (y / 24) % 2 === 0 ? 0 : 18;
      for (let x = offset; x < 512; x += 36) context.fillRect(x, y, 1, 24);
    }
  } else if (palette.style === "stone") {
    for (let y = 0; y < 512; y += 64) {
      context.fillStyle = "rgba(70,62,52,.16)";
      context.fillRect(0, y, 512, 2);
      const offset = (y / 64) % 2 === 0 ? 0 : 64;
      for (let x = offset; x < 512; x += 128) context.fillRect(x, y, 2, 64);
    }
    const gradient = context.createLinearGradient(0, 0, 512, 0);
    gradient.addColorStop(0, "rgba(255,255,255,.05)");
    gradient.addColorStop(0.55, "rgba(255,255,255,0)");
    gradient.addColorStop(1, "rgba(50,45,40,.06)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 512, 512);
  } else if (palette.style === "curtain") {
    context.fillStyle = "rgba(245,250,252,.11)";
    context.fillRect(0, 0, 512, 60);
    for (let x = 0; x < 512; x += 64) {
      context.fillStyle = "rgba(42,53,59,.23)";
      context.fillRect(x, 0, 3, 512);
      context.fillStyle = "rgba(235,244,247,.09)";
      context.fillRect(x + 4, 0, 2, 512);
    }
  }

  // Expansion joints and a restrained floor slab shadow. The vertical texture period is
  // mapped to one floor, so this line lands at each slab boundary.
  context.fillStyle = palette.joint;
  context.globalAlpha = 0.28;
  context.fillRect(0, 490, 512, 22);
  context.globalAlpha = 1;
  context.fillStyle = "rgba(255,255,255,.18)";
  context.fillRect(0, 486, 512, 4);
  context.fillStyle = palette.joint;
  context.globalAlpha = 0.22;
  context.fillRect(0, 0, 5, 512);
  context.fillRect(507, 0, 5, 512);
  context.globalAlpha = 1;

  // Sparse vertical weathering streaks.
  for (let index = 0; index < 10; index++) {
    const x = 20 + random() * 472;
    const width = 2 + random() * 9;
    const top = random() * 160;
    const length = 100 + random() * 300;
    const gradient = context.createLinearGradient(0, top, 0, top + length);
    gradient.addColorStop(0, "rgba(60,57,52,.10)");
    gradient.addColorStop(1, "rgba(60,57,52,0)");
    context.fillStyle = gradient;
    context.fillRect(x, top, width, length);
  }
  // Slight lower-wall splash darkening.
  const splash = context.createLinearGradient(0, 410, 0, 486);
  splash.addColorStop(0, "rgba(55,58,52,0)");
  splash.addColorStop(1, "rgba(55,58,52,.10)");
  context.fillStyle = splash;
  context.fillRect(0, 410, 512, 76);

  // Subtle bevel-like highlight on upper-left surfaces.
  context.strokeStyle = palette.accent;
  context.globalAlpha = 0.18;
  context.lineWidth = 3;
  context.strokeRect(2, 2, 508, 508);
  context.globalAlpha = 1;
  textureCache.set(cacheKey, canvas);
  return canvas;
}

export function facadeModuleWidth(category: FacadeCategory): number {
  return category === "commercial" ? 2.8 : category === "public" ? 3.6 : category === "residential" ? 3.2 : 3.4;
}

export function createFacadeWallMaterial(
  category: FacadeCategory,
  variant: number,
  _floorHeight: number,
  anisotropy: number,
): THREE.MeshStandardMaterial {
  // A shared 3.15 m texture module keeps GPU texture reuse high. Instanced windows and
  // balconies still use the building's recorded/decorative floor plan.
  const normalizedFloorHeight = Math.max(2.8, Math.min(3.4, 3.15));
  const materialKey = `${category}-${variant}`;
  const cached = materialCache.get(materialKey);
  if (cached) return cached;
  const canvas = drawFacadeTexture(category, variant);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = Math.min(4, Math.max(1, anisotropy));
  map.repeat.set(1 / facadeModuleWidth(category), 1 / normalizedFloorHeight);
  // ExtrudeGeometry side-wall V is 1 - height. This offset places a slab line at ground 0.
  map.offset.set(0, -1 / normalizedFloorHeight);
  map.needsUpdate = true;
  const material = new THREE.MeshStandardMaterial({
    map,
    color: "#ffffff",
    roughness: 0.86,
    metalness: category === "commercial" ? 0.06 : 0.015,
  });
  materialCache.set(materialKey, material);
  return material;
}
