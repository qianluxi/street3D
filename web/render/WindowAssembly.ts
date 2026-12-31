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

export function createWindowGlassMaterial(): THREE.MeshPhysicalMaterial {
  // Architectural glass is a dielectric, not a metal. Clearcoat plus PMREM environment
  // reflection gives visible highlights while keeping metalness at zero.
  return new THREE.MeshPhysicalMaterial({
    color: "#6f909e",
    roughness: 0.13,
    metalness: 0.0,
    clearcoat: 0.62,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.55,
    ior: 1.5,
    reflectivity: 0.62,
    emissive: "#13232b",
    emissiveIntensity: 0.045,
    side: THREE.DoubleSide,
  });
}
