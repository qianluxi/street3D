import * as THREE from "three";
import { auditFacadeWallWinding } from "./FacadeGeometryAudit";
import type { LocalPoint } from "./FacadeOrientationAnalyzer";

export type FacadeEvidenceAlignment = {
  flip_u?: boolean;
  flip_v?: boolean;
  photo_rotation_deg?: number;
  photo_scale_u?: number;
  photo_scale_v?: number;
  photo_offset_u?: number;
  photo_offset_v?: number;
  wall_trim_u0?: number;
  wall_trim_u1?: number;
  wall_trim_v0?: number;
  wall_trim_v1?: number;
  outward_offset_m?: number;
};

export const DEFAULT_FACADE_ALIGNMENT: Required<FacadeEvidenceAlignment> = {
  flip_u: false,
  flip_v: false,
  photo_rotation_deg: 0,
  photo_scale_u: 1,
  photo_scale_v: 1,
  photo_offset_u: 0,
  photo_offset_v: 0,
  wall_trim_u0: 0,
  wall_trim_u1: 1,
  wall_trim_v0: 0,
  wall_trim_v1: 1,
  outward_offset_m: 0,
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function normalizeFacadeAlignment(
  alignment?: FacadeEvidenceAlignment | null,
): Required<FacadeEvidenceAlignment> {
  const input = alignment ?? {};
  const u0 = clamp(Number(input.wall_trim_u0 ?? 0), 0, 0.95);
  const u1 = clamp(Number(input.wall_trim_u1 ?? 1), u0 + 0.01, 1);
  const v0 = clamp(Number(input.wall_trim_v0 ?? 0), 0, 0.95);
  const v1 = clamp(Number(input.wall_trim_v1 ?? 1), v0 + 0.01, 1);
  return {
    flip_u: Boolean(input.flip_u),
    flip_v: Boolean(input.flip_v),
    photo_rotation_deg: clamp(Number(input.photo_rotation_deg ?? 0), -180, 180),
    photo_scale_u: clamp(Number(input.photo_scale_u ?? 1), 0.1, 4),
    photo_scale_v: clamp(Number(input.photo_scale_v ?? 1), 0.1, 4),
    photo_offset_u: clamp(Number(input.photo_offset_u ?? 0), -2, 2),
    photo_offset_v: clamp(Number(input.photo_offset_v ?? 0), -2, 2),
    wall_trim_u0: u0,
    wall_trim_u1: u1,
    wall_trim_v0: v0,
    wall_trim_v1: v1,
    outward_offset_m: clamp(Number(input.outward_offset_m ?? 0), -0.2, 1.5),
  };
}

function transformPhotoUv(
  u: number,
  v: number,
  alignment: Required<FacadeEvidenceAlignment>,
  photoAspect: number,
): [number, number] {
  let pu = alignment.flip_u ? 1 - u : u;
  let pv = alignment.flip_v ? 1 - v : v;
  const aspect = photoAspect > 0.01 ? photoAspect : 1;
  const radians = (alignment.photo_rotation_deg * Math.PI) / 180;
  if (Math.abs(radians) > 1e-9) {
    const x = (pu - 0.5) * aspect;
    const y = pv - 0.5;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    pu = (x * cos - y * sin) / aspect + 0.5;
    pv = x * sin + y * cos + 0.5;
  }
  pu = (pu - 0.5) * alignment.photo_scale_u + 0.5 + alignment.photo_offset_u;
  pv = (pv - 0.5) * alignment.photo_scale_v + 0.5 + alignment.photo_offset_v;
  return [pu, pv];
}

/**
 * Unit-UV facade panel for a rectified real photograph. Local tangent = image left→right,
 * up = image bottom→top; triangles wind toward the physical outward normal.
 */
export function createFacadeEvidencePanelGeometry(
  start: LocalPoint,
  tangent: LocalPoint,
  outward: LocalPoint,
  length: number,
  height: number,
  rawAlignment?: FacadeEvidenceAlignment | null,
  photoAspect = 1,
): THREE.BufferGeometry {
  const [tx, ty] = tangent;
  const [nx, ny] = outward;
  const alignment = normalizeFacadeAlignment(rawAlignment);
  const normal: [number, number, number] = [nx, 0, -ny];
  const along0 = alignment.wall_trim_u0 * length;
  const along1 = alignment.wall_trim_u1 * length;
  const y0 = alignment.wall_trim_v0 * height;
  const y1 = alignment.wall_trim_v1 * height;
  const point = (along: number, y: number): [number, number, number] => [
    start[0] + tx * along + nx * alignment.outward_offset_m,
    y,
    -(start[1] + ty * along + ny * alignment.outward_offset_m),
  ];
  const bl = point(along0, y0);
  const br = point(along1, y0);
  const tr = point(along1, y1);
  const tl = point(along0, y1);
  const positions = [...bl, ...br, ...tr, ...bl, ...tr, ...tl];
  const normals = [...normal, ...normal, ...normal, ...normal, ...normal, ...normal];
  const baseUv: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 0],
    [1, 1],
    [0, 1],
  ];
  const uvs = baseUv.flatMap(([u, v]) => {
    const [pu, pv] = transformPhotoUv(u, v, alignment, photoAspect);
    return [pu, pv];
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.Float32BufferAttribute([...uvs], 2));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function auditFacadeEvidenceProjection(): {
  ok: boolean;
  triangles: number;
  windingViolations: number;
  uvCorners: number[];
  uvInUnitSquare: boolean;
  alignedPreviewOk: boolean;
} {
  const geometry = createFacadeEvidencePanelGeometry([0, 0], [1, 0], [0, -1], 12, 8);
  const winding = auditFacadeWallWinding(geometry);
  const uv = geometry.getAttribute("uv");
  const uvCorners = [uv.getX(0), uv.getY(0), uv.getX(2), uv.getY(2)];
  let uvInUnitSquare = true;
  for (let index = 0; index < uv.count; index++) {
    const u = uv.getX(index);
    const v = uv.getY(index);
    if (u < 0 || u > 1 || v < 0 || v > 1) uvInUnitSquare = false;
  }
  geometry.dispose();
  const aligned = createFacadeEvidencePanelGeometry(
    [0, 0],
    [1, 0],
    [0, -1],
    12,
    8,
    {
      flip_u: true,
      photo_rotation_deg: 0,
      photo_scale_u: 0.5,
      photo_scale_v: 0.5,
      photo_offset_u: 0.1,
      photo_offset_v: -0.1,
      wall_trim_u0: 0.1,
      wall_trim_u1: 0.9,
      wall_trim_v0: 0.1,
      wall_trim_v1: 0.9,
      outward_offset_m: 0.25,
    },
    1.5,
  );
  const alignedWinding = auditFacadeWallWinding(aligned);
  const alignedUv = aligned.getAttribute("uv");
  let alignedPreviewOk = alignedWinding.misoriented === 0 && alignedWinding.degenerate === 0;
  for (let index = 0; index < alignedUv.count; index++) {
    if (!Number.isFinite(alignedUv.getX(index)) || !Number.isFinite(alignedUv.getY(index))) alignedPreviewOk = false;
  }
  aligned.dispose();
  const ok = winding.triangles === 2
    && winding.misoriented === 0
    && winding.degenerate === 0
    && uvInUnitSquare
    && uvCorners.join(",") === "0,0,1,1"
    && alignedPreviewOk;
  return {
    ok,
    triangles: winding.triangles,
    windingViolations: winding.misoriented,
    uvCorners,
    uvInUnitSquare,
    alignedPreviewOk,
  };
}
