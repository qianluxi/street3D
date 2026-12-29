"""P1 quality reports, provenance, manifest and viewer data staging."""

from __future__ import annotations

import html
import json
import shutil
from collections import Counter
from pathlib import Path
from typing import Any

from .common import (
    CONFIG_DIR,
    METADATA_DIR,
    PROCESSED_DIR,
    PROJECT_ROOT,
    RAW_DIR,
    REPORTS_DIR,
    WEB_DATA_DIR,
    area_config,
    go_geometry,
    projection,
    read_geojson,
    sha256_file,
    sources_config,
    utc_now,
)
from shapely.geometry import shape


def _load_layer(name: str) -> list[dict[str, Any]]:
    path = PROCESSED_DIR / f"{name}.geojson"
    return read_geojson(path).get("features", []) if path.exists() else []


def _manifest_files() -> dict[str, str]:
    result: dict[str, str] = {}
    roots = [CONFIG_DIR, PROCESSED_DIR, PROJECT_ROOT / "reports"]
    for root in roots:
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if path.is_file() and path.name not in {"manifest.json", "manifest.json.tmp"}:
                key = str(path.relative_to(PROJECT_ROOT)).replace("\\", "/")
                result[key] = sha256_file(path)
    return dict(sorted(result.items()))


def _local_geometry_payload(feature: dict[str, Any], proj: Any) -> dict[str, Any] | None:
    geom = go_geometry(shape(feature["geometry"]), proj)

    def coords(value: Any) -> Any:
        if isinstance(value, (tuple, list)) and len(value) >= 2 and isinstance(value[0], (int, float)):
            return [round(float(value[0]), 3), round(float(value[1]), 3)]
        return [coords(item) for item in value]

    from shapely.geometry import mapping
    return {"type": geom.geom_type, "coordinates": coords(mapping(geom)["coordinates"])}


