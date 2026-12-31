import * as THREE from "three";

export type LocalPoint2 = [number, number];

export type FacadeOpening = {
  start: number;
  end: number;
  bottom: number;
  top: number;
};

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    if (!result.length || Math.abs(value - result[result.length - 1]) > 1e-4) result.push(value);
  }
  return result;
}

/**
 * Builds one outer facade panel as a triangulated rectangular grid with true rectangular
 * openings removed. UVs match FacadeTemplates' metric module / repeat convention.
 */
export function createFacadeWallGeometry(
  start: LocalPoint2,
  tangent: LocalPoint2,
  outward: LocalPoint2,
  length: number,
  height: number,
  rawOpenings: FacadeOpening[],
): THREE.BufferGeometry {
  const [tx, ty] = tangent;
  const [nx, ny] = outward;
  const openings = rawOpenings
    .map((opening) => ({
      start: Math.max(0.02, Math.min(length - 0.02, opening.start)),
      end: Math.max(0.02, Math.min(length - 0.02, opening.end)),
      bottom: Math.max(0.02, Math.min(height - 0.02, opening.bottom)),
      top: Math.max(0.02, Math.min(height - 0.02, opening.top)),
    }))
    .filter((opening) => opening.end - opening.start > 0.08 && opening.top - opening.bottom > 0.08);

  const xs = uniqueSorted([0, length, ...openings.flatMap((opening) => [opening.start, opening.end])]);
  const ys = uniqueSorted([0, height, ...openings.flatMap((opening) => [opening.bottom, opening.top])]);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const normal: [number, number, number] = [nx, 0, -ny];

  const point = (along: number, y: number): [number, number, number] => [
    start[0] + tx * along,
    y,
    -(start[1] + ty * along),
  ];
  const vertex = (along: number, y: number): void => {
    const p = point(along, y);
    positions.push(p[0], p[1], p[2]);
    normals.push(normal[0], normal[1], normal[2]);
    // ExtrudeGeometry side UVs use horizontal metres and (1 - height). The facade material
    // owns repeat/offset; keeping the same convention lets cutout walls share PBR atlases.
    uvs.push(along, 1 - y);
  };
  const quad = (a0: number, a1: number, y0: number, y1: number): void => {
    vertex(a0, y0);
    vertex(a1, y0);
    vertex(a1, y1);
    vertex(a0, y0);
    vertex(a1, y1);
    vertex(a0, y1);
  };

  for (let xi = 0; xi < xs.length - 1; xi++) {
    const x0 = xs[xi];
    const x1 = xs[xi + 1];
    const centerX = (x0 + x1) * 0.5;
    for (let yi = 0; yi < ys.length - 1; yi++) {
      const y0 = ys[yi];
      const y1 = ys[yi + 1];
      const centerY = (y0 + y1) * 0.5;
      const inOpening = openings.some(
        (opening) => centerX > opening.start && centerX < opening.end && centerY > opening.bottom && centerY < opening.top,
      );
      if (!inOpening) quad(x0, x1, y0, y1);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.Float32BufferAttribute([...uvs], 2));
  geometry.userData.openingCount = openings.length;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
