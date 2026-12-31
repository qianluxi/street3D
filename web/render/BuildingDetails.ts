import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

function tintedBox(
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  color: string,
): THREE.BoxGeometry {
  const geometry = new THREE.BoxGeometry(width, height, depth);
  geometry.translate(x, y, z);
  const tint = new THREE.Color(color);
  const count = geometry.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  for (let index = 0; index < count; index++) {
    colors[index * 3] = tint.r;
    colors[index * 3 + 1] = tint.g;
    colors[index * 3 + 2] = tint.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/**
 * Unit-space outdoor air-conditioning condenser assembly. The instance matrix scales this
 * normalized assembly to an illustrative 0.84 × 0.52 × 0.31 m housing; it is visual-only
 * equipment, not a surveyed appliance count.
 */
export function createAcUnitGeometry(): THREE.BufferGeometry {
  const pieces: THREE.BufferGeometry[] = [
    tintedBox(1, 0.94, 0.86, 0, 0.0, -0.05, "#c4c7c3"),
    tintedBox(0.88, 0.035, 0.80, 0, 0.485, -0.05, "#d7d8d3"),
    tintedBox(0.78, 0.62, 0.04, 0, 0.0, 0.40, "#596366"),
    tintedBox(0.10, 0.20, 0.82, -0.32, -0.58, -0.02, "#555b59"),
    tintedBox(0.10, 0.20, 0.82, 0.32, -0.58, -0.02, "#555b59"),
  ];
  for (let index = 0; index < 5; index++) {
    pieces.push(tintedBox(0.72, 0.038, 0.028, 0, -0.22 + index * 0.11, 0.43, "#252d2f"));
  }
  pieces.push(tintedBox(0.04, 0.50, 0.028, 0.41, 0, 0.43, "#2d3638"));
  const geometry = mergeGeometries(pieces, false);
  pieces.forEach((piece) => piece.dispose());
  if (!geometry) throw new Error("Failed to build procedural AC unit geometry");
  geometry.computeVertexNormals();
  return geometry;
}

export function createAcUnitMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.24,
  });
}
