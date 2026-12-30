"""Experimental, provenance-preserving adapter to YusufEminoglu/osm2threejs.

Upstream: https://github.com/YusufEminoglu/osm2threejs (MIT).
The upstream height parser assigns three floors when height metadata is absent. This adapter
never lets that default stand in for an unknown building: unknown heights are excluded from
authoritative conversion and can only be added as explicitly flagged visualization proxies.
"""

from __future__ import annotations

import argparse
import copy
import json
from collections import Counter
from pathlib import Path
from typing import Any

from .common import PROJECT_ROOT, PROCESSED_DIR, REPORTS_DIR, read_geojson, sha256_file, utc_now, write_text_lf

OSM2THREEJS_SOURCE = "https://github.com/YusufEminoglu/osm2threejs"
OSM2THREEJS_LICENSE = "MIT"
OSM2THREEJS_REVIEWED_COMMIT = "714aeade91f2"
VALID_ROOF_SHAPES = {"flat", "gabled", "hipped", "mansard", "pyramidal", "dome", "skillion"}


def _height_status(props: dict[str, Any]) -> str:
    source = str(props.get("height_source") or "unknown")
    if props.get("geometry_is_approximate"):
        return "cmab_fragment_composite_approximation"
    if props.get("is_supplemental"):
        return "cmab_identity_reviewed_supplement"
    if source == "CMAB":
        return "cmab_ml_estimated"
    if source == "estimated_from_floors":
        return "floors_times_default_floor_height"
    if source in {"source_height", "authorized_source"}:
        return source
    return source


