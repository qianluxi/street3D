"""Per-building / per-facade evidence inventory for Facade Reconstruction V1."""
from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .common import projection

ROOT = Path(__file__).resolve().parents[1]
PROCESSED = ROOT / "data" / "processed"
EVIDENCE = ROOT / "data" / "facade_evidence"


Point = tuple[float, float]
Segment = dict[str, Any]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _signed_area(ring: list[Point]) -> float:
    area = 0.0
    for index, point in enumerate(ring):
        nxt = ring[(index + 1) % len(ring)]
        area += point[0] * nxt[1] - nxt[0] * point[1]
    return area / 2.0


def _dot(a: Point, b: Point) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _world_handedness(tangent: Point, outward: Point) -> float:
    # Positive when (tangent_world × up) · outward_world > 0.
    return tangent[1] * outward[0] - tangent[0] * outward[1]


def _merge_collinear(ring: list[Point], ccw: bool) -> list[Segment]:
    raw: list[Segment] = []
    for index, start in enumerate(ring):
        end = ring[(index + 1) % len(ring)]
        dx, dy = end[0] - start[0], end[1] - start[1]
        length = math.hypot(dx, dy)
        if length < 0.2:
            continue
        tangent = (dx / length, dy / length)
        outward = (tangent[1], -tangent[0]) if ccw else (-tangent[1], tangent[0])
        raw.append({"start": start, "end": end, "length": length, "tangent": tangent, "outward": outward})
    if len(raw) < 2:
        return raw
    tolerance = math.cos(math.radians(8.0))
    start_index = 0
    for index in range(len(raw)):
        previous = raw[(index - 1) % len(raw)]
        if _dot(previous["tangent"], raw[index]["tangent"]) < tolerance:
            start_index = index
            break
    merged: list[Segment] = []
    for offset in range(len(raw)):
        edge = raw[(start_index + offset) % len(raw)]
        if (
            merged
            and _dot(merged[-1]["tangent"], edge["tangent"]) >= tolerance
            and _dot(merged[-1]["outward"], edge["outward"]) >= 0.97
        ):
            previous = merged[-1]
            previous["end"] = edge["end"]
            dx = previous["end"][0] - previous["start"][0]
            dy = previous["end"][1] - previous["start"][1]
            previous["length"] = math.hypot(dx, dy)
            previous["tangent"] = (dx / previous["length"], dy / previous["length"])
            previous["outward"] = (
                (previous["tangent"][1], -previous["tangent"][0])
                if ccw
                else (-previous["tangent"][1], previous["tangent"][0])
            )
        else:
            merged.append({**edge})
    return merged


def _normalize_render_direction(edges: list[Segment]) -> list[Segment]:
    normalized: list[Segment] = []
    for edge in edges:
        if _world_handedness(edge["tangent"], edge["outward"]) < 0:
            normalized.append(
                {
                    **edge,
                    "start": edge["end"],
                    "end": edge["start"],
                    "tangent": (-edge["tangent"][0], -edge["tangent"][1]),
                }
            )
        else:
            normalized.append({**edge})
    return normalized


def _point_segment_projection(point: Point, start: Point, end: Point) -> tuple[float, Point, Point]:
    dx, dy = end[0] - start[0], end[1] - start[1]
    length_sq = dx * dx + dy * dy
    if length_sq < 1e-9:
        return float("inf"), (1.0, 0.0), start
    length = math.sqrt(length_sq)
    t = max(0.0, min(1.0, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length_sq))
    closest = (start[0] + dx * t, start[1] + dy * t)
    return math.hypot(point[0] - closest[0], point[1] - closest[1]), (dx / length, dy / length), closest


def _road_metrics(midpoint: Point, tangent: Point, outward: Point, roads: list[list[Point]]) -> dict[str, Any]:
    best: dict[str, Any] | None = None
    for road in roads:
        for index in range(len(road) - 1):
            distance, road_tangent, closest = _point_segment_projection(midpoint, road[index], road[index + 1])
            alignment = abs(_dot(tangent, road_tangent))
            offset = (closest[0] - midpoint[0]) * outward[0] + (closest[1] - midpoint[1]) * outward[1]
            on_outward = offset > 0.05
            score = alignment * 20.0 + (14.0 if on_outward else -14.0) - distance * 0.12
            candidate = {
                "distance": distance,
                "alignment": alignment,
                "on_outward": on_outward,
                "score": score,
            }
            if best is None or candidate["score"] > best["score"]:
                best = candidate
    return best or {
        "distance": float("inf"),
        "alignment": 0.0,
        "on_outward": False,
        "score": float("-inf"),
    }


