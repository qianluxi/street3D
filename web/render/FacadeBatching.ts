import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type BuildingRenderProfile = "data" | "street";
export type BuildingMaterialRole = "roof" | "wall";

export type BuildingRenderBatch = {
  mesh: THREE.Mesh;
  profile: BuildingRenderProfile;
  role: BuildingMaterialRole;
  unknownOnly: boolean;
  sourceParts: number;
};

type BatchBucket = {
  profile: BuildingRenderProfile;
  role: BuildingMaterialRole;
  material: THREE.Material;
  unknownOnly: boolean;
  geometries: THREE.BufferGeometry[];
  order: number;
};

function sliceGeometryGroup(
  source: THREE.BufferGeometry,
  start: number,
  count: number,
): THREE.BufferGeometry {
  const sliced = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const typed = attribute.array as unknown as { slice(begin: number, end: number): THREE.TypedArray };
    const itemSize = attribute.itemSize;
    const array = typed.slice(start * itemSize, (start + count) * itemSize);
    sliced.setAttribute(name, new THREE.BufferAttribute(array, itemSize, attribute.normalized));
  }
  return sliced;
}

/**
 * Collapses per-building roof/wall draws into a small number of static, material-keyed
 * batches. Original meshes are retained as non-rendered raycast proxies by the caller.
 */
export class BuildingBatchBuilder {
  private readonly buckets = new Map<string, BatchBucket>();
  private order = 0;

  addGeometry(
    profile: BuildingRenderProfile,
    role: BuildingMaterialRole,
    material: THREE.Material,
    geometry: THREE.BufferGeometry,
    unknownOnly: boolean,
  ): void {
    const key = `${profile}:${material.uuid}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        profile,
        role,
        material,
        unknownOnly,
        geometries: [],
        order: this.order++,
      };
      this.buckets.set(key, bucket);
    }
    bucket.unknownOnly = bucket.unknownOnly && unknownOnly;
    bucket.geometries.push(geometry);
  }

  addPart(
    geometry: THREE.BufferGeometry,
    dataMaterials: [THREE.Material, THREE.Material],
    streetMaterials: [THREE.Material, THREE.Material],
    unknownOnly: boolean,
    includeStreetWall = true,
  ): void {
    const definitions: Array<{
      profile: BuildingRenderProfile;
      role: BuildingMaterialRole;
      material: THREE.Material;
      materialIndex: number;
    }> = [
      { profile: "data", role: "roof", material: dataMaterials[0], materialIndex: 0 },
      { profile: "data", role: "wall", material: dataMaterials[1], materialIndex: 1 },
      { profile: "street", role: "roof", material: streetMaterials[0], materialIndex: 0 },
      { profile: "street", role: "wall", material: streetMaterials[1], materialIndex: 1 },
    ];
    for (const definition of definitions) {
      if (definition.profile === "street" && definition.role === "wall" && !includeStreetWall) continue;
      const group = geometry.groups.find((item) => item.materialIndex === definition.materialIndex);
      if (!group || group.count <= 0) continue;
      this.addGeometry(
        definition.profile,
        definition.role,
        definition.material,
        sliceGeometryGroup(geometry, group.start, group.count),
        unknownOnly,
      );
    }
  }

  build(parent: THREE.Group): BuildingRenderBatch[] {
    const ordered = [...this.buckets.values()].sort((a, b) => a.order - b.order);
    const batches: BuildingRenderBatch[] = [];
    ordered.forEach((bucket, index) => {
      const merged = mergeGeometries(bucket.geometries, false);
      bucket.geometries.forEach((geometry) => geometry.dispose());
      if (!merged) throw new Error(`Failed to merge building batch ${bucket.profile}:${bucket.role}:${index}`);
      const mesh = new THREE.Mesh(merged, bucket.material);
      mesh.name = `building_batch_${bucket.profile}_${bucket.role}_${index}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.batchOnly = true;
      mesh.userData.profile = bucket.profile;
      mesh.userData.role = bucket.role;
      mesh.userData.unknownOnly = bucket.unknownOnly;
      mesh.userData.sourceParts = bucket.geometries.length;
      parent.add(mesh);
      batches.push({
        mesh,
        profile: bucket.profile,
        role: bucket.role,
        unknownOnly: bucket.unknownOnly,
        sourceParts: bucket.geometries.length,
      });
    });
    return batches;
  }
}
