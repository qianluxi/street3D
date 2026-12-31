export type LocalPoint = [number, number];
export type FacadeRole = "front" | "rear" | "side";

export type FacadeSegment = {
  index: number;
  start: LocalPoint;
  end: LocalPoint;
  length: number;
  midpoint: LocalPoint;
  tangent: LocalPoint;
  outward: LocalPoint;
  role: FacadeRole;
  distanceToRoad: number;
  roadAlignment: number;
  score: number;
};

type RawEdge = { start: LocalPoint; end: LocalPoint; length: number; tangent: LocalPoint; outward: LocalPoint };

function pointSegmentProjection(
  point: LocalPoint,
  start: LocalPoint,
  end: LocalPoint,
): { distance: number; tangent: LocalPoint } {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-9) return { distance: Number.POSITIVE_INFINITY, tangent: [1, 0] };
  const length = Math.sqrt(lengthSquared);
  const t = Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared));
  const px = start[0] + dx * t;
  const py = start[1] + dy * t;
  return { distance: Math.hypot(point[0] - px, point[1] - py), tangent: [dx / length, dy / length] };
}

function nearestRoadMetrics(
  midpoint: LocalPoint,
  tangent: LocalPoint,
  roads: LocalPoint[][],
): { distance: number; alignment: number; score: number } {
  let best: { distance: number; alignment: number; score: number } | null = null;
  for (const road of roads) {
    for (let index = 0; index < road.length - 1; index++) {
      const projection = pointSegmentProjection(midpoint, road[index], road[index + 1]);
      const alignment = Math.abs(tangent[0] * projection.tangent[0] + tangent[1] * projection.tangent[1]);
      // Strongly prefer parallel frontage near a road; exact frontage distance is illustrative
      // of OSM centerline proximity, not a surveyed property boundary.
      const score = alignment * 22 - projection.distance * 0.12;
      if (!best || score > best.score) best = { distance: projection.distance, alignment, score };
    }
  }
  return best ?? { distance: Number.POSITIVE_INFINITY, alignment: 0, score: Number.NEGATIVE_INFINITY };
}

function signedArea(ring: LocalPoint[]): number {
  let area = 0;
  for (let index = 0; index < ring.length; index++) {
    const next = (index + 1) % ring.length;
    area += ring[index][0] * ring[next][1] - ring[next][0] * ring[index][1];
  }
  return area / 2;
}

function mergeCollinearEdges(ring: LocalPoint[], ccw: boolean): RawEdge[] {
  const raw: RawEdge[] = [];
  for (let index = 0; index < ring.length; index++) {
    const start = ring[index];
    const end = ring[(index + 1) % ring.length];
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const length = Math.hypot(dx, dy);
    if (length < 0.2) continue;
    const tangent: LocalPoint = [dx / length, dy / length];
    const outward: LocalPoint = ccw ? [tangent[1], -tangent[0]] : [-tangent[1], tangent[0]];
    raw.push({ start, end, length, tangent, outward });
  }
  if (raw.length < 2) return raw;
  const tolerance = Math.cos((8 * Math.PI) / 180);
  // Rotate so a genuine corner is first and a straight run cannot wrap around the array end.
  let startIndex = 0;
  for (let index = 0; index < raw.length; index++) {
    const previous = raw[(index - 1 + raw.length) % raw.length];
    if (previous.tangent[0] * raw[index].tangent[0] + previous.tangent[1] * raw[index].tangent[1] < tolerance) {
      startIndex = index;
      break;
    }
  }
  const merged: RawEdge[] = [];
  for (let offset = 0; offset < raw.length; offset++) {
    const edge = raw[(startIndex + offset) % raw.length];
    const previous = merged[merged.length - 1];
    if (
      previous
      && previous.tangent[0] * edge.tangent[0] + previous.tangent[1] * edge.tangent[1] >= tolerance
      && previous.outward[0] * edge.outward[0] + previous.outward[1] * edge.outward[1] >= 0.97
    ) {
      previous.end = edge.end;
      const dx = previous.end[0] - previous.start[0];
      const dy = previous.end[1] - previous.start[1];
      previous.length = Math.hypot(dx, dy);
      previous.tangent = [dx / previous.length, dy / previous.length];
      previous.outward = ccw ? [previous.tangent[1], -previous.tangent[0]] : [-previous.tangent[1], previous.tangent[0]];
    } else {
      merged.push({ ...edge });
    }
  }
  return merged;
}

export function analyzeFacadeOrientations(
  rawRing: number[][],
  roads: LocalPoint[][],
): FacadeSegment[] {
  const ring: LocalPoint[] = rawRing.map((point) => [Number(point[0]), Number(point[1])]);
  if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
  if (ring.length < 3) return [];
  const ccw = signedArea(ring) >= 0;
  const rawEdges = mergeCollinearEdges(ring, ccw);
  const segments: FacadeSegment[] = rawEdges.map((edge, index) => {
    const midpoint: LocalPoint = [(edge.start[0] + edge.end[0]) / 2, (edge.start[1] + edge.end[1]) / 2];
    const roadMetrics = nearestRoadMetrics(midpoint, edge.tangent, roads);
    return {
      index,
      start: edge.start,
      end: edge.end,
      length: edge.length,
      midpoint,
      tangent: edge.tangent,
      outward: edge.outward,
      role: "side",
      distanceToRoad: roadMetrics.distance,
      roadAlignment: roadMetrics.alignment,
      score: roadMetrics.score,
    };
  });
  if (!segments.length) return segments;
  const front = [...segments].sort((a, b) => b.score - a.score || b.length - a.length)[0];
  front.role = "front";
  const remaining = segments.filter((segment) => segment !== front);
  if (remaining.length) {
    const rear = [...remaining].sort(
      (a, b) =>
        a.outward[0] * front.outward[0] + a.outward[1] * front.outward[1]
        - (b.outward[0] * front.outward[0] + b.outward[1] * front.outward[1]),
    )[0];
    rear.role = "rear";
  }
  return segments;
}
