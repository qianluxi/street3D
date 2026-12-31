import * as THREE from "three";
import {
  analyzeFacadeOrientations,
  facadeWorldHandedness,
  type FacadeSegment,
} from "./FacadeOrientationAnalyzer";
import { createFacadeWallGeometry } from "./FacadeWallBuilder";

export type WallWindingAudit = {
  triangles: number;
  misoriented: number;
  degenerate: number;
};

export function auditFacadeWallWinding(geometry: THREE.BufferGeometry): WallWindingAudit {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  let misoriented = 0;
  let degenerate = 0;
  const triangles = Math.floor(position.count / 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const geometric = new THREE.Vector3();
  const declared = new THREE.Vector3();
  for (let triangle = 0; triangle < triangles; triangle++) {
    const offset = triangle * 3;
    a.fromBufferAttribute(position, offset);
    b.fromBufferAttribute(position, offset + 1);
    c.fromBufferAttribute(position, offset + 2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    geometric.crossVectors(ab, ac);
    if (geometric.lengthSq() < 1e-10) {
      degenerate += 1;
      continue;
    }
    declared.fromBufferAttribute(normal, offset);
    if (geometric.normalize().dot(declared.normalize()) < 0.99) misoriented += 1;
  }
  return { triangles, misoriented, degenerate };
}

function facadeKey(segment: FacadeSegment): string {
  return `${segment.outward[0].toFixed(3)}:${segment.outward[1].toFixed(3)}`;
}

export type SyntheticFacadeAudit = {
  ok: boolean;
  ccwFacades: number;
  cwFacades: number;
  ccwWallTriangles: number;
  cwWallTriangles: number;
  handednessViolations: number;
  windingViolations: number;
  degenerateTriangles: number;
  frontOutwardMatch: boolean;
  equivalentTangentMatch: boolean;
  minBasisDeterminant: number;
  ccwFrontRoadOutside: boolean;
  cwFrontRoadOutside: boolean;
};

/**
 * Browser-side geometry-level regression: identical rectangles wound CCW and CW must produce
 * the same canonical facade tangents/outward normals and outward-wound wall triangles.
 */
export function auditSyntheticFacadeOrientation(): SyntheticFacadeAudit {
  const ccwRing = [[0, 0], [12, 0], [12, 8], [0, 8]];
  const cwRing = [[0, 0], [0, 8], [12, 8], [12, 0]];
  const road: [number, number][] = [[-10, -5], [22, -5]];
  const ccw = analyzeFacadeOrientations(ccwRing, [road]);
  const cw = analyzeFacadeOrientations(cwRing, [road]);
  let handednessViolations = 0;
  let windingViolations = 0;
  let degenerateTriangles = 0;
  let minBasisDeterminant = Infinity;
  const up = new THREE.Vector3(0, 1, 0);
  const auditSet = (facades: FacadeSegment[]) => {
    let triangles = 0;
    const byOutward = new Map<string, { tangent: [number, number]; triangles: number }>();
    for (const facade of facades) {
      if (facadeWorldHandedness(facade) <= 0.999) handednessViolations += 1;
      const tangent3 = new THREE.Vector3(facade.tangent[0], 0, -facade.tangent[1]);
      const outward3 = new THREE.Vector3(facade.outward[0], 0, -facade.outward[1]);
      const basis = new THREE.Matrix4().makeBasis(tangent3, up, outward3);
      minBasisDeterminant = Math.min(minBasisDeterminant, basis.determinant());
      const wall = createFacadeWallGeometry(
        facade.start,
        facade.tangent,
        facade.outward,
        facade.length,
        8,
        [{ start: 2, end: 4, bottom: 1.5, top: 3.5 }],
      );
      const result = auditFacadeWallWinding(wall);
      triangles += result.triangles;
      windingViolations += result.misoriented;
      degenerateTriangles += result.degenerate;
      byOutward.set(facadeKey(facade), { tangent: facade.tangent, triangles: result.triangles });
      wall.dispose();
    }
    return { triangles, byOutward };
  };
  const ccwAudit = auditSet(ccw);
  const cwAudit = auditSet(cw);
  const ccwFront = ccw.find((facade) => facade.role === "front");
  const cwFront = cw.find((facade) => facade.role === "front");
  const frontOutwardMatch = Boolean(
    ccwFront
    && cwFront
    && Math.abs(ccwFront.outward[0] - cwFront.outward[0]) < 1e-6
    && Math.abs(ccwFront.outward[1] - cwFront.outward[1]) < 1e-6,
  );
  let equivalentTangentMatch = ccwAudit.byOutward.size === cwAudit.byOutward.size;
  for (const [key, value] of ccwAudit.byOutward) {
    const other = cwAudit.byOutward.get(key);
    if (!other) {
      equivalentTangentMatch = false;
      continue;
    }
    const dot = value.tangent[0] * other.tangent[0] + value.tangent[1] * other.tangent[1];
    if (dot < 0.999 || value.triangles !== other.triangles) equivalentTangentMatch = false;
  }
  const ok =
    ccw.length === 4
    && cw.length === 4
    && ccwAudit.triangles === cwAudit.triangles
    && handednessViolations === 0
    && windingViolations === 0
    && degenerateTriangles === 0
    && frontOutwardMatch
    && equivalentTangentMatch
    && minBasisDeterminant > 0.999
    && Boolean(ccwFront?.roadOnOutwardSide)
    && Boolean(cwFront?.roadOnOutwardSide);
  return {
    ok,
    ccwFacades: ccw.length,
    cwFacades: cw.length,
    ccwWallTriangles: ccwAudit.triangles,
    cwWallTriangles: cwAudit.triangles,
    handednessViolations,
    windingViolations,
    degenerateTriangles,
    frontOutwardMatch,
    equivalentTangentMatch,
    minBasisDeterminant: Math.round(minBasisDeterminant * 1000) / 1000,
    ccwFrontRoadOutside: Boolean(ccwFront?.roadOnOutwardSide),
    cwFrontRoadOutside: Boolean(cwFront?.roadOnOutwardSide),
  };
}
