import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type IllustrativeLandscapeStats = {
  treeInstances: number;
  vergeSegments: number;
  routeLengthM: number;
};

function mergeColored(geometries: THREE.BufferGeometry[], color: THREE.Color): THREE.BufferGeometry {
  const merged = mergeGeometries(geometries, false);
  geometries.forEach((geometry) => geometry.dispose());
  if (!merged) throw new Error("Failed to merge illustrative landscape geometry");
  const count = merged.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  for (let index = 0; index < count; index++) {
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
  }
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return merged;
}

/**
 * Explicitly illustrative street landscape. This group is separate from surveyed OSM trees
 * and green areas, hidden in data mode, and carries visualOnly / non-surveyed metadata.
 */
export function createIllustrativeStreetLandscape(
  routes: number[][][],
  roadHalfWidthM = 3.5,
): { group: THREE.Group; stats: IllustrativeLandscapeStats } {
  const group = new THREE.Group();
  group.name = "illustrative_landscape";
  group.userData = {
    visualOnly: true,
    visualOrigin: "procedural_illustrative_landscape",
    modifiesAuthoritativeData: false,
    notSurveyed: true,
  };

  const treePositions: Array<{ east: number; north: number; scale: number; rotation: number }> = [];
  const vergePositions: number[] = [];
  const vergeIndices: number[] = [];
  let routeLength = 0;
  const treeOffset = roadHalfWidthM + 1.35;
  const vergeCenterOffset = roadHalfWidthM + 0.74;
  const vergeHalfWidth = 0.4;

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
      routeLength += length;

      // Low muted verge strips just outside the estimated 7 m carriageway.
      for (const side of [-1, 1]) {
        const centerOffset = side * vergeCenterOffset;
        const leftOffset = centerOffset + vergeHalfWidth;
        const rightOffset = centerOffset - vergeHalfWidth;
        const base = vergePositions.length / 3;
        const quad = [
          [a[0] + nx * leftOffset, a[1] + ny * leftOffset],
          [a[0] + nx * rightOffset, a[1] + ny * rightOffset],
          [b[0] + nx * rightOffset, b[1] + ny * rightOffset],
          [b[0] + nx * leftOffset, b[1] + ny * leftOffset],
        ];
        for (const [east, north] of quad) vergePositions.push(east, 0.12, -north);
        vergeIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }

      const spacing = 16;
      const first = spacing * 0.5 - (cumulative % spacing);
      for (let along = first; along < length; along += spacing) {
        for (const side of [-1, 1]) {
          const serial = treePositions.length;
          const jitterAlong = ((serial * 17) % 9 - 4) * 0.22;
          const jitterAcross = ((serial * 13) % 7 - 3) * 0.07;
          const offset = side * (treeOffset + jitterAcross);
          const east = a[0] + tx * (along + jitterAlong) + nx * offset;
          const north = a[1] + ty * (along + jitterAlong) + ny * offset;
          treePositions.push({
            east,
            north,
            scale: 0.88 + ((serial * 29) % 11) * 0.026,
            rotation: (serial * 2.399963) % (Math.PI * 2),
          });
        }
      }
      cumulative += length;
    }
  }

  const trunkGeometry = new THREE.CylinderGeometry(0.115, 0.17, 2.6, 6);
  trunkGeometry.translate(0, 1.3, 0);
  const trunkColor = new THREE.Color("#5a4d41");
  const coloredTrunk = mergeColored([trunkGeometry], trunkColor);
  const trunks = new THREE.InstancedMesh(coloredTrunk, new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
  }), Math.max(1, treePositions.length));

  const lobeA = new THREE.IcosahedronGeometry(1.25, 1).translate(0, 3.55, 0);
  const lobeB = new THREE.IcosahedronGeometry(0.92, 1).translate(0.72, 3.22, 0.38);
  const lobeC = new THREE.IcosahedronGeometry(0.86, 1).translate(-0.62, 3.34, -0.34);
  const canopyGeometry = mergeColored([lobeA, lobeB, lobeC], new THREE.Color("#ffffff"));
  const canopies = new THREE.InstancedMesh(
    canopyGeometry,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 }),
    Math.max(1, treePositions.length),
  );
  const palette = ["#5d7959", "#6d8561", "#59745b", "#778c69"].map((color) => new THREE.Color(color));
  const dummy = new THREE.Object3D();
  treePositions.forEach((tree, index) => {
    dummy.position.set(tree.east, 0, -tree.north);
    dummy.rotation.set(0, tree.rotation, 0);
    dummy.scale.set(tree.scale * 0.96, tree.scale, tree.scale * 0.96);
    dummy.updateMatrix();
    trunks.setMatrixAt(index, dummy.matrix);
    canopies.setMatrixAt(index, dummy.matrix);
    canopies.setColorAt(index, palette[index % palette.length]);
  });
  trunks.count = treePositions.length;
  canopies.count = treePositions.length;
  trunks.instanceMatrix.needsUpdate = true;
  canopies.instanceMatrix.needsUpdate = true;
  if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  canopies.castShadow = true;
  canopies.receiveShadow = true;
  trunks.name = "illustrative_street_tree_trunks";
  canopies.name = "illustrative_street_tree_canopies";
  trunks.userData.visualOnly = true;
  canopies.userData.visualOnly = true;
  trunks.userData.visualOrigin = "procedural_illustrative_landscape";
  canopies.userData.visualOrigin = "procedural_illustrative_landscape";
  if (treePositions.length) group.add(trunks, canopies);
  else {
    coloredTrunk.dispose();
    canopyGeometry.dispose();
  }

  if (vergePositions.length) {
    const vergeGeometry = new THREE.BufferGeometry();
    vergeGeometry.setAttribute("position", new THREE.Float32BufferAttribute(vergePositions, 3));
    vergeGeometry.setIndex(vergeIndices);
    vergeGeometry.computeVertexNormals();
    const vergeMesh = new THREE.Mesh(
      vergeGeometry,
      new THREE.MeshStandardMaterial({ color: "#78936d", roughness: 0.97, metalness: 0.0, side: THREE.DoubleSide }),
    );
    vergeMesh.name = "illustrative_street_verges";
    vergeMesh.receiveShadow = true;
    vergeMesh.userData.visualOnly = true;
    vergeMesh.userData.visualOrigin = "procedural_illustrative_landscape";
    group.add(vergeMesh);
  }

  return {
    group,
    stats: {
      treeInstances: treePositions.length,
      vergeSegments: vergeIndices.length / 6,
      routeLengthM: Math.round(routeLength * 10) / 10,
    },
  };
}