def prepare_osm2threejs_input(
    enriched_document: dict[str, Any],
    include_unknown_preview: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Convert Wensan `buildings_enriched.geojson` into osm2threejs input features.

    Known heights become explicit upstream ``height`` tags. Unknown heights are excluded by
    default. ``include_unknown_preview`` uses ``display_height_m`` only as a clearly labelled
    non-authoritative preview proxy for visual comparison, never as measured/estimated height.
    """
    features: list[dict[str, Any]] = []
    included_ids: list[str] = []
    excluded_unknown_ids: list[str] = []
    preview_ids: list[str] = []
    height_sources: Counter[str] = Counter()
    for feature in enriched_document.get("features", []):
        props = feature.get("properties") or {}
        feature_id = str(props.get("feature_id") or "")
        height = props.get("height_m")
        height_is_known = isinstance(height, (int, float)) and height > 0
        if not height_is_known and not include_unknown_preview:
            excluded_unknown_ids.append(feature_id)
            continue
        if height_is_known:
            visual_height = float(height)
            height_status = _height_status(props)
            is_real_height = True
        else:
            preview = props.get("display_height_m")
            if not isinstance(preview, (int, float)) or preview <= 0:
                excluded_unknown_ids.append(feature_id)
                continue
            visual_height = float(preview)
            height_status = "visualization_only_preview_not_real"
            is_real_height = False
            preview_ids.append(feature_id)
        tags: dict[str, Any] = {
            "building": str(props.get("building_type") or "yes"),
            "height": f"{visual_height:.2f}",
            "wensan:feature_id": feature_id,
            "wensan:height_status": height_status,
            "wensan:height_is_real": is_real_height,
            "wensan:height_source": str(props.get("height_source") or "unknown"),
            "wensan:height_confidence": str(props.get("height_confidence") or ""),
            "wensan:geometry_is_approximate": bool(props.get("geometry_is_approximate")),
        }
        if props.get("name"):
            tags["name"] = str(props["name"])
        if props.get("floors_above_ground") is not None:
            tags["building:levels"] = str(props["floors_above_ground"])
        roof_shape = str(props.get("roof_shape") or "flat").lower().strip()
        tags["roof:shape"] = roof_shape if roof_shape in VALID_ROOF_SHAPES else "flat"
        if props.get("facade_colour"):
            tags["building:colour"] = str(props["facade_colour"])
        if props.get("roof_colour"):
            tags["roof:colour"] = str(props["roof_colour"])
        features.append(
            {
                "type": "Feature",
                "properties": tags,
                "geometry": copy.deepcopy(feature["geometry"]),
            }
        )
        height_sources[height_status] += 1
        included_ids.append(feature_id)
    payload = {"type": "FeatureCollection", "features": features}
    metadata = {
        "source_features": len(enriched_document.get("features", [])),
        "included_source_features": len(included_ids),
        "known_height_features_included": len(included_ids) - len(preview_ids),
        "unknown_height_features_excluded": len(excluded_unknown_ids),
        "unknown_preview_proxies_included": len(preview_ids),
        "include_unknown_preview": include_unknown_preview,
        "included_feature_ids": included_ids,
        "excluded_unknown_feature_ids": excluded_unknown_ids,
        "preview_proxy_feature_ids": preview_ids,
        "height_status_counts": dict(height_sources),
    }
    return payload, metadata


def run_osm2threejs_experiment(
    output_dir: Path | None = None,
    include_unknown_preview: bool = False,
    theme: str = "Editorial Paper",
) -> dict[str, Any]:
    """Convert known-height Wensan buildings and write an auditable comparison bundle."""
    try:
        import importlib.metadata

        import osm2threejs as o3
    except ImportError as exc:  # pragma: no cover - exercised only without optional install
        raise RuntimeError("osm2threejs is not installed; install the project's Python dependencies") from exc

    output_dir = output_dir or (REPORTS_DIR / "osm2threejs_experiment")
    output_dir.mkdir(parents=True, exist_ok=True)
    source_path = PROCESSED_DIR / "buildings_enriched.geojson"
    source_doc = read_geojson(source_path)
    payload, metadata = prepare_osm2threejs_input(source_doc, include_unknown_preview)
    input_path = output_dir / "osm2threejs_input.geojson"
    write_text_lf(input_path, json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")

    # Pass one default level to upstream so that any accidental missing explicit height would
    # show up as 3.2 m and fail the mapping audit instead of silently becoming 9.6 m.
    city = o3.from_geojson(payload, theme=theme, name="Wensan3D osm2threejs probe", default_building_levels=1)
    expected_heights = {
        str(feature["properties"]["wensan:feature_id"]): float(feature["properties"]["height"])
        for feature in payload["features"]
    }
    height_mismatches = []
    unknown_detected = []
    matched_parts = 0
    part_counts: Counter[str] = Counter()
    for building in city.buildings:
        feature_id = str(building.tags.get("wensan:feature_id") or "")
        part_counts[feature_id] += 1
        expected = expected_heights.get(feature_id)
        if expected is None:
            unknown_detected.append({"height_m": building.height_m, "osm_id": building.osm_id})
            continue
        if abs(float(building.height_m) - expected) > 0.02:
            height_mismatches.append(
                {"feature_id": feature_id, "expected_height_m": expected, "converted_height_m": building.height_m}
            )
        else:
            matched_parts += 1
    roof_counts = Counter(building.roof_shape for building in city.buildings)
    hole_parts = sum(1 for building in city.buildings if building.holes)
    multipart_features = {feature_id: count for feature_id, count in part_counts.items() if count > 1}
    version = importlib.metadata.version("osm2threejs")
    report = {
        "generated_at": utc_now(),
        "status": "ok"
        if not height_mismatches and not unknown_detected and len(part_counts) == metadata["included_source_features"]
        else "mismatch",
        "library": {
            "name": "osm2threejs",
            "installed_version": version,
            "license": OSM2THREEJS_LICENSE,
            "source": OSM2THREEJS_SOURCE,
            "reviewed_commit": OSM2THREEJS_REVIEWED_COMMIT,
            "theme": theme,
        },
        "input": {
            "path": str(source_path.relative_to(PROJECT_ROOT)).replace("\\", "/"),
            "sha256": sha256_file(source_path),
            **metadata,
        },
        "conversion": {
            "building_parts": len(city.buildings),
            "unique_source_features": len(part_counts),
            "multipart_source_features": multipart_features,
            "roof_shape_counts": dict(roof_counts),
            "building_parts_with_courtyard_holes": hole_parts,
            "height_parts_matched_exactly": matched_parts,
            "height_mismatches": height_mismatches,
            "unexpected_buildings_without_wensan_feature_id": len(unknown_detected),
        },
        "height_policy": {
            "known_height_source": "explicit Wensan height_m mapped to upstream height tag",
            "unknown_height_default": "excluded; upstream default levels never used for unknown buildings",
            "include_unknown_preview": include_unknown_preview,
            "preview_proxy_tag": "wensan:height_status=visualization_only_preview_not_real",
            "upstream_default_building_levels_used_for_audit": 1,
        },
        "limitations": [
            "This experiment converts building polygons only; roads, greenery and route overlays remain in the main Wensan3D viewer.",
            "osm2threejs GLB export is a building-solid comparison artifact, not a replacement for the provenance-aware main viewer.",
            "Upstream roof geometry defaults to flat unless roof:shape exists in source properties.",
        ],
        "outputs": {},
    }
    html_path = output_dir / "osm2threejs_preview.html"
    geojson_path = output_dir / "osm2threejs_buildings_3d.geojson"
    glb_path = output_dir / "osm2threejs_buildings.glb"
    write_text_lf(html_path, city.to_html(title="Wensan3D · osm2threejs building probe"))
    write_text_lf(geojson_path, json.dumps(city.to_geojson(), ensure_ascii=False, separators=(",", ":")) + "\n")
    city.to_glb(str(glb_path))
    def display_path(path: Path) -> str:
        try:
            return str(path.relative_to(PROJECT_ROOT)).replace("\\", "/")
        except ValueError:
            return str(path).replace("\\", "/")

    report["outputs"] = {
        "input_geojson": display_path(input_path),
        "preview_html": display_path(html_path),
        "buildings_3d_geojson": display_path(geojson_path),
        "buildings_glb": display_path(glb_path),
    }
    report_path = output_dir / "osm2threejs_report.json"
    write_text_lf(report_path, json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Wensan3D osm2threejs conversion experiment")
    parser.add_argument("--include-unknown-preview", action="store_true")
    parser.add_argument("--theme", default="Editorial Paper")
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    report = run_osm2threejs_experiment(args.output_dir, args.include_unknown_preview, args.theme)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
