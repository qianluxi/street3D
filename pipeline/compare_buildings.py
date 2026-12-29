"""Compare OSM and Overture building footprints without deleting either source."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from shapely.geometry import shape
from shapely.strtree import STRtree

from .common import PROCESSED_DIR, RAW_DIR, REPORTS_DIR, go_geometry, projection, read_geojson, utc_now


def compare() -> dict[str, Any]:
    overture_path = RAW_DIR / "overture" / "buildings.geojson"
    if not overture_path.exists():
        report = {
            "status": "unavailable",
            "reason": "Overture building download has not produced data/raw/overture/buildings.geojson",
            "compared_at": utc_now(),
        }
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        (REPORTS_DIR / "building_comparison.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return report
    proj = projection()
    osm_doc = read_geojson(PROCESSED_DIR / "buildings.geojson")
    overture_doc = read_geojson(overture_path)
    osm_rows = []
    for feature in osm_doc.get("features", []):
        geom = shape(feature["geometry"])
        local = go_geometry(geom, proj)
        if not local.is_empty:
            osm_rows.append((feature["properties"], local))
    over_rows = []
    height_available = 0
    for feature in overture_doc.get("features", []):
        try:
            geom = shape(feature["geometry"])
        except Exception:  # noqa: BLE001
            continue
        if geom.geom_type == "GeometryCollection":
            polys = [part for part in geom.geoms if part.geom_type in ("Polygon", "MultiPolygon")]
            if not polys:
                continue
            from shapely.ops import unary_union
            geom = unary_union(polys)
        if geom.geom_type not in ("Polygon", "MultiPolygon") or geom.is_empty:
            continue
        local = go_geometry(geom, proj)
        props = feature.get("properties") or {}
        if props.get("height") is not None or props.get("num_floors") is not None:
            height_available += 1
        over_rows.append((props, local, feature.get("id") or props.get("id")))
    tree = STRtree([geom for _, geom, _ in over_rows])
    candidates = []
    osm_with_overlap = 0
    same_source_count = 0
    for osm_props, geom in osm_rows:
        indices = tree.query(geom.buffer(20.0))
        found = False
        for index in indices:
            over_props, over_geom, over_feature_id = over_rows[int(index)]
            union = geom.union(over_geom).area
            intersection = geom.intersection(over_geom).area
            iou = intersection / union if union > 0 else 0.0
            distance = geom.centroid.distance(over_geom.centroid)
            if iou >= 0.35 or distance <= 8.0:
                found = True
                sources = over_props.get("sources") or []
                same_source_osm = any(
                    str(source.get("dataset", "")).lower() == "openstreetmap"
                    for source in sources
                    if isinstance(source, dict)
                )
                if same_source_osm:
                    same_source_count += 1
                candidates.append(
                    {
                        "osm_id": osm_props.get("source_id"),
                        "overture_id": over_feature_id,
                        "same_source_osm": same_source_osm,
                        "iou": round(float(iou), 4),
                        "center_distance_m": round(float(distance), 2),
                        "area_osm_m2": round(float(geom.area), 2),
                        "area_overture_m2": round(float(over_geom.area), 2),
                        "status": "same_source_osm"
                        if same_source_osm
                        else "possible_duplicate"
                        if iou >= 0.60 and distance <= 12
                        else "nearby_different",
                        "overture_height": over_props.get("height"),
                        "overture_num_floors": over_props.get("num_floors"),
                        "overture_sources": over_props.get("sources"),
                    }
                )
        if found:
            osm_with_overlap += 1
    report = {
        "status": "ok",
        "compared_at": utc_now(),
        "osm_buildings_in_corridor": len(osm_rows),
        "overture_buildings_in_bbox": len(over_rows),
        "overture_height_or_floor_available": height_available,
        "osm_buildings_with_overlap": osm_with_overlap,
        "same_source_osm_matches": same_source_count,
        "overlap_ratio": round(osm_with_overlap / max(1, len(osm_rows)), 4),
        "possible_duplicate_count": sum(1 for row in candidates if row["status"] == "possible_duplicate"),
        "candidates": candidates,
        "note": "No feature from either source is deleted; this report is for future master-data reconciliation.",
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "building_comparison.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report