def _load_lines(path: Path) -> list[list[Point]]:
    if not path.exists():
        return []
    payload = json.loads(path.read_text(encoding="utf-8"))
    proj = projection()
    lines: list[list[Point]] = []
    for feature in payload.get("features", []):
        geometry = feature.get("geometry") or {}
        kind = geometry.get("type")
        coordinates = geometry.get("coordinates") or []
        if kind == "LineString":
            parts = [coordinates]
        elif kind == "MultiLineString":
            parts = coordinates
        else:
            parts = []
        for part in parts:
            local = [proj.project_point(float(lon), float(lat)) for lon, lat in part]
            if len(local) >= 2:
                lines.append(local)
    return lines


def _geojson_polygons(geometry: dict[str, Any]) -> list[list[list[list[float]]]]:
    kind = geometry.get("type")
    if kind == "Polygon":
        return [geometry.get("coordinates") or []]
    if kind == "MultiPolygon":
        return geometry.get("coordinates") or []
    return []


def _ring_to_local(ring: list[list[float]]) -> list[Point]:
    proj = projection()
    points = [proj.project_point(float(lon), float(lat)) for lon, lat in ring]
    if len(points) > 1 and points[0] == points[-1]:
        points.pop()
    return points


def build_inventory(
    buildings_path: Path | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    buildings_path = buildings_path or PROCESSED / "buildings_enriched.geojson"
    evidence_dir = evidence_dir or EVIDENCE
    roads = _load_lines(PROCESSED / "roads.geojson") + _load_lines(PROCESSED / "route_centerline.geojson")
    payload = json.loads(buildings_path.read_text(encoding="utf-8"))
    buildings: list[dict[str, Any]] = []
    facades: list[dict[str, Any]] = []

    for feature in payload.get("features", []):
        props = feature.get("properties") or {}
        building_id = str(props.get("feature_id") or feature.get("id") or "")
        if not building_id:
            continue
        height = props.get("height_m")
        if height is None:
            height = props.get("display_height_m")
        height = float(height) if height is not None else 25.0
        record = {
            "building_id": building_id,
            "name": props.get("name"),
            "building_type": props.get("building_type"),
            "height_m": round(height, 2),
            "height_source": props.get("height_source") or "unknown",
            "height_is_estimated": bool(props.get("height_is_estimated")),
            "parts": 0,
            "facade_count": 0,
        }
        for part_index, polygon in enumerate(_geojson_polygons(feature.get("geometry") or {})):
            if not polygon:
                continue
            ring = _ring_to_local(polygon[0])
            if len(ring) < 3:
                continue
            record["parts"] += 1
            ccw = _signed_area(ring) >= 0
            edges = _normalize_render_direction(_merge_collinear(ring, ccw))
            segments: list[Segment] = []
            for edge in edges:
                midpoint = (
                    (edge["start"][0] + edge["end"][0]) / 2.0,
                    (edge["start"][1] + edge["end"][1]) / 2.0,
                )
                metrics = _road_metrics(midpoint, edge["tangent"], edge["outward"], roads)
                segments.append({**edge, "midpoint": midpoint, "metrics": metrics, "role": "side"})
            if not segments:
                continue
            front = sorted(
                segments,
                key=lambda item: (item["metrics"]["score"], item["length"]),
                reverse=True,
            )[0]
            front["role"] = "front"
            remaining = [segment for segment in segments if segment is not front]
            if remaining:
                rear = sorted(
                    remaining,
                    key=lambda item: _dot(item["outward"], front["outward"]),
                )[0]
                rear["role"] = "rear"
            side_index = 0
            for segment in segments:
                role = segment["role"]
                if role == "front":
                    facade_key = "front"
                elif role == "rear":
                    facade_key = "rear"
                else:
                    facade_key = f"side_{side_index + 1}"
                    side_index += 1
                tangent = segment["tangent"]
                outward = segment["outward"]
                orientation = (math.degrees(math.atan2(outward[0], outward[1])) + 360.0) % 360.0
                facade_id = f"{building_id}:{facade_key}"
                is_front = role == "front"
                priority = (
                    (4.0 if is_front else 0.0)
                    + (2.0 if record["name"] else 0.0)
                    + (1.5 if record["height_source"] != "unknown" else 0.0)
                    + min(4.0, segment["length"] / 8.0)
                )
                facades.append(
                    {
                        "facade_id": facade_id,
                        "building_id": building_id,
                        "building_name": record["name"],
                        "part_index": part_index,
                        "facade_key": facade_key,
                        "role": role,
                        "start_local_m": [round(segment["start"][0], 3), round(segment["start"][1], 3)],
                        "end_local_m": [round(segment["end"][0], 3), round(segment["end"][1], 3)],
                        "midpoint_local_m": [round(segment["midpoint"][0], 3), round(segment["midpoint"][1], 3)],
                        "length_m": round(segment["length"], 2),
                        "height_m": round(height, 2),
                        "orientation_deg": round(orientation, 2),
                        "tangent_east": round(tangent[0], 6),
                        "tangent_north": round(tangent[1], 6),
                        "outward_east": round(outward[0], 6),
                        "outward_north": round(outward[1], 6),
                        "road_alignment": round(segment["metrics"]["alignment"], 4),
                        "road_distance_m": round(segment["metrics"]["distance"], 2),
                        "road_on_outward_side": bool(segment["metrics"]["on_outward"]),
                        "priority_score": round(priority, 3),
                        "evidence_grade": "D",
                        "evidence_status": "missing_photo",
                        "source_image_ids": [],
                        "texture": None,
                    }
                )
            record["facade_count"] += len(segments)
        buildings.append(record)
    return {
        "schema_version": 1,
        "generated_at": _now(),
        "aoi_version_id": _aoi_version_id(),
        "buildings": buildings,
        "facades": facades,
    }


def _aoi_version_id() -> str | None:
    source = PROCESSED / "aoi.geojson"
    if not source.exists():
        return None
    data = json.loads(source.read_text(encoding="utf-8"))
    props = data.get("properties") or (data.get("features") or [{}])[0].get("properties") or {}
    return props.get("aoi_version_id") or data.get("aoi_version_id")


def build_pilot_plan(inventory: dict[str, Any], limit: int = 5) -> dict[str, Any]:
    by_building: dict[str, list[dict[str, Any]]] = {}
    for facade in inventory["facades"]:
        by_building.setdefault(facade["building_id"], []).append(facade)
    candidates: list[dict[str, Any]] = []
    for building in inventory["buildings"]:
        fronts = [facade for facade in by_building.get(building["building_id"], []) if facade["role"] == "front"]
        if not fronts:
            continue
        front = max(fronts, key=lambda item: item["length_m"])
        if front["length_m"] < 4.2:
            continue
        reasons: list[str] = []
        score = front["priority_score"]
        if building["name"]:
            reasons.append("has_real_name")
            score += 2.0
        if building["height_source"] != "unknown":
            reasons.append("height_evidence_available")
            score += 1.5
        if building["building_type"] in {"apartments", "residential"}:
            reasons.append("representative_residential")
            score += 1.0
        if front["road_on_outward_side"]:
            reasons.append("road_on_outward_side")
            score += 1.0
        candidates.append(
            {
                "building_id": building["building_id"],
                "name": building["name"],
                "building_type": building["building_type"],
                "height_m": building["height_m"],
                "height_source": building["height_source"],
                "front_facade_id": front["facade_id"],
                "front_facade_length_m": front["length_m"],
                "front_orientation_deg": front["orientation_deg"],
                "selection_score": round(score, 3),
                "reasons": reasons,
                "status": "awaiting_authorized_photo",
            }
        )
    candidates.sort(key=lambda item: (item["selection_score"], item["front_facade_length_m"]), reverse=True)
    return {
        "schema_version": 1,
        "generated_at": _now(),
        "limit": limit,
        "note": "Pilot candidates only. No imagery is implied; each awaits an imported authorized photo.",
        "candidates": candidates[:limit],
    }


def write_inventory(evidence_dir: Path | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    evidence_dir = evidence_dir or EVIDENCE
    evidence_dir.mkdir(parents=True, exist_ok=True)
    inventory = build_inventory(evidence_dir=evidence_dir)
    (evidence_dir / "facade_inventory.json").write_text(
        json.dumps(inventory, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    plan = build_pilot_plan(inventory)
    (evidence_dir / "pilot_plan.json").write_text(
        json.dumps(plan, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return inventory, plan
