"""P1 quality reports, provenance, manifest and viewer data staging."""

from __future__ import annotations

import html
import json
import shutil
from collections import Counter
from pathlib import Path
from typing import Any

from .building_height_enrichment import (
    CMAB_ATTRIBUTION,
    CMAB_DOI,
    CMAB_LICENSE,
    CMAB_LICENSE_URL,
    CMAB_PAPER_DOI,
    CMAB_PROVIDER,
    CMAB_VERSION,
)
from .common import (
    CONFIG_DIR,
    DATA_DIR,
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
    write_text_lf,
)
from shapely.geometry import shape
from .versioning import current_aoi_status


def _load_layer(name: str) -> list[dict[str, Any]]:
    path = PROCESSED_DIR / f"{name}.geojson"
    return read_geojson(path).get("features", []) if path.exists() else []


def _manifest_files() -> dict[str, str]:
    result: dict[str, str] = {}
    roots = [CONFIG_DIR, PROCESSED_DIR, PROJECT_ROOT / "reports", DATA_DIR / "review"]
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
    aoi_status = current_aoi_status()
    enrichment_path = REPORTS_DIR / "building_height_enrichment.json"
    enrichment = json.loads(enrichment_path.read_text(encoding="utf-8")) if enrichment_path.exists() else {}
    base_buildings = _load_layer("buildings")
    buildings = base_buildings
    building_layer = "buildings"
    supplemental_buildings: list[dict[str, Any]] = []
    enriched_path = PROCESSED_DIR / "buildings_enriched.geojson"
    stale_enriched_message: str | None = None
    enriched_rejection_reasons: list[str] = []
    if enriched_path.exists():
        enriched_buildings = read_geojson(enriched_path).get("features", [])
        base_ids = {f["properties"].get("feature_id") for f in base_buildings}
        enriched_ids = {f["properties"].get("feature_id") for f in enriched_buildings}
        extra_ids = enriched_ids - base_ids
        extras = [f for f in enriched_buildings if f["properties"].get("feature_id") in extra_ids]
        extras_valid = all(
            f["properties"].get("is_supplemental") is True
            and f["properties"].get("height_source") == "CMAB"
            and f["properties"].get("geometry_source", "").startswith("CMAB")
            for f in extras
        )
        structural_valid = base_ids.issubset(enriched_ids) and len(enriched_buildings) == len(base_buildings) + len(extra_ids) and extras_valid
        if not structural_valid:
            enriched_rejection_reasons.append("base_or_supplemental_feature_structure_mismatch")
        base_path = PROCESSED_DIR / "buildings.geojson"
        cmab_path = PROCESSED_DIR / "cmab_hangzhou_aoi.geojson"
        cmab_source_path_for_hash = METADATA_DIR / "cmab_source.json"
        expected_fingerprints = {
            "enrichment_status": "success",
            "base_buildings_sha256": sha256_file(base_path) if base_path.exists() else None,
            "cmab_subset_sha256": sha256_file(cmab_path) if cmab_path.exists() else None,
            "cmab_source_sha256": sha256_file(cmab_source_path_for_hash) if cmab_source_path_for_hash.exists() else None,
            "aoi_sha256": aoi_status.get("current_aoi_sha256"),
            "enriched_sha256": sha256_file(enriched_path),
            "enriched_feature_count": len(enriched_buildings),
        }
        for key, expected in expected_fingerprints.items():
            if enrichment.get(key) != expected:
                enriched_rejection_reasons.append(f"{key}_mismatch")
        if structural_valid and not enriched_rejection_reasons:
            buildings = enriched_buildings
            building_layer = "buildings_enriched"
            supplemental_buildings = extras
        else:
            stale_enriched_message = (
                "buildings_enriched.geojson 未通过版本指纹校验，已回退基础建筑；"
                f"原因: {', '.join(enriched_rejection_reasons) or 'unknown'}；请重跑 enrich-heights"
            )
    cmab_source_path = METADATA_DIR / "cmab_source.json"
    cmab_source = json.loads(cmab_source_path.read_text(encoding="utf-8")) if cmab_source_path.exists() else {}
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
    if stale_enriched_message:
        issues.append(stale_enriched_message)
    if route_props.get("route_status") != "approved":
        issues.append("路线尚未人工确认，route_status=needs_manual_review；aoi.geojson 未生成，仅有 aoi_draft.geojson")
    elif not aoi_status.get("official_valid"):
        issues.append(
            "正式 AOI 未通过当前路线/走廊版本校验，查看器已回退到当前 aoi_draft；"
            f"原因: {', '.join(aoi_status.get('reasons') or [])}"
        )
    route_review_path = REPORTS_DIR / "route_review.json"
    if route_props.get("route_status") != "approved" and route_review_path.exists():
        route_review = json.loads(route_review_path.read_text(encoding="utf-8"))
        if not route_review.get("within_tolerance", False):
            snaps = route_review.get("snap_distances_m", {})
            issues.append(
                f"路线至少一个端点超出吸附容差：起点{cfg['area']['start']['name']}候选 {snaps.get('start')} m，"
                f"终点{cfg['area']['end']['name']}候选 {snaps.get('end')} m；需人工确认实际出入口"
            )
    unknown = height_sources.get("unknown", 0)
    if unknown:
        issues.append(
            f"{unknown} 栋建筑仍缺少可用高度，查看器中仅使用 display_height_m 预览；"
            f"当前 {height_sources.get('CMAB', 0)} 栋为 CMAB 机器学习估算，不能视为实测"
        )
    cmab_counts = enrichment.get("counts", {})
    if building_layer == "buildings_enriched":
        if cmab_counts.get("auto_accepted", 0) or supplemental_buildings:
            issues.append(
                f"{cmab_counts.get('auto_accepted', 0)} 栋 OSM 建筑采用 CMAB V5 机器学习估算高度（B 级、未核验）；"
                f"{len(supplemental_buildings)} 栋 OSM 缺失轮廓经楼栋身份复核后采用 CMAB 补充轮廓（几何与高度均为机器学习估算）；"
                f"{cmab_counts.get('manual_review', 0)} 栋仅有待复核候选，未覆盖真实高度"
            )
        if cmab_counts.get("conflicts", 0):
            issues.append(f"CMAB 一对一匹配发现 {cmab_counts.get('conflicts', 0)} 个一对多/多对一候选冲突，已记录在匹配报告但不自动采用")
    else:
        issues.append("尚未生成可用的 CMAB 建筑高度补充结果；可运行 download-cmab 和 enrich-heights")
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
        "buildings_layer": building_layer,
        "route": {
            "status": route_props.get("route_status", "unknown"),
            "length_m": route_props.get("route_length_m"),
            "approved": route_props.get("route_status") == "approved",
            "route_sha256": aoi_status.get("route_sha256"),
            "aoi_route_id": aoi_status.get("aoi_route_id"),
            "aoi_sha256": aoi_status.get("current_aoi_sha256"),
            "aoi_version_id": aoi_status.get("current_aoi_version_id"),
            "official_aoi_valid": aoi_status.get("official_valid"),
            "official_aoi_reasons": aoi_status.get("reasons", []),
        },
        "enriched_data": {
            "layer": building_layer,
            "fingerprints_verified": building_layer == "buildings_enriched",
            "rejection_reasons": enriched_rejection_reasons,
            "expected": {
                "base_buildings_sha256": enrichment.get("base_buildings_sha256"),
                "cmab_subset_sha256": enrichment.get("cmab_subset_sha256"),
                "aoi_sha256": enrichment.get("aoi_sha256"),
                "enriched_sha256": enrichment.get("enriched_sha256"),
                "generated_at": enrichment.get("generated_at"),
            },
        },
        "counts": {
            "buildings": len(buildings),
            "osm_buildings": len(base_buildings),
            "identity_reviewed_supplemental_buildings": len(supplemental_buildings),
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
            "authorized_source_height": height_sources.get("authorized_source", 0),
            "estimated_from_floors": height_sources.get("estimated_from_floors", 0),
            "cmab_ml_estimated": height_sources.get("CMAB", 0),
            "unknown": unknown,
            "known_ratio": round((len(buildings) - unknown) / max(1, len(buildings)), 4),
            "cmab_auto_accept": cmab_counts.get("auto_accepted", 0) if building_layer == "buildings_enriched" else 0,
            "cmab_identity_reviewed_supplements": len(supplemental_buildings),
            "cmab_manual_review": cmab_counts.get("manual_review", 0) if building_layer == "buildings_enriched" else 0,
            "cmab_conflicts": cmab_counts.get("conflicts", 0) if building_layer == "buildings_enriched" else 0,
            "cmab_height_confidence_B": sum(
                1
                for f in buildings
                if f["properties"].get("height_source") == "CMAB" and f["properties"].get("height_confidence") == "B"
            ),
            "cmab_height_confidence_C": sum(
                1
                for f in buildings
                if f["properties"].get("height_source") == "CMAB" and f["properties"].get("height_confidence") == "C"
            ),
        },
        "height_enrichment": {
            "status": "applied" if building_layer == "buildings_enriched" else "unavailable",
            "dataset": f"CMAB {CMAB_VERSION}",
            "provider": CMAB_PROVIDER,
            "doi": CMAB_DOI,
            "paper_doi": CMAB_PAPER_DOI,
            "license": CMAB_LICENSE,
            "license_url": CMAB_LICENSE_URL,
            "attribution": CMAB_ATTRIBUTION,
            "method": "ml_estimated",
            "height_is_estimated": True,
            "matches": cmab_counts,
            "coverage": enrichment.get("coverage", {}),
            "assigned_height_summary_m": enrichment.get("assigned_height_summary_m", {}),
            "assigned_match_metrics": enrichment.get("assigned_match_metrics", {}),
            "registration": {
                "chosen": enrichment.get("registration", {}).get("chosen", {}),
                "validation": enrichment.get("registration", {}).get("validation", {}),
                "control_point_selection": enrichment.get("registration", {}).get("control_point_selection", {}),
            },
            "near_threshold_auto_matches": enrichment.get("near_threshold_auto_matches", []),
            "identity_reviewed_supplemental_buildings": [
                {
                    "feature_id": f["properties"].get("feature_id"),
                    "name": f["properties"].get("name"),
                    "cmab_id": f["properties"].get("height_source_id"),
                    "height_m": f["properties"].get("height_m"),
                    "geometry_source": f["properties"].get("geometry_source"),
                    "review_method": (f["properties"].get("reference_review") or {}).get("method"),
                }
                for f in supplemental_buildings
            ],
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
            f"CMAB V5 heights ({height_sources.get('CMAB', 0)} buildings) are machine-learning estimates, not official as-built survey or LiDAR measurements; they remain unverified (confidence B/C).",
            "Supplemental JinDu Xincheng footprints are also machine-learning-derived from CMAB because OSM lacks those geometries; Baidu Maps was used only to review building identity labels, not to extract outlines or heights.",
            "JinDu Xincheng building 23 has no complete footprint in OSM or CMAB. Its displayed footprint is a low-confidence convex-hull proxy fused from two adjacent CMAB fragments (area-weighted height, geometry grade D); it is not a surveyed or source-complete outline.",
            "The CMAB registration translation is an empirical matching calibration; it is never written back to the source CMAB footprint subset.",
            "Manual-review CMAB candidates and display_height_m previews are not written to height_m.",
            "OSM tree points are sparse and are not synthesized.",
            "The route is approved by the project owner's completion instruction; any later route edit must be re-approved.",
        ],
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    write_text_lf(REPORTS_DIR / "data_quality_report.json", json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    write_text_lf(
        REPORTS_DIR / "issues.json",
        json.dumps({"issues": issues, "geometry_issues": stats.get("buildings", {}).get("issues", [])}, ensure_ascii=False, indent=2) + "\n",
    )
    rows_html = "".join(
        f"<tr><th>{html.escape(k)}</th><td>{html.escape(json.dumps(v, ensure_ascii=False))}</td></tr>"
        for k, v in [
            ("路线状态", report["route"]),
            ("要素数量", report["counts"]),
            ("建筑面积", report["areas"]["building_footprint_m2"]),
            ("绿化面积", report["areas"]["green_area_m2"]),
            ("高度来源", report["height"]),
            ("CMAB 高度补充", report["height_enrichment"]),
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
    write_text_lf(REPORTS_DIR / "data_quality_report.html", html_doc)

    attribution = f"""# Wensan3D P1 Data Attribution

- OpenStreetMap contributors — building, highway, green area and tree data — ODbL 1.0 — https://www.openstreetmap.org/copyright
- Overture Maps Foundation — building comparison data — feature-level sources / ODbL / CDLA Permissive 2.0 — https://overturemaps.org
- {CMAB_ATTRIBUTION}
  - Dataset: {CMAB_PROVIDER}, CMAB {CMAB_VERSION}; DOI https://doi.org/{CMAB_DOI}; paper DOI https://doi.org/{CMAB_PAPER_DOI}
  - License: {CMAB_LICENSE} — {CMAB_LICENSE_URL}
  - Changes: spatially filtered to the Wensan corridor; ML-estimated heights joined to OpenStreetMap footprints as confidence-B, unverified estimates; identity-reviewed CMAB-only footprints added for OSM gaps as supplemental buildings with explicit provenance (identity review is not measurement). Source CMAB geometries are not shifted on disk.
- Baidu Maps — optional map display/reference only; no map tiles or geometry are extracted by this pipeline.
- osm2threejs 0.13.0 — MIT — https://github.com/YusufEminoglu/osm2threejs — optional experimental building-to-GLB/HTML adapter; the authoritative geometry and provenance pipeline remains Wensan3D.

This project does not bundle Google Street View or other restricted map imagery as geometry.
"""
    write_text_lf(REPORTS_DIR / "attribution.md", attribution)

    src_cfg = sources_config()
    sources_doc = {
        "generated_at": utc_now(),
        "sources": [
            {"provider": "OpenStreetMap", "license": "ODbL-1.0", "url": "https://www.openstreetmap.org/copyright"},
            {"provider": "Overture Maps Foundation", "license": src_cfg["overture"]["license"], "dataset": "buildings", "release": None},
            {
                "provider": CMAB_PROVIDER,
                "license": CMAB_LICENSE,
                "license_url": CMAB_LICENSE_URL,
                "dataset": f"CMAB {CMAB_VERSION}",
                "doi": CMAB_DOI,
                "paper_doi": CMAB_PAPER_DOI,
                "attribution": CMAB_ATTRIBUTION,
                "used_for": "machine-learning estimated building heights for OSM footprints and manually identity-reviewed supplemental footprints where OSM is missing (height_confidence=B, geometry review status explicit)",
            },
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
    if cmab_source:
        sources_doc["raw_metadata"].append(
            {
                "file": "data/raw/cmab/zhejiang.zip",
                "sha256": cmab_source.get("archive_sha256"),
                "release": f"CMAB {cmab_source.get('dataset_version', CMAB_VERSION)}",
                "doi": cmab_source.get("mendeley_doi", CMAB_DOI),
                "license": cmab_source.get("license", CMAB_LICENSE),
            }
        )
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    write_text_lf(METADATA_DIR / "sources.json", json.dumps(sources_doc, ensure_ascii=False, indent=2) + "\n")
    write_text_lf(METADATA_DIR / "attribution.json", json.dumps({"generated_at": utc_now(), "attribution": attribution}, ensure_ascii=False, indent=2) + "\n")
    manifest = {
        "project": "Wensan3D",
        "stage": "P1",
        "city": "Hangzhou",
        "street": "Wensan West Road",
        "created_at": utc_now(),
        "source_versions": {
            "OpenStreetMap": "Overpass current snapshot",
            "Overture": sources_doc["sources"][1].get("release"),
            "CMAB": f"{CMAB_VERSION} ({CMAB_DOI})",
        },
        "coordinate_system": cfg["area"]["export_crs"],
        "working_crs": cfg["area"]["working_crs"],
        "route_approved": route_props.get("route_status") == "approved",
        "aoi_version": {
            "route_sha256": aoi_status.get("route_sha256"),
            "aoi_route_id": aoi_status.get("aoi_route_id"),
            "aoi_sha256": aoi_status.get("current_aoi_sha256"),
            "aoi_version_id": aoi_status.get("current_aoi_version_id"),
            "official_valid": aoi_status.get("official_valid"),
        },
        "enriched_fingerprints": enrichment.get("enrichment_status") == "success"
        and building_layer == "buildings_enriched"
        and {
            "base_buildings_sha256": enrichment.get("base_buildings_sha256"),
            "cmab_subset_sha256": enrichment.get("cmab_subset_sha256"),
            "aoi_sha256": enrichment.get("aoi_sha256"),
            "enriched_sha256": enrichment.get("enriched_sha256"),
        }
        or None,
        "files": _manifest_files(),
        "sha256": {},
    }
    manifest["sha256"] = {k: v for k, v in manifest["files"].items()}
    write_text_lf(METADATA_DIR / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

    # Stage a small viewer payload from the same P1 outputs.
    WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
    for name in ["buildings.geojson", "roads.geojson", "green_areas.geojson", "trees.geojson", "route_centerline.geojson", "aoi_draft.geojson"]:
        src = PROCESSED_DIR / name
        if src.exists():
            shutil.copy2(src, WEB_DATA_DIR / name)
    staged_aoi = WEB_DATA_DIR / "aoi.geojson"
    if aoi_status.get("official_valid"):
        shutil.copy2(PROCESSED_DIR / "aoi.geojson", staged_aoi)
    elif staged_aoi.exists():
        staged_aoi.unlink()
    aoi_layer = "aoi" if aoi_status.get("official_valid") else "aoi_draft"
    staged_enriched = WEB_DATA_DIR / "buildings_enriched.geojson"
    if building_layer == "buildings_enriched":
        shutil.copy2(enriched_path, staged_enriched)
        # Baidu's official JSAPI overlay consumes the enriched staged copy; processed base stays untouched.
        shutil.copy2(enriched_path, WEB_DATA_DIR / "buildings.geojson")
    elif staged_enriched.exists():
        staged_enriched.unlink()
    if enrichment_path.exists():
        shutil.copy2(enrichment_path, WEB_DATA_DIR / "building_height_enrichment.json")
    review_path = DATA_DIR / "review" / "cmab_review_decisions.json"
    if review_path.exists():
        shutil.copy2(review_path, WEB_DATA_DIR / "cmab_review_decisions.json")
    shutil.copy2(REPORTS_DIR / "data_quality_report.json", WEB_DATA_DIR / "data_quality_report.json")
    shutil.copy2(PROJECT_ROOT / "config" / "render.yaml", WEB_DATA_DIR / "render.yaml")
    proj = projection()
    def local_layer(name: str, features_override: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
        result = []
        for feature in features_override if features_override is not None else _load_layer(name):
            geom = _local_geometry_payload(feature, proj)
            if geom is not None:
                result.append({"id": feature["properties"].get("feature_id"), "properties": feature["properties"], "geometry": geom})
        return result
    review_candidates_layer: list[dict[str, Any]] = []
    cmab_subset_path = PROCESSED_DIR / "cmab_hangzhou_aoi.geojson"
    registration = (enrichment.get("registration") or {}).get("chosen") or {}
    if building_layer == "buildings_enriched" and cmab_subset_path.exists() and registration:
        cmab_by_id = {
            str(f["properties"].get("cmab_id")): f
            for f in read_geojson(cmab_subset_path).get("features", [])
        }
        dx = float(registration.get("dx_m") or 0.0)
        dy = float(registration.get("dy_m") or 0.0)
        for feature in buildings:
            props = feature["properties"]
            candidate = props.get("cmab_review_candidate")
            if props.get("cmab_match_status") != "manual_review" or not candidate:
                continue
            cmab_feature = cmab_by_id.get(str(candidate.get("cmab_id")))
            if not cmab_feature:
                continue
            local_raw = _local_geometry_payload(cmab_feature, proj)
            if not local_raw:
                continue

            def shift_coords(value: Any) -> Any:
                if isinstance(value, (list, tuple)) and len(value) >= 2 and isinstance(value[0], (int, float)):
                    return [round(float(value[0]) + dx, 3), round(float(value[1]) + dy, 3)]
                return [shift_coords(item) for item in value]

            review_candidates_layer.append(
                {
                    "id": f"review_{props.get('feature_id')}",
                    "properties": {
                        "feature_id": f"review_{props.get('feature_id')}",
                        "aoi_version_id": report["route"].get("aoi_version_id"),
                        "osm_feature_id": props.get("feature_id"),
                        "osm_source_id": props.get("source_id"),
                        "osm_name": props.get("name"),
                        "cmab_id": candidate.get("cmab_id"),
                        "candidate_height_m": candidate.get("height_m"),
                        "osm_height_m": props.get("height_m"),
                        "osm_height_source": props.get("height_source"),
                        "iou": candidate.get("iou"),
                        "centre_distance_m": candidate.get("centre_distance_m"),
                        "area_ratio_osm_over_cmab": candidate.get("area_ratio_osm_over_cmab"),
                        "registration_dx_m": dx,
                        "registration_dy_m": dy,
                    },
                    "geometry": {"type": local_raw["type"], "coordinates": shift_coords(local_raw["coordinates"])},
                }
            )
    viewer_payload = {
        "generated_at": utc_now(),
        "projection": "LOCAL_AEQD",
        "origin": area_config()["area"]["projection_origin"],
        "aoi_version_id": report["route"].get("aoi_version_id"),
        "buildings_layer": building_layer,
        "aoi_layer": aoi_layer,
        "layers": {
            "buildings": local_layer(building_layer, buildings),
            "roads": local_layer("roads"),
            "green_areas": local_layer("green_areas"),
            "trees": local_layer("trees"),
            "tree_rows": local_layer("tree_rows"),
            "route_centerline": local_layer("route_centerline"),
            "aoi": local_layer(aoi_layer),
            "review_candidates": review_candidates_layer,
        },
        "report": report,
    }
    write_text_lf(WEB_DATA_DIR / "viewer_scene.json", json.dumps(viewer_payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    return report
