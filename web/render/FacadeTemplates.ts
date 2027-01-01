import * as THREE from "three";

export type FacadeCategory = "residential" | "commercial" | "public" | "generic";

export type FacadeTemplate = {
  name: string;
  baySpacing: number;
  windowWidthRatio: number;
  windowHeightRatio: number;
  maxWindowHeight: number;
  minMullionWidth: number;
  stringCourses: boolean;
  stairCore: boolean;
  sunshades: boolean;
};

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

const FACADE_TEMPLATES: Record<FacadeCategory, FacadeTemplate[]> = {
  residential: [
    {
      name: "residential-plaster-casement",
      baySpacing: 3.2,
      windowWidthRatio: 0.52,
      windowHeightRatio: 0.5,
      maxWindowHeight: 1.5,
      minMullionWidth: 1.04,
      stringCourses: true,
      stairCore: true,
      sunshades: false,
    },
    {
      name: "residential-tile-ribbon",
      baySpacing: 3.05,
      windowWidthRatio: 0.48,
      windowHeightRatio: 0.48,
      maxWindowHeight: 1.45,
      minMullionWidth: 1.0,
      stringCourses: true,
      stairCore: true,
      sunshades: false,
    },
    {
      name: "residential-plaster-balanced",
      baySpacing: 3.35,
      windowWidthRatio: 0.56,
      windowHeightRatio: 0.53,
      maxWindowHeight: 1.6,
      minMullionWidth: 1.08,
      stringCourses: true,
      stairCore: true,
      sunshades: false,
    },
  ],
  commercial: [
    {
      name: "commercial-curtain-grid",
      baySpacing: 2.8,
      windowWidthRatio: 0.84,
      windowHeightRatio: 0.72,
      maxWindowHeight: 2.35,
      minMullionWidth: 0.9,
      stringCourses: true,
      stairCore: false,
      sunshades: false,
    },
    {
      name: "commercial-curtain-ribbon",
      baySpacing: 3.0,
      windowWidthRatio: 0.8,
      windowHeightRatio: 0.68,
      maxWindowHeight: 2.2,
      minMullionWidth: 0.95,
      stringCourses: true,
      stairCore: false,
      sunshades: false,
    },
    {
      name: "commercial-stone-office",
      baySpacing: 3.2,
      windowWidthRatio: 0.62,
      windowHeightRatio: 0.58,
      maxWindowHeight: 1.9,
      minMullionWidth: 1.05,
      stringCourses: true,
      stairCore: false,
      sunshades: false,
    },
  ],
  public: [
    {
      name: "public-stone-horizontal",
      baySpacing: 3.6,
      windowWidthRatio: 0.58,
      windowHeightRatio: 0.56,
      maxWindowHeight: 1.8,
      minMullionWidth: 1.1,
      stringCourses: true,
      stairCore: false,
      sunshades: true,
    },
    {
      name: "public-stone-combination",
      baySpacing: 3.8,
      windowWidthRatio: 0.62,
      windowHeightRatio: 0.58,
      maxWindowHeight: 1.9,
      minMullionWidth: 1.1,
      stringCourses: true,
      stairCore: false,
      sunshades: true,
    },
    {
      name: "public-plaster-horizontal",
      baySpacing: 3.4,
      windowWidthRatio: 0.55,
      windowHeightRatio: 0.55,
      maxWindowHeight: 1.8,
      minMullionWidth: 1.05,
      stringCourses: true,
      stairCore: false,
      sunshades: true,
    },
  ],
  generic: [
    {
      name: "generic-neutral-a",
      baySpacing: 3.4,
      windowWidthRatio: 0.46,
      windowHeightRatio: 0.44,
      maxWindowHeight: 1.35,
      minMullionWidth: 1.1,
      stringCourses: false,
      stairCore: false,
      sunshades: false,
    },
    {
      name: "generic-neutral-b",
      baySpacing: 3.6,
      windowWidthRatio: 0.42,
      windowHeightRatio: 0.42,
      maxWindowHeight: 1.3,
      minMullionWidth: 1.1,
      stringCourses: false,
      stairCore: false,
      sunshades: false,
    },
    {
      name: "generic-neutral-c",
      baySpacing: 3.25,
      windowWidthRatio: 0.48,
      windowHeightRatio: 0.45,
      maxWindowHeight: 1.38,
      minMullionWidth: 1.1,
      stringCourses: false,
      stairCore: false,
      sunshades: false,
    },
  ],
};

