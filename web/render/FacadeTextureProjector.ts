import * as THREE from "three";
import { auditFacadeWallWinding } from "./FacadeGeometryAudit";
import type { LocalPoint } from "./FacadeOrientationAnalyzer";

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
): THREE.BufferGeometry {
  const [tx, ty] = tangent;
  const [nx, ny] = outward;
  const normal: [number, number, number] = [nx, 0, -ny];
  const point = (along: number, y: number): [number, number, number] => [
    start[0] + tx * along,
    y,
    -(start[1] + ty * along),
  ];
  const bl = point(0, 0);
  const br = point(length, 0);
  const tr = point(length, height);
  const tl = point(0, height);
  const positions = [...bl, ...br, ...tr, ...bl, ...tr, ...tl];
  const normals = [...normal, ...normal, ...normal, ...normal, ...normal, ...normal];
  const uvs = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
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
  return {
    ok: winding.triangles === 2 && winding.misoriented === 0 && winding.degenerate === 0
      && uvInUnitSquare
      && uvCorners.join(",") === "0,0,1,1",
    triangles: winding.triangles,
    windingViolations: winding.misoriented,
    uvCorners,
    uvInUnitSquare,
  };
}
