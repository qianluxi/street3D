"""P1 processing: route candidate, AOI draft, buildings, roads, green and trees."""

from __future__ import annotations

import json
import math
import csv
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, MultiLineString, Point, mapping, shape
from shapely.ops import linemerge, nearest_points, substring, transform, unary_union

from .common import (
    DATA_DIR,
    METADATA_DIR,
    PROCESSED_DIR,
    RAW_DIR,
    REPORTS_DIR,
    area_config,
    building_height_properties,
    clean_polygon_geometry,
    feature_collection,
    go_geometry,
    osm_element_geometry,
    parse_length,
    parse_number,
    projection,
    utc_now,
    write_geojson,
)


def _elements(layer: str) -> list[dict[str, Any]]:
    path = RAW_DIR / "osm" / f"{layer}.json"
    if not path.exists():
        raise FileNotFoundError(f"Missing raw layer {path}; run download-osm first")
    return json.loads(path.read_text(encoding="utf-8")).get("elements", [])


def build_route_candidate() -> dict[str, Any]:
    cfg = area_config()["area"]
    proj = projection()
    manual_path = DATA_DIR / "input" / "route_centerline.geojson"
    if manual_path.exists():
        manual = json.loads(manual_path.read_text(encoding="utf-8"))
        if manual.get("features"):
            feature = manual["features"][0]
            props = feature.get("properties") or {}
            status = props.get("route_status") or "needs_manual_review"
            props.setdefault("feature_id", "route_wensan_manual")
            props.setdefault("source_provider", "Manual route revision")
            props.setdefault("source_license", "Project local")
            props["route_status"] = status
            write_geojson(PROCESSED_DIR / "route_centerline.geojson", [{"type": "Feature", "properties": props, "geometry": feature["geometry"]}])
            line = shape(feature["geometry"])
            local_line = go_geometry(line, proj)
            review = {
                "status": status,
                "candidate_length_m": props.get("route_length_m"),
                "source": "manual data/input/route_centerline.geojson",
                "requires_manual_approval_flag": status != "approved",
            }
            (REPORTS_DIR).mkdir(parents=True, exist_ok=True)
            (REPORTS_DIR / "route_review.json").write_text(json.dumps(review, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return {"feature": {"type": "Feature", "properties": props, "geometry": feature["geometry"]}, "review": review, "local_line": local_line}
    names = set(cfg["route_name_candidates"])
    road_lines: list[LineString] = []
    source_ways: list[str] = []
    for element in _elements("roads"):
        tags = element.get("tags") or {}
        if element.get("type") != "way" or tags.get("name") not in names:
            continue
        geom = osm_element_geometry(element)
        if isinstance(geom, LineString) and not geom.is_empty:
            road_lines.append(geom)
            source_ways.append(str(element["id"]))
    if not road_lines:
        raise RuntimeError("No named 文三西路 highway ways found in raw OSM")
    merged = linemerge(MultiLineString(road_lines))
    if isinstance(merged, MultiLineString):
        candidates = list(merged.geoms)
        line = max(candidates, key=lambda item: item.length)
    else:
        line = merged
    # Use the longer east-west extent, independent of OSM way direction.
    coords = list(line.coords)
    if coords[0][0] < coords[-1][0]:
        coords.reverse()
        line = LineString(coords)

    local_line = go_geometry(line, proj)
    start_lon = float(cfg["start"]["longitude"])
    start_lat = float(cfg["start"]["latitude"])
    end_lon = float(cfg["end"]["longitude"])
    end_lat = float(cfg["end"]["latitude"])
    end_source = cfg["end"].get("geocoder", "configured candidate")
    # Prefer the actual OSM park boundary over Nominatim's park centroid.
    park_geoms = []
    for element in _elements("green"):
        tags = element.get("tags") or {}
        if "西溪国家湿地公园" in str(tags.get("name", "")):
            raw_geom = osm_element_geometry(element)
            if raw_geom is not None and raw_geom.geom_type in ("Polygon", "MultiPolygon"):
                park_geoms.append(go_geometry(raw_geom, proj))
    park_local = unary_union(park_geoms) if park_geoms else None
    start_pt = Point(*proj.project_point(start_lon, start_lat))
    snap_start = nearest_points(local_line, start_pt)[0]
    if park_local is not None:
        snap_end, park_edge_pt = nearest_points(local_line, park_local.boundary)
        end_lon, end_lat = proj.unproject_point(park_edge_pt.x, park_edge_pt.y)
        end_source = "OSM 西溪国家湿地公园边界距文三西路最近点（候选入口，需人工确认）"
        end_distance = snap_end.distance(park_edge_pt)
    else:
        end_pt = Point(*proj.project_point(end_lon, end_lat))
        snap_end = nearest_points(local_line, end_pt)[0]
        end_distance = local_line.distance(end_pt)
    d_start = local_line.project(snap_start)
    d_end = local_line.project(snap_end)
    a, b = sorted((d_start, d_end))
    if b - a < 100:
        raise RuntimeError(f"Route trim is implausibly short: {b - a:.1f} m")
    trimmed_local = substring(local_line, a, b)
    trimmed_wgs = LineString([proj.unproject_point(x, y) for x, y in trimmed_local.coords])

    route_props = {
        "feature_id": "route_wensan_west_road_candidate",
        "source_id": ",".join(source_ways),
        "source_provider": "OpenStreetMap",
        "source_license": "ODbL-1.0",
        "name": "文三西路",
        "start_name": cfg["start"]["name"],
        "end_name": cfg["end"]["name"],
        "route_length_m": round(trimmed_local.length, 2),
        "start_route_point": [round(trimmed_wgs.coords[0][0], 7), round(trimmed_wgs.coords[0][1], 7)],
        "end_route_point": [round(trimmed_wgs.coords[-1][0], 7), round(trimmed_wgs.coords[-1][1], 7)],
        "start_snap_distance_m": round(local_line.distance(start_pt), 2),
        "end_snap_distance_m": round(end_distance, 2),
        "route_status": "needs_manual_review",
        "approval_note": "Candidate generated from public OSM and Nominatim; human map confirmation is required.",
        "created_at": utc_now(),
        "source_ways": source_ways,
    }
    route_feature = {
        "type": "Feature",
        "properties": route_props,
        "geometry": mapping(trimmed_wgs),
    }
    write_geojson(PROCESSED_DIR / "route_centerline.geojson", [route_feature])
    review = {
        "status": "needs_manual_review",
        "candidate_length_m": route_props["route_length_m"],
        "start_candidate": cfg["start"],
        "end_candidate": {**cfg["end"], "longitude": round(end_lon, 7), "latitude": round(end_lat, 7), "geocoder": end_source},
        "snap_distances_m": {
            "start": route_props["start_snap_distance_m"],
            "end": route_props["end_snap_distance_m"],
        },
        "snapped_route_endpoints": {
            "start": route_props["start_route_point"],
            "end": route_props["end_route_point"],
        },
        "tolerance_m": cfg["route_snap_tolerance_m"],
        "within_tolerance": route_props["start_snap_distance_m"] <= cfg["route_snap_tolerance_m"]
        and route_props["end_snap_distance_m"] <= cfg["route_snap_tolerance_m"],
        "next_action": "Open data/processed/route_centerline.geojson and confirm start/end on a map before approval.",
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "route_review.json").write_text(json.dumps(review, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"feature": route_feature, "review": review, "local_line": trimmed_local}


def build_aoi_draft(local_route: LineString | None = None, route_props: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = area_config()["area"]
    proj = projection()
    if local_route is None:
        route = build_route_candidate()
        local_route = route["local_line"]
        route_props = route["feature"]["properties"]
    half = float(cfg["corridor_half_width_m"])
    extension = float(cfg["endpoint_extension_m"])
    corridor = local_route.buffer(half, cap_style="flat", join_style="round")
    corridor = unary_union(
        [
            corridor,
            Point(local_route.coords[0]).buffer(half + extension, resolution=12),
            Point(local_route.coords[-1]).buffer(half + extension, resolution=12),
        ]
    )
    wgs = transform(proj.unproject_point, corridor)
    approval_status = (route_props or {}).get("route_status", "needs_manual_review")
    status = "approved" if approval_status == "approved" else "draft_route_not_approved"
    feature = {
        "type": "Feature",
        "properties": {
            "feature_id": "aoi_wensan_approved" if status == "approved" else "aoi_wensan_draft",
            "corridor_half_width_m": half,
            "endpoint_extension_m": extension,
            "route_length_m": round(local_route.length, 2),
            "route_source": "OpenStreetMap named highway",
            "route_approval_status": approval_status,
            "created_at": utc_now(),
            "working_crs": cfg["working_crs"],
            "status": status,
        },
        "geometry": mapping(wgs),
    }
    write_geojson(PROCESSED_DIR / "aoi_draft.geojson", [feature])
    return {"feature": feature, "local_geom": corridor}


def _feature(geom: Any, props: dict[str, Any]) -> dict[str, Any]:
    return {"type": "Feature", "properties": props, "geometry": mapping(geom)}


def process_buildings(aoi_local: Any | None = None) -> dict[str, Any]:
    cfg = area_config()["building"]
    proj = projection()
    if aoi_local is None:
        aoi_local = build_aoi_draft()["local_geom"]
    features = []
    issues = []
    repaired = 0
    rejected = 0
    for element in _elements("buildings"):
        raw_geom = osm_element_geometry(element)
        if raw_geom is None or raw_geom.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        fixed, was_repaired, repair_status = clean_polygon_geometry(raw_geom)
        if fixed is None:
            rejected += 1
            issues.append({"source_id": str(element.get("id")), "issue": repair_status})
            continue
        if fixed.area <= 0:
            rejected += 1
            continue
        local = go_geometry(fixed, proj)
        if not local.intersects(aoi_local):
            continue
        if local.intersection(aoi_local).area <= 0:
            continue
        tags = {str(k): str(v) for k, v in (element.get("tags") or {}).items()}
        height = building_height_properties(tags, cfg)
        quality = "D" if was_repaired else height["data_quality"]
        if was_repaired:
            repaired += 1
            issues.append(
                {
                    "source_id": str(element.get("id")),
                    "issue": "geometry_repaired",
                    "original_type": raw_geom.geom_type,
                    "repaired_type": fixed.geom_type,
                    "original_valid": bool(raw_geom.is_valid),
                }
            )
        props = {
            "feature_id": f"osm_building_{element.get('type')}_{element['id']}",
            "source_id": str(element["id"]),
            "source_provider": "OpenStreetMap",
            "source_license": "ODbL-1.0",
            "building_type": tags.get("building", "yes"),
            "name": tags.get("name"),
            **height,
            "roof_shape": tags.get("roof:shape"),
            "facade_material": tags.get("building:material"),
            "facade_colour": tags.get("building:colour"),
            "roof_colour": tags.get("roof:colour"),
            "area_m2": round(float(local.area), 2),
            "data_quality": quality,
            "geometry_repaired": was_repaired,
            "source_tags": tags,
            "verification_status": "unverified",
        }
        features.append(_feature(fixed, props))
    authorized_csv = DATA_DIR / "input" / "authorized_building_heights.csv"
    if authorized_csv.exists():
        overrides = {}
        with authorized_csv.open("r", encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                if row.get("source_id") and row.get("height_m"):
                    overrides[str(row["source_id"]).strip()] = row
        for feature in features:
            props = feature["properties"]
            override = overrides.get(str(props["source_id"]))
            if not override:
                continue
            props["height_m"] = round(float(override["height_m"]), 2)
            props["display_height_m"] = props["height_m"]
            props["height_source"] = "authorized_source"
            props["height_is_estimated"] = False
            props["data_quality"] = "A"
            props["verification_status"] = "verified"
            if override.get("floors_above_ground"):
                props["floors_above_ground"] = int(float(override["floors_above_ground"]))
            props["height_provenance"] = {
                "provider": override.get("provider") or "authorized/manual input",
                "license": override.get("license") or "",
                "document": override.get("document") or "",
                "verified_at": override.get("verified_at") or "",
            }
    write_geojson(PROCESSED_DIR / "buildings.geojson", features)
    stats = {
        "count": len(features),
        "repaired": repaired,
        "rejected_invalid": rejected,
        "height_known": sum(1 for f in features if f["properties"]["height_m"] is not None),
        "height_explicit": sum(1 for f in features if f["properties"]["height_source"] == "source_height"),
        "height_estimated_from_floors": sum(1 for f in features if f["properties"]["height_source"] == "estimated_from_floors"),
        "height_unknown": sum(1 for f in features if f["properties"]["height_source"] == "unknown"),
        "issues": issues,
    }
    return stats


def process_roads(aoi_local: Any | None = None) -> dict[str, Any]:
    proj = projection()
    if aoi_local is None:
        aoi_local = build_aoi_draft()["local_geom"]
    aoi_buffered = aoi_local.buffer(20)
    names = set(area_config()["area"]["route_name_candidates"])
    features = []
    for element in _elements("roads"):
        if element.get("type") != "way":
            continue
        geom = osm_element_geometry(element)
        if not isinstance(geom, LineString) or geom.is_empty:
            continue
        local = go_geometry(geom, proj)
        if not local.intersects(aoi_buffered):
            continue
        clipped = local.intersection(aoi_buffered)
        if clipped.is_empty or clipped.geom_type not in ("LineString", "MultiLineString"):
            continue
        wgs = transform(proj.unproject_point, clipped)
        tags = {str(k): str(v) for k, v in (element.get("tags") or {}).items()}
        width = parse_length(tags.get("width"))
        lanes = parse_number(tags.get("lanes"))
        props = {
            "feature_id": f"osm_road_{element['id']}",
            "source_id": str(element["id"]),
            "source_provider": "OpenStreetMap",
            "source_license": "ODbL-1.0",
            "name": tags.get("name") or tags.get("name:zh"),
            "highway_class": tags.get("highway"),
            "lanes": int(round(lanes)) if lanes is not None else None,
            "width_m": width,
            "visual_width_m": width if width is not None else 12.0,
            "width_is_estimated": width is None,
            "surface": tags.get("surface"),
            "oneway": tags.get("oneway"),
            "sidewalk": tags.get("sidewalk"),
            "lit": tags.get("lit"),
            "is_target_road": bool(tags.get("name") in names),
            "source_tags": tags,
            "data_quality": "A" if tags.get("name") and width is not None else "B" if tags.get("name") else "C",
            "verification_status": "unverified",
        }
        features.append(_feature(wgs, props))
    write_geojson(PROCESSED_DIR / "roads.geojson", features)
    return {"count": len(features), "target_road_segments": sum(1 for f in features if f["properties"]["is_target_road"])}


def _green_type(tags: dict[str, str]) -> str:
    if tags.get("leisure") in ("park", "nature_reserve"):
        return "park"
    if tags.get("leisure") == "garden":
        return "garden"
    if tags.get("landuse"):
        return tags["landuse"]
    if tags.get("natural"):
        return tags["natural"]
    if tags.get("barrier") == "hedge":
        return "hedge"
    return "other"


def process_green(aoi_local: Any | None = None) -> dict[str, Any]:
    proj = projection()
    if aoi_local is None:
        aoi_local = build_aoi_draft()["local_geom"]
    features = []
    for element in _elements("green"):
        geom = osm_element_geometry(element)
        if geom is None or geom.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        fixed, _, _ = clean_polygon_geometry(geom)
        if fixed is None:
            continue
        local = go_geometry(fixed, proj)
        if not local.intersects(aoi_local):
            continue
        clipped = local.intersection(aoi_local)
        if clipped.is_empty or clipped.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        wgs = transform(proj.unproject_point, clipped)
        tags = {str(k): str(v) for k, v in (element.get("tags") or {}).items()}
        features.append(
            _feature(
                wgs,
                {
                    "feature_id": f"osm_green_{element.get('type')}_{element['id']}",
                    "source_id": str(element["id"]),
                    "source_provider": "OpenStreetMap",
                    "source_license": "ODbL-1.0",
                    "green_type": _green_type(tags),
                    "name": tags.get("name"),
                    "area_m2": round(float(clipped.area), 2),
                    "source_tags": tags,
                    "data_quality": "B",
                    "verification_status": "unverified",
                },
            )
        )
    write_geojson(PROCESSED_DIR / "green_areas.geojson", features)
    return {"count": len(features), "area_m2": round(sum(f["properties"]["area_m2"] for f in features), 2)}


def process_trees() -> dict[str, Any]:
    proj = projection()
    features = []
    tree_rows = []
    for element in _elements("trees"):
        tags = {str(k): str(v) for k, v in (element.get("tags") or {}).items()}
        if element.get("type") == "node" and tags.get("natural") == "tree":
            lon, lat = float(element["lon"]), float(element["lat"])
            height = parse_length(tags.get("height"))
            crown = parse_length(tags.get("diameter_crown")) or parse_length(tags.get("crown_diameter"))
            props = {
                "feature_id": f"osm_tree_{element['id']}",
                "source_id": str(element["id"]),
                "source_provider": "OpenStreetMap",
                "source_license": "ODbL-1.0",
                "species": tags.get("species"),
                "tree_type": tags.get("tree:type") or tags.get("leaf_type"),
                "height_m": height,
                "crown_diameter_m": crown,
                "height_is_estimated": False,
                "data_quality": "A" if tags.get("species") and height else "B",
                "verification_status": "unverified",
                "source_tags": tags,
            }
            features.append({"type": "Feature", "properties": props, "geometry": {"type": "Point", "coordinates": [lon, lat]}})
        elif element.get("type") == "way" and tags.get("natural") == "tree_row":
            geom = osm_element_geometry(element)
            if isinstance(geom, LineString):
                tree_rows.append(
                    _feature(
                        geom,
                        {
                            "feature_id": f"osm_tree_row_{element['id']}",
                            "source_id": str(element["id"]),
                            "source_provider": "OpenStreetMap",
                            "source_license": "ODbL-1.0",
                            "name": tags.get("name"),
                            "source_tags": tags,
                            "verification_status": "unverified",
                        },
                    )
                )
    measured_trees = DATA_DIR / "input" / "measured_trees.geojson"
    if measured_trees.exists():
        manual = json.loads(measured_trees.read_text(encoding="utf-8"))
        existing_ids = {f["properties"]["feature_id"] for f in features}
        for feature in manual.get("features", []):
            props = feature.setdefault("properties", {})
            feature_id = props.setdefault("feature_id", f"measured_tree_{len(existing_ids) + 1}")
            if feature_id in existing_ids:
                continue
            props.setdefault("source_provider", "Authorized/manual measurement")
            props.setdefault("source_license", "")
            props.setdefault("verification_status", "verified")
            props.setdefault("data_quality", "A")
            props.setdefault("height_is_estimated", False)
            features.append(feature)
            existing_ids.add(feature_id)
    write_geojson(PROCESSED_DIR / "trees.geojson", features)
    write_geojson(PROCESSED_DIR / "tree_rows.geojson", tree_rows)
    return {"point_count": len(features), "tree_row_count": len(tree_rows)}


def process_all() -> dict[str, Any]:
    route = build_route_candidate()
    aoi = build_aoi_draft(route["local_line"], route["feature"]["properties"])
    stats = {
        "processed_at": utc_now(),
        "route": route["review"],
        "buildings": process_buildings(aoi["local_geom"]),
        "roads": process_roads(aoi["local_geom"]),
        "green_areas": process_green(aoi["local_geom"]),
        "trees": process_trees(),
    }
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    (METADATA_DIR / "processing_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return stats
