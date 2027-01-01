import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type IllustrativeLandscapeStats = {
  treeInstances: number;
  shrubInstances: number;
  vergeSegments: number;
  routeLengthM: number;
  treeFormCounts: [number, number, number];
};

type TreeInstance = {
  east: number;
  north: number;
  form: 0 | 1 | 2;
  heightScale: number;
  widthScale: number;
  rotation: number;
  colorIndex: number;
};

function mergeColored(geometries: THREE.BufferGeometry[], color: THREE.Color): THREE.BufferGeometry {
  const nonIndexed = geometries.map((geometry) => (geometry.index ? geometry.toNonIndexed() : geometry));
  const merged = mergeGeometries(nonIndexed, false);
  geometries.forEach((geometry) => geometry.dispose());
  nonIndexed.forEach((geometry) => {
    if (!geometries.includes(geometry)) geometry.dispose();
  });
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

  const treePositions: TreeInstance[] = [];
  const shrubPositions: Array<{ east: number; north: number; scale: number; rotation: number }> = [];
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
          const form = (serial % 3) as 0 | 1 | 2;
          const heightScale = form === 1
            ? 0.94 + ((serial * 29) % 11) * 0.024
            : 0.86 + ((serial * 29) % 11) * 0.027;
          const widthScale = form === 2
            ? 1.0 + ((serial * 19) % 9) * 0.025
            : form === 1
              ? 0.78 + ((serial * 19) % 7) * 0.02
              : 0.9 + ((serial * 19) % 9) * 0.022;
          treePositions.push({
            east,
            north,
            form,
            heightScale,
            widthScale,
            rotation: (serial * 2.399963) % (Math.PI * 2),
            colorIndex: (serial * 5 + form) % 6,
          });
        }
      }

      // Low shrubs inside/edges of the verge, sparser than trees and alternating sides.
      const shrubSpacing = 13.5;
      const firstShrub = shrubSpacing * 0.62 - (cumulative % shrubSpacing);
      for (let along = firstShrub, serial = 0; along < length; along += shrubSpacing, serial++) {
        const side = ((serial + Math.floor(cumulative / shrubSpacing)) % 2 === 0) ? 1 : -1;
        const lateral = side * (vergeCenterOffset + ((serial * 7) % 5 - 2) * 0.08);
        const east = a[0] + tx * (along + ((serial * 11) % 5 - 2) * 0.2) + nx * lateral;
        const north = a[1] + ty * (along + ((serial * 11) % 5 - 2) * 0.2) + ny * lateral;
        shrubPositions.push({
          east,
          north,
          scale: 0.72 + ((serial * 23) % 9) * 0.055,
          rotation: (serial * 1.91) % (Math.PI * 2),
        });
      }
      cumulative += length;
    }
  }

  const trunkGeometry = new THREE.CylinderGeometry(0.105, 0.17, 2.7, 6);
  trunkGeometry.translate(0, 1.35, 0);
  const coloredTrunk = mergeColored([trunkGeometry], new THREE.Color("#5a4d41"));
  const trunkMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0 });
  const trunks = new THREE.InstancedMesh(coloredTrunk, trunkMaterial, Math.max(1, treePositions.length));

  const formGeometries: [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry] = [
    mergeColored([
      new THREE.IcosahedronGeometry(1.22, 1).translate(0, 3.55, 0),
      new THREE.IcosahedronGeometry(0.94, 1).translate(0.73, 3.22, 0.34),
      new THREE.IcosahedronGeometry(0.88, 1).translate(-0.63, 3.34, -0.3),
      new THREE.IcosahedronGeometry(0.7, 1).translate(0.12, 4.16, -0.08),
    ], new THREE.Color("#ffffff")),
    mergeColored([
      new THREE.ConeGeometry(0.98, 3.05, 8).translate(0, 3.92, 0),
      new THREE.IcosahedronGeometry(0.96, 1).translate(-0.08, 2.85, 0.1),
      new THREE.IcosahedronGeometry(0.68, 1).translate(0.14, 4.72, -0.06),
    ], new THREE.Color("#ffffff")),
    mergeColored([
      new THREE.IcosahedronGeometry(1.5, 1).scale(1.26, 0.72, 1.02).translate(0, 3.62, 0),
      new THREE.IcosahedronGeometry(1.0, 1).translate(0.98, 3.42, 0.24),
      new THREE.IcosahedronGeometry(0.94, 1).translate(-0.92, 3.48, -0.2),
      new THREE.IcosahedronGeometry(0.76, 1).translate(0.12, 4.24, 0.04),
    ], new THREE.Color("#ffffff")),
  ];
  const canopyMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
  const palette = ["#557254", "#64805b", "#58755c", "#728a65", "#4f6d52", "#7b916d"].map(
    (color) => new THREE.Color(color),
  );
  const dummy = new THREE.Object3D();
  const formMeshes: Array<THREE.InstancedMesh | null> = [null, null, null];
  const formCounts: [number, number, number] = [0, 0, 0];
  treePositions.forEach((tree, index) => {
    dummy.position.set(tree.east, 0, -tree.north);
    dummy.rotation.set(0, tree.rotation, 0);
    dummy.scale.set(tree.widthScale, tree.heightScale, tree.widthScale);
    dummy.updateMatrix();
    trunks.setMatrixAt(index, dummy.matrix);
  });
  ([0, 1, 2] as const).forEach((form) => {
    const indices = treePositions.map((tree, index) => (tree.form === form ? index : -1)).filter((index) => index >= 0);
    formCounts[form] = indices.length;
    if (!indices.length) return;
    const mesh = new THREE.InstancedMesh(formGeometries[form], canopyMaterial, indices.length);
    indices.forEach((treeIndex, instanceIndex) => {
      const tree = treePositions[treeIndex];
      dummy.position.set(tree.east, 0, -tree.north);
      dummy.rotation.set(0, tree.rotation, 0);
      dummy.scale.set(tree.widthScale, tree.heightScale, tree.widthScale);
      dummy.updateMatrix();
      mesh.setMatrixAt(instanceIndex, dummy.matrix);
      mesh.setColorAt(instanceIndex, palette[tree.colorIndex % palette.length]);
      formMeshes[form] = mesh;
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `illustrative_street_tree_form_${form}`;
    mesh.userData.visualOnly = true;
    mesh.userData.visualOrigin = "procedural_illustrative_landscape";
    mesh.userData.treeForm = form;
  });
  trunks.count = treePositions.length;
  trunks.instanceMatrix.needsUpdate = true;
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  trunks.name = "illustrative_street_tree_trunks";
  trunks.userData.visualOnly = true;
  trunks.userData.visualOrigin = "procedural_illustrative_landscape";
  if (treePositions.length) {
    group.add(trunks, ...formMeshes.filter((mesh): mesh is THREE.InstancedMesh => Boolean(mesh)));
  } else {
    coloredTrunk.dispose();
    formGeometries.forEach((geometry) => geometry.dispose());
  }

  // Low shrub clusters soften the verge without pretending to be surveyed planting.
  const shrubGeometry = mergeColored([
    new THREE.IcosahedronGeometry(0.46, 1).scale(1.1, 0.72, 1.0).translate(0, 0.42, 0),
    new THREE.IcosahedronGeometry(0.36, 1).scale(1.05, 0.76, 1.0).translate(0.38, 0.34, 0.18),
    new THREE.IcosahedronGeometry(0.32, 1).translate(-0.32, 0.33, -0.16),
  ], new THREE.Color("#ffffff"));
  if (shrubPositions.length) {
    const shrubs = new THREE.InstancedMesh(shrubGeometry, canopyMaterial, shrubPositions.length);
    const shrubPalette = ["#607b59", "#6d8662", "#748c69"].map((color) => new THREE.Color(color));
    shrubPositions.forEach((shrub, index) => {
      dummy.position.set(shrub.east, 0, -shrub.north);
      dummy.rotation.set(0, shrub.rotation, 0);
      dummy.scale.set(shrub.scale, shrub.scale * 0.85, shrub.scale);
      dummy.updateMatrix();
      shrubs.setMatrixAt(index, dummy.matrix);
      shrubs.setColorAt(index, shrubPalette[index % shrubPalette.length]);
    });
    shrubs.instanceMatrix.needsUpdate = true;
    if (shrubs.instanceColor) shrubs.instanceColor.needsUpdate = true;
    shrubs.castShadow = true;
    shrubs.receiveShadow = true;
    shrubs.name = "illustrative_street_shrubs";
    shrubs.userData.visualOnly = true;
    shrubs.userData.visualOrigin = "procedural_illustrative_landscape";
    group.add(shrubs);
  } else {
    shrubGeometry.dispose();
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
      shrubInstances: shrubPositions.length,
      vergeSegments: vergeIndices.length / 6,
      routeLengthM: Math.round(routeLength * 10) / 10,
      treeFormCounts: formCounts,
    },
  };
}