export function getFacadeTemplate(category: FacadeCategory, variant: number): FacadeTemplate {
  const templates = FACADE_TEMPLATES[category];
  return templates[variant % templates.length];
}

const textureCache = new Map<string, HTMLCanvasElement>();
const auxiliaryCache = new Map<string, { roughness: HTMLCanvasElement; normal: HTMLCanvasElement; ao: HTMLCanvasElement }>();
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

function createAuxiliaryCanvas(size: number, fill: string): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.fillStyle = fill;
  context.fillRect(0, 0, size, size);
  return { canvas, context };
}

function normalCanvasFromHeight(height: HTMLCanvasElement, strength = 2.2): HTMLCanvasElement {
  const size = height.width;
  const source = height.getContext("2d")!.getImageData(0, 0, size, size).data;
  const { canvas, context } = createAuxiliaryCanvas(size, "rgb(128,128,255)");
  const target = context.createImageData(size, size);
  const sample = (x: number, y: number): number => {
    const wrappedX = (x + size) % size;
    const wrappedY = (y + size) % size;
    return source[(wrappedY * size + wrappedX) * 4] / 255;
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

function drawAuxiliaryTextures(category: FacadeCategory, variant: number) {
  const cacheKey = `${category}-${variant}`;
  const cached = auxiliaryCache.get(cacheKey);
  if (cached) return cached;
  const palette = PALETTES[category][variant % PALETTES[category].length];
  const size = 256;
  const random = seededRandom((0x85ebca6b ^ variant * 2246822519 ^ category.length * 3266489917) >>> 0);
  const roughness = createAuxiliaryCanvas(size, palette.style === "curtain" ? "#b8b8b8" : palette.style === "stone" ? "#dddddd" : "#d2d2d2");
  const height = createAuxiliaryCanvas(size, "#808080");
  const ao = createAuxiliaryCanvas(size, "#f2f2f2");

  for (let index = 0; index < 850; index++) {
    const x = random() * size;
    const y = random() * size;
    const s = 1 + random() * 4;
    const delta = Math.round((random() - 0.5) * 24);
    roughness.context.fillStyle = `rgb(${205 + delta},${205 + delta},${205 + delta})`;
    roughness.context.globalAlpha = 0.16;
    roughness.context.fillRect(x, y, s, s);
    const hTone = 128 + delta;
    height.context.fillStyle = `rgb(${hTone},${hTone},${hTone})`;
    height.context.globalAlpha = 0.12;
    height.context.fillRect(x, y, s, s);
  }
  roughness.context.globalAlpha = 1;
  height.context.globalAlpha = 1;

  if (palette.style === "tile") {
    for (let y = 0; y < size; y += 12) {
      height.context.fillStyle = "rgba(48,48,48,.42)";
      height.context.fillRect(0, y, size, 1);
      roughness.context.fillStyle = "rgba(155,155,155,.55)";
      roughness.context.fillRect(0, y, size, 1);
      ao.context.fillStyle = "rgba(145,145,145,.45)";
      ao.context.fillRect(0, y, size, 1);
      const offset = (y / 12) % 2 === 0 ? 0 : 9;
      for (let x = offset; x < size; x += 18) {
        height.context.fillRect(x, y, 1, 12);
        roughness.context.fillRect(x, y, 1, 12);
        ao.context.fillRect(x, y, 1, 12);
      }
    }
  } else if (palette.style === "stone") {
    for (let y = 0; y < size; y += 32) {
      height.context.fillStyle = "rgba(35,35,35,.58)";
      height.context.fillRect(0, y, size, 2);
      height.context.fillStyle = "rgba(215,215,215,.18)";
      height.context.fillRect(0, y + 2, size, 1);
      roughness.context.fillStyle = "rgba(170,170,170,.6)";
      roughness.context.fillRect(0, y, size, 2);
      ao.context.fillStyle = "rgba(130,130,130,.55)";
      ao.context.fillRect(0, y, size, 2);
      const offset = (y / 32) % 2 === 0 ? 0 : 32;
      for (let x = offset; x < size; x += 64) {
        height.context.fillRect(x, y, 2, 32);
        roughness.context.fillRect(x, y, 2, 32);
      }
    }
  } else if (palette.style === "curtain") {
    for (let x = 0; x < size; x += 32) {
      height.context.fillStyle = "rgba(40,40,40,.46)";
      height.context.fillRect(x, 0, 3, size);
      roughness.context.fillStyle = "rgba(120,120,120,.62)";
      roughness.context.fillRect(x, 0, 3, size);
    }
    height.context.fillStyle = "rgba(42,42,42,.46)";
    height.context.fillRect(0, 0, size, 4);
    height.context.fillRect(0, size - 12, size, 8);
  }

  // Floor slab lip / contact occluder at the bottom of each repeating module.
  const slabGradient = height.context.createLinearGradient(0, size - 24, 0, size);
  slabGradient.addColorStop(0, "rgba(128,128,128,0)");
  slabGradient.addColorStop(0.55, "rgba(210,210,210,.42)");
  slabGradient.addColorStop(1, "rgba(45,45,45,.68)");
  height.context.fillStyle = slabGradient;
  height.context.fillRect(0, size - 24, size, 24);
  const aoGradient = ao.context.createLinearGradient(0, size - 30, 0, size);
  aoGradient.addColorStop(0, "rgba(170,170,170,0)");
  aoGradient.addColorStop(1, "rgba(110,110,110,.72)");
  ao.context.fillStyle = aoGradient;
  ao.context.fillRect(0, size - 30, size, 30);

  const bundle = { roughness: roughness.canvas, normal: normalCanvasFromHeight(height.canvas, palette.style === "tile" ? 2.8 : 2.0), ao: ao.canvas };
  auxiliaryCache.set(cacheKey, bundle);
  return bundle;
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
  const auxiliary = drawAuxiliaryTextures(category, variant);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = Math.min(4, Math.max(1, anisotropy));
  map.repeat.set(1 / facadeModuleWidth(category), 1 / normalizedFloorHeight);
  // ExtrudeGeometry side-wall V is 1 - height. This offset places a slab line at ground 0.
  map.offset.set(0, -1 / normalizedFloorHeight);
  map.needsUpdate = true;
  const configureAuxiliaryTexture = (source: HTMLCanvasElement, channel = 0): THREE.CanvasTexture => {
    const texture = new THREE.CanvasTexture(source);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = Math.min(4, Math.max(1, anisotropy));
    texture.repeat.copy(map.repeat);
    texture.offset.copy(map.offset);
    texture.channel = channel;
    texture.needsUpdate = true;
    return texture;
  };
  const material = new THREE.MeshStandardMaterial({
    map,
    roughnessMap: configureAuxiliaryTexture(auxiliary.roughness),
    normalMap: configureAuxiliaryTexture(auxiliary.normal),
    normalScale: new THREE.Vector2(category === "generic" ? 0.24 : 0.34, category === "generic" ? 0.24 : 0.34),
    aoMap: configureAuxiliaryTexture(auxiliary.ao, 1),
    aoMapIntensity: 0.58,
    color: "#ffffff",
    roughness: 1.0,
    metalness: category === "commercial" ? 0.06 : 0.015,
  });
  materialCache.set(materialKey, material);
  return material;
}
