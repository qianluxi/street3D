import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/**
 * Unit window reveal liner: 0.10 m depth from the outer lip to the inner opening.
 * V1 applies this shell to the solid facade rather than cutting a boolean hole in the wall:
 * outer opening 1×1, inner opening 0.82×0.82, glass recessed 9.9 cm behind the outer lip.
 */
export function createWindowRevealGeometry(): THREE.BufferGeometry {
  const outer = 0.5;
  const inner = 0.41;
  const frontZ = 0.05;
  const backZ = -0.05;
  const positions = [
    -outer, -outer, frontZ,
    outer, -outer, frontZ,
    outer, outer, frontZ,
    -outer, outer, frontZ,
    -inner, -inner, backZ,
    inner, -inner, backZ,
    inner, inner, backZ,
    -inner, inner, backZ,
  ];
  const indices: number[] = [];
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    indices.push(side, next, 4 + next, side, 4 + next, 4 + side);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createWindowRevealMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: "#454c4a",
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
}

/**
 * Unit-space physical window frame: four solid aluminium bars instead of an alpha-cut plane.
 * Bar thickness scales with each window module and exposes real side faces to lighting.
 */
export function createWindowFrameGeometry(): THREE.BufferGeometry {
  const border = 0.072;
  const depth = 0.055;
  const z = 0.018;
  const pieces = [
    new THREE.BoxGeometry(1, border, depth).translate(0, 0.5 - border * 0.5, z),
    new THREE.BoxGeometry(1, border, depth).translate(0, -0.5 + border * 0.5, z),
    new THREE.BoxGeometry(border, 1 - border * 2, depth).translate(-0.5 + border * 0.5, 0, z),
    new THREE.BoxGeometry(border, 1 - border * 2, depth).translate(0.5 - border * 0.5, 0, z),
  ];
  const geometry = mergeGeometries(pieces, false);
  pieces.forEach((piece) => piece.dispose());
  if (!geometry) throw new Error("Failed to build procedural window frame geometry");
  geometry.computeVertexNormals();
  return geometry;
}

export function createWindowFrameMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: "#485358",
    roughness: 0.44,
    metalness: 0.34,
  });
}

export function createWindowGlassMaterial(variant: 0 | 1 | 2 = 0): THREE.MeshPhysicalMaterial {
  // Architectural glass is a dielectric, not a metal. Three deterministic variants avoid a
  // single flat blue pane across every building: a sheer cool pane, a darker high-reflectance
  // pane and a slightly warm occupied/interior-lit pane. Variants are chosen from feature/bay
  // identity in main.ts, never at random at runtime.
  const presets: Array<{
    name: string;
    color: string;
    roughness: number;
    clearcoat: number;
    clearcoatRoughness: number;
    envMapIntensity: number;
    reflectivity: number;
    emissive: string;
    emissiveIntensity: number;
    transparent: boolean;
    opacity: number;
  }> = [
    {
      name: "glass_sheer_cool",
      color: "#7696a3",
      roughness: 0.10,
      clearcoat: 0.72,
      clearcoatRoughness: 0.10,
      envMapIntensity: 1.65,
      reflectivity: 0.64,
      emissive: "#12242b",
      emissiveIntensity: 0.032,
      transparent: true,
      opacity: 0.86,
    },
    {
      name: "glass_dark_reflective",
      color: "#3f5b67",
      roughness: 0.075,
      clearcoat: 0.82,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.88,
      reflectivity: 0.72,
      emissive: "#0a1418",
      emissiveIntensity: 0.02,
      transparent: false,
      opacity: 1.0,
    },
    {
      name: "glass_warm_interior",
      color: "#8b968e",
      roughness: 0.18,
      clearcoat: 0.5,
      clearcoatRoughness: 0.16,
      envMapIntensity: 1.28,
      reflectivity: 0.56,
      emissive: "#6b562f",
      emissiveIntensity: 0.105,
      transparent: false,
      opacity: 1.0,
    },
  ];
  const preset = presets[variant];
  return new THREE.MeshPhysicalMaterial({
    name: preset.name,
    color: preset.color,
    roughness: preset.roughness,
    metalness: 0.0,
    clearcoat: preset.clearcoat,
    clearcoatRoughness: preset.clearcoatRoughness,
    envMapIntensity: preset.envMapIntensity,
    ior: 1.5,
    reflectivity: preset.reflectivity,
    emissive: preset.emissive,
    emissiveIntensity: preset.emissiveIntensity,
    transparent: preset.transparent,
    opacity: preset.opacity,
    depthWrite: !preset.transparent,
    side: THREE.DoubleSide,
  });
}