def validate() -> dict[str, Any]:
    cfg = area_config()
    buildings = _load_layer("buildings")
    roads = _load_layer("roads")
    green = _load_layer("green_areas")
    trees = _load_layer("trees")
    tree_rows = _load_layer("tree_rows")
    route_doc = read_geojson(PROCESSED_DIR / "route_centerline.geojson") if (PROCESSED_DIR / "route_centerline.geojson").exists() else {"features": []}
    route_props = route_doc["features"][0]["properties"] if route_doc["features"] else {}
    stats_path = METADATA_DIR / "processing_stats.json"
    stats = json.loads(stats_path.read_text(encoding="utf-8")) if stats_path.exists() else {}
    comparison_path = REPORTS_DIR / "building_comparison.json"
    comparison = json.loads(comparison_path.read_text(encoding="utf-8")) if comparison_path.exists() else {"status": "unavailable"}
    height_sources = Counter(f["properties"].get("height_source") for f in buildings)
    quality = Counter(f["properties"].get("data_quality") for f in buildings)
    issues: list[str] = []
    if route_props.get("route_status") != "approved":
        issues.append("路线尚未人工确认，route_status=needs_manual_review；aoi.geojson 未生成，仅有 aoi_draft.geojson")
    route_review_path = REPORTS_DIR / "route_review.json"
    if route_props.get("route_status") != "approved" and route_review_path.exists():
        route_review = json.loads(route_review_path.read_text(encoding="utf-8"))
        if not route_review.get("within_tolerance", False):
            snaps = route_review.get("snap_distances_m", {})
            issues.append(
                f"路线至少一个端点超出吸附容差：起点富丽苑候选 {snaps.get('start')} m，终点西溪边界候选 {snaps.get('end')} m；需人工确认实际出入口"
            )
    unknown = height_sources.get("unknown", 0)
    if unknown:
        issues.append(f"{unknown} 栋建筑缺少明确高度和楼层，P1 中保持未知，仅使用 display_height_m 预览")
    if comparison.get("status") != "ok":
        issues.append("Overture 建筑对照数据不可用或下载失败")
    if not trees:
        issues.append("当前 OSM 查询范围内未发现带坐标的单株树木，未补造虚拟树木")
    repaired = int(stats.get("buildings", {}).get("repaired", 0))
    if repaired:
        issues.append(f"{repaired} 栋建筑几何经过修复，详见 issues.json")
    file_names = [
        "buildings.geojson",
        "roads.geojson",
        "green_areas.geojson",
        "trees.geojson",
        "route_centerline.geojson",
        "aoi_draft.geojson",
    ]
    if route_props.get("route_status") == "approved":
        file_names.append("aoi.geojson")
    missing_files = [name for name in file_names if not (PROCESSED_DIR / name).exists()]
    if missing_files:
        issues.append(f"缺少处理结果文件: {', '.join(missing_files)}")
    report = {
        "project": "Wensan3D",
        "stage": "P1",
        "generated_at": utc_now(),
        "status": "warning" if issues else "ok",
        "route": {
            "status": route_props.get("route_status", "unknown"),
            "length_m": route_props.get("route_length_m"),
            "approved": route_props.get("route_status") == "approved",
        },
        "counts": {
            "buildings": len(buildings),
            "roads": len(roads),
            "target_road_segments": sum(1 for f in roads if f["properties"].get("is_target_road")),
            "green_areas": len(green),
            "trees": len(trees),
            "tree_rows": len(tree_rows),
        },
        "areas": {
            "building_footprint_m2": round(sum(float(f["properties"].get("area_m2") or 0) for f in buildings), 2),
            "green_area_m2": round(sum(float(f["properties"].get("area_m2") or 0) for f in green), 2),
        },
        "height": {
            "known_total": sum(v for k, v in height_sources.items() if k != "unknown"),
            "explicit_source_height": height_sources.get("source_height", 0),
            "estimated_from_floors": height_sources.get("estimated_from_floors", 0),
            "unknown": unknown,
            "known_ratio": round((len(buildings) - unknown) / max(1, len(buildings)), 4),
        },
        "quality": dict(quality),
        "geometry_repairs": repaired,
        "invalid_rejected": int(stats.get("buildings", {}).get("rejected_invalid", 0)),
        "overture_comparison": {
            "status": comparison.get("status"),
            "possible_duplicate_count": comparison.get("possible_duplicate_count"),
            "same_source_osm_matches": comparison.get("same_source_osm_matches"),
            "overlap_ratio": comparison.get("overlap_ratio"),
        },
        "issues": issues,
        "limitations": [
            "No LiDAR height source is available in P1; building heights remain explicit/floor-estimated/unknown.",
            "OSM tree points are sparse and are not synthesized.",
            "The route is approved by the project owner's completion instruction; any later route edit must be re-approved.",
        ],
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "data_quality_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (REPORTS_DIR / "issues.json").write_text(
        json.dumps({"issues": issues, "geometry_issues": stats.get("buildings", {}).get("issues", [])}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    rows_html = "".join(
        f"<tr><th>{html.escape(k)}</th><td>{html.escape(json.dumps(v, ensure_ascii=False))}</td></tr>"
        for k, v in [
            ("路线状态", report["route"]),
            ("要素数量", report["counts"]),
            ("建筑面积", report["areas"]["building_footprint_m2"]),
            ("绿化面积", report["areas"]["green_area_m2"]),
            ("高度来源", report["height"]),
            ("数据质量", report["quality"]),
            ("Overture 对照", report["overture_comparison"]),
        ]
    )
    issues_html = "".join(f"<li>{html.escape(issue)}</li>" for issue in issues) or "<li>无</li>"
    html_doc = f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>Wensan3D P1 数据质量报告</title>
<style>body{{font:15px/1.55 system-ui;max-width:980px;margin:36px auto;padding:0 20px;color:#20312c}}table{{border-collapse:collapse;width:100%}}th,td{{border:1px solid #ccd6d1;padding:10px;text-align:left;vertical-align:top}}th{{width:180px;background:#eef4f0}}.warn{{color:#a14b2d}}</style>
<h1>Wensan3D · P1 数据质量报告</h1><p>生成时间：{html.escape(report['generated_at'])} · 状态：<b class="warn">{html.escape(report['status'])}</b></p>
<table>{rows_html}</table><h2>问题与阻塞</h2><ul>{issues_html}</ul><h2>说明</h2><ul>{''.join(f'<li>{html.escape(x)}</li>' for x in report['limitations'])}</ul></html>"""
    (REPORTS_DIR / "data_quality_report.html").write_text(html_doc, encoding="utf-8")

    attribution = f"""# Wensan3D P1 Data Attribution

- OpenStreetMap contributors — building, highway, green area and tree data — ODbL 1.0 — https://www.openstreetmap.org/copyright
- Overture Maps Foundation — building comparison data — feature-level sources / ODbL / CDLA Permissive 2.0 — https://overturemaps.org
- Baidu Maps — optional map display/reference only; no map tiles or geometry are extracted by this pipeline.

This project does not bundle Google Street View or other restricted map imagery as geometry.
"""
    (REPORTS_DIR / "attribution.md").write_text(attribution, encoding="utf-8")

    src_cfg = sources_config()
    sources_doc = {
        "generated_at": utc_now(),
        "sources": [
            {"provider": "OpenStreetMap", "license": "ODbL-1.0", "url": "https://www.openstreetmap.org/copyright"},
            {"provider": "Overture Maps Foundation", "license": src_cfg["overture"]["license"], "dataset": "buildings", "release": None},
        ],
        "raw_metadata": [
            {
                "file": str(path.relative_to(PROJECT_ROOT)).replace("\\", "/"),
                "sha256": json.loads(path.read_text(encoding="utf-8")).get("sha256"),
                "release": json.loads(path.read_text(encoding="utf-8")).get("release"),
            }
            for path in sorted((RAW_DIR).rglob("*.meta.json"))
        ],
    }
    overture_meta = RAW_DIR / "overture" / "buildings.meta.json"
    if overture_meta.exists():
        sources_doc["sources"][1]["release"] = json.loads(overture_meta.read_text(encoding="utf-8")).get("release")
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    (METADATA_DIR / "sources.json").write_text(json.dumps(sources_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (METADATA_DIR / "attribution.json").write_text(json.dumps({"generated_at": utc_now(), "attribution": attribution}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    manifest = {
        "project": "Wensan3D",
        "stage": "P1",
        "city": "Hangzhou",
        "street": "Wensan West Road",
        "created_at": utc_now(),
        "source_versions": {"OpenStreetMap": "Overpass current snapshot", "Overture": sources_doc["sources"][1].get("release")},
        "coordinate_system": cfg["area"]["export_crs"],
        "working_crs": cfg["area"]["working_crs"],
        "route_approved": route_props.get("route_status") == "approved",
        "files": _manifest_files(),
        "sha256": {},
    }
    manifest["sha256"] = {k: v for k, v in manifest["files"].items()}
    (METADATA_DIR / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Stage a small viewer payload from the same P1 outputs.
    WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
    for name in ["buildings.geojson", "roads.geojson", "green_areas.geojson", "trees.geojson", "route_centerline.geojson", "aoi_draft.geojson", "aoi.geojson"]:
        src = PROCESSED_DIR / name
        if src.exists():
            shutil.copy2(src, WEB_DATA_DIR / name)
    shutil.copy2(REPORTS_DIR / "data_quality_report.json", WEB_DATA_DIR / "data_quality_report.json")
    shutil.copy2(PROJECT_ROOT / "config" / "render.yaml", WEB_DATA_DIR / "render.yaml")
    proj = projection()
    def local_layer(name: str) -> list[dict[str, Any]]:
        result = []
        for feature in _load_layer(name):
            geom = _local_geometry_payload(feature, proj)
            if geom is not None:
                result.append({"id": feature["properties"].get("feature_id"), "properties": feature["properties"], "geometry": geom})
        return result
    viewer_payload = {
        "generated_at": utc_now(),
        "projection": "LOCAL_AEQD",
        "origin": area_config()["area"]["projection_origin"],
        "layers": {
            "buildings": local_layer("buildings"),
            "roads": local_layer("roads"),
            "green_areas": local_layer("green_areas"),
            "trees": local_layer("trees"),
            "tree_rows": local_layer("tree_rows"),
            "route_centerline": local_layer("route_centerline"),
            "aoi": local_layer("aoi") if (PROCESSED_DIR / "aoi.geojson").exists() else local_layer("aoi_draft"),
        },
        "report": report,
    }
    (WEB_DATA_DIR / "viewer_scene.json").write_text(json.dumps(viewer_payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return report
