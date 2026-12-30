"""CMAB building-height enrichment for the Wensan OSM building set.

Workflow:
  1. download/extract the CC BY 4.0 Zhejiang CMAB archive and keep only the natural-city
     shapefiles intersecting the approved AOI;
  2. project OSM and CMAB footprints into the same local AEQD metre frame;
  3. estimate a small registration translation, compute IoU/centre/area per candidate;
  4. greedily enforce one-to-one auto matches (IoU >= 0.65, centre <= 5 m);
  5. write buildings_enriched.geojson plus review/conflict reports.

CMAB heights are ML estimates, never survey heights. They are written as height_source="CMAB",
height_method="ml_estimated", height_is_estimated=True and data_quality="B".
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import statistics
import struct
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any

import geopandas as gpd
import requests
from shapely import affinity
from shapely.geometry import mapping, shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree

from .common import (
    DATA_DIR,
    METADATA_DIR,
    PROCESSED_DIR,
    PROJECT_ROOT,
    RAW_DIR,
    REPORTS_DIR,
    go_geometry,
    projection,
    read_geojson,
    utc_now,
    write_geojson,
    write_text_lf,
)
from .versioning import current_aoi_status

CMAB_DOI = "10.17632/b4t2wxhn2y.5"
CMAB_FIGSHARE_ARTICLE = 27992417
CMAB_PAPER_DOI = "10.1038/s41597-025-04730-5"
CMAB_LICENSE = "CC-BY-4.0"
CMAB_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/"
CMAB_VERSION = "V5"
CMAB_REFERENCE_YEAR = 2025
CMAB_PROVIDER = "CMAB (Tsinghua University research team)"
CMAB_ATTRIBUTION = (
    "Zhang, Yecheng; Zhao, Huimin; Long, Ying (2025). CMAB: The World's First National-Scale "
    "Multi-Attribute Building Dataset. Mendeley Data V5. DOI 10.17632/b4t2wxhn2y.5. CC BY 4.0."
)
SUPPLEMENT_REGISTRY = DATA_DIR / "input" / "cmab_identity_reviewed_supplements.csv"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _figshare_article() -> dict[str, Any]:
    response = requests.get(
        f"https://api.figshare.com/v2/articles/{CMAB_FIGSHARE_ARTICLE}",
        headers={"User-Agent": "Wensan3D-CMAB/1.0"},
        timeout=45,
    )
    response.raise_for_status()
    return response.json()


def _download_file(url: str, destination: Path, expected_size: int | None = None) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() and (expected_size is None or destination.stat().st_size == expected_size):
        return
    temp = destination.with_suffix(destination.suffix + ".part")
    with requests.get(url, stream=True, headers={"User-Agent": "Wensan3D-CMAB/1.0"}, timeout=120) as response:
        response.raise_for_status()
        with temp.open("wb") as handle:
            for chunk in response.iter_content(1024 * 1024):
                if chunk:
                    handle.write(chunk)
    if expected_size is not None and temp.stat().st_size != expected_size:
        raise RuntimeError(f"CMAB download size mismatch: {temp.stat().st_size} != {expected_size}")
    temp.replace(destination)


def _describe_shp_header(handle: Any) -> tuple[float, float, float, float]:
    header = handle.read(100)
    if len(header) != 100:
        raise RuntimeError("Invalid shapefile header")
    return struct.unpack("<4d", header[36:68])


def _approved_aoi_context() -> dict[str, Any]:
    status = current_aoi_status()
    if not status["official_valid"]:
        reasons = ", ".join(status["reasons"]) or "unknown"
        raise RuntimeError(f"Current approved official AOI is not valid for CMAB processing: {reasons}")
    return status


def _build_cmab_subset(
    shapefiles: list[Path],
    bbox_3857: tuple[float, float, float, float],
    aoi_status: dict[str, Any],
    provenance: dict[str, Any],
) -> dict[str, Any]:
    frames = []
    for shapefile in shapefiles:
        frame = gpd.read_file(shapefile, bbox=bbox_3857)
        if len(frame):
            frames.append(frame.to_crs(4326))
    if not frames:
        raise RuntimeError("CMAB natural-city files contain no features in the AOI bounding box")
    cmab = gpd.GeoDataFrame(
        __import__("pandas").concat(frames, ignore_index=True),
        crs="EPSG:4326",
    )
    cmab = cmab[cmab.geometry.notna() & ~cmab.geometry.is_empty].copy()
    cmab = cmab[cmab.geometry.is_valid].copy()
    features = []
    for row in cmab.itertuples(index=False):
        data = row._asdict()
        geom = data.pop("geometry")
        props = {
            "cmab_id": str(data.get("merged_id")),
            "height_m": float(data["Height"]) if data.get("Height") is not None and math.isfinite(float(data["Height"])) else None,
            "function": data.get("Function"),
            "age": data.get("Age"),
            "quality": data.get("Quality"),
            "structure": data.get("Structure"),
            "style": data.get("Style"),
            "source_provider": CMAB_PROVIDER,
            "source_license": CMAB_LICENSE,
        }
        features.append({"type": "Feature", "properties": props, "geometry": mapping(geom)})
    filtered_path = PROCESSED_DIR / "cmab_hangzhou_aoi.geojson"
    write_geojson(filtered_path, features)
    official_feature = aoi_status["official_feature"]
    aoi_wgs84_bbox = [round(float(v), 7) for v in shape(official_feature["geometry"]).bounds]
    source_record = {
        **provenance,
        "provider": CMAB_PROVIDER,
        "dataset": "CMAB-The World's First National-Scale Multi-Attribute Building Dataset",
        "dataset_version": CMAB_VERSION,
        "mendeley_doi": CMAB_DOI,
        "paper_doi": CMAB_PAPER_DOI,
        "figshare_article": CMAB_FIGSHARE_ARTICLE,
        "figshare_url": f"https://figshare.com/articles/dataset/{CMAB_FIGSHARE_ARTICLE}",
        "mendeley_url": "https://data.mendeley.com/datasets/b4t2wxhn2y/5",
        "license": CMAB_LICENSE,
        "license_url": CMAB_LICENSE_URL,
        "attribution": CMAB_ATTRIBUTION,
        "generated_at": utc_now(),
        "aoi_sha256": aoi_status["current_aoi_sha256"],
        "aoi_route_id": aoi_status["aoi_route_id"],
        "route_sha256": aoi_status["route_sha256"],
        "aoi_version_id": aoi_status["current_aoi_version_id"],
        "aoi_bbox": aoi_wgs84_bbox,
        "aoi_3857_bbox": [round(v, 3) for v in bbox_3857],
        "filtered_geojson_sha256": _sha256(filtered_path),
        "features_in_aoi_bbox": len(features),
        "height_nonnull": sum(1 for f in features if f["properties"]["height_m"] is not None),
    }
    METADATA_DIR.mkdir(parents=True, exist_ok=True)
    write_text_lf(METADATA_DIR / "cmab_source.json", json.dumps(source_record, ensure_ascii=False, indent=2) + "\n")
    return source_record | {"filtered_geojson": str(filtered_path)}


def download_and_extract_cmab(force: bool = False, keep_archive: bool = True) -> dict[str, Any]:
    cmab_raw = RAW_DIR / "cmab"
    cmab_raw.mkdir(parents=True, exist_ok=True)
    article = _figshare_article()
    files = {item["name"]: item for item in article.get("files", [])}
    required = ["zhejiang.zip", "README.txt", "metadata.csv"]
    for name in required:
        if name not in files:
            raise RuntimeError(f"CMAB Figshare article is missing {name}")
    archive = cmab_raw / "zhejiang.zip"
    for name in ["README.txt", "metadata.csv"]:
        _download_file(files[name]["download_url"], cmab_raw / name, int(files[name]["size"]))
    if force and archive.exists():
        archive.unlink()
    _download_file(files["zhejiang.zip"]["download_url"], archive, int(files["zhejiang.zip"]["size"]))

    aoi_status = _approved_aoi_context()
    aoi = gpd.GeoDataFrame.from_features([aoi_status["official_feature"]], crs=4326)
    bbox = tuple(float(v) for v in aoi.to_crs(3857).total_bounds)
    extracted: list[Path] = []
    with zipfile.ZipFile(archive) as bundle:
        shapefiles = [info for info in bundle.infolist() if info.filename.lower().endswith(".shp")]
        for info in shapefiles:
            with bundle.open(info) as handle:
                xmin, ymin, xmax, ymax = _describe_shp_header(handle)
            if not (xmax < bbox[0] or xmin > bbox[2] or ymax < bbox[1] or ymin > bbox[3]):
                stem = Path(info.filename).stem
                folder = cmab_raw / stem
                folder.mkdir(parents=True, exist_ok=True)
                for extension in (".shp", ".dbf", ".prj", ".shx", ".cpg"):
                    member = str(Path(info.filename).with_suffix(extension)).replace("\\", "/")
                    data = bundle.read(member)
                    target = folder / (stem + extension)
                    target.write_bytes(data)
                extracted.append(folder / (stem + ".shp"))
    if not extracted:
        raise RuntimeError("No CMAB natural-city shapefile intersects the Wenzan AOI")
    provenance = {
        "downloaded_at": utc_now(),
        "archive_size_bytes": int(files["zhejiang.zip"]["size"]),
        "archive_sha256": _sha256(archive),
        "archive_retained": bool(keep_archive),
        "extracted_natural_city_files": [str(p.relative_to(PROJECT_ROOT)).replace("\\", "/") for p in extracted],
    }
    record = _build_cmab_subset(extracted, bbox, aoi_status, provenance)
    if not keep_archive and archive.exists():
        archive.unlink()
    return record


def refresh_cmab_subset_from_cache() -> dict[str, Any]:
    """Re-filter already extracted natural-city files when the approved AOI changes."""
    record_path = METADATA_DIR / "cmab_source.json"
    existing = json.loads(record_path.read_text(encoding="utf-8")) if record_path.exists() else {}
    relative_files = existing.get("extracted_natural_city_files") or []
    shapefiles = [PROJECT_ROOT / rel for rel in relative_files]
    if not shapefiles or any(not path.exists() for path in shapefiles):
        raise RuntimeError("No cached extracted CMAB natural-city shapefile is available")
    aoi_status = _approved_aoi_context()
    aoi = gpd.GeoDataFrame.from_features([aoi_status["official_feature"]], crs=4326)
    bbox = tuple(float(v) for v in aoi.to_crs(3857).total_bounds)
    preserved = {
        key: existing[key]
        for key in (
            "downloaded_at",
            "archive_size_bytes",
            "archive_sha256",
            "archive_retained",
            "extracted_natural_city_files",
        )
        if key in existing
    }
    preserved.setdefault("extracted_natural_city_files", relative_files)
    return _build_cmab_subset(shapefiles, bbox, aoi_status, preserved)


def cmab_cache_status() -> dict[str, Any]:
    filtered = PROCESSED_DIR / "cmab_hangzhou_aoi.geojson"
    source_path = METADATA_DIR / "cmab_source.json"
    aoi_status = current_aoi_status()
    reasons: list[str] = []
    record = json.loads(source_path.read_text(encoding="utf-8")) if source_path.exists() else {}
    if not aoi_status["official_valid"]:
        reasons.append("official_aoi_invalid")
    if not filtered.exists():
        reasons.append("missing_cmab_subset")
    if not record:
        reasons.append("missing_cmab_source_metadata")
    if record:
        if record.get("dataset_version") != CMAB_VERSION:
            reasons.append("dataset_version_mismatch")
        if record.get("aoi_sha256") != aoi_status.get("current_aoi_sha256"):
            reasons.append("aoi_sha256_mismatch")
        if record.get("aoi_route_id") != aoi_status.get("aoi_route_id"):
            reasons.append("aoi_route_id_mismatch")
        if filtered.exists() and record.get("filtered_geojson_sha256") != _sha256(filtered):
            reasons.append("cmab_subset_sha256_mismatch")
    return {
        "ok": not reasons,
        "reasons": reasons,
        "subset": str(filtered),
        "source_record": str(source_path),
        "aoi_sha256": aoi_status.get("current_aoi_sha256"),
        "aoi_route_id": aoi_status.get("aoi_route_id"),
        "aoi_version_id": aoi_status.get("current_aoi_version_id"),
        "cmab_subset_sha256": record.get("filtered_geojson_sha256"),
    }


def ensure_cmab_subset(force_download: bool = False, keep_archive: bool = False) -> dict[str, Any]:
    status = cmab_cache_status()
    if status["ok"] and not force_download:
        return {"status": "cache_hit", **status}
    if not force_download:
        try:
            record = refresh_cmab_subset_from_cache()
            return {"status": "refiltered_from_cached_shapefile", **cmab_cache_status(), "record": record}
        except RuntimeError:
            pass
    record = download_and_extract_cmab(force_download, keep_archive=keep_archive)
    return {"status": "downloaded_and_extracted", **cmab_cache_status(), "record": record}


def _candidate_metrics(osm_geom: Any, cmab_geom: Any) -> dict[str, float]:
    union = osm_geom.union(cmab_geom).area
    intersection = osm_geom.intersection(cmab_geom).area
    return {
        "iou": float(intersection / union) if union > 0 else 0.0,
        "centre_distance_m": float(osm_geom.centroid.distance(cmab_geom.centroid)),
        "area_ratio_osm_over_cmab": float(osm_geom.area / cmab_geom.area) if cmab_geom.area > 0 else 0.0,
    }


def _grid_search_shift(osm_geoms: list[Any], cmab_geoms: list[Any]) -> tuple[float, float, dict[str, Any]]:
    """Small registration search; CMAB footprints are not altered on disk.

    CMAB and OSM footprints show a small, consistent local registration offset. The search
    ranks integer-metre shifts by how many footprints can pass the fixed acceptance rules,
    then by review candidates and total best-IoU. This is only a matching calibration, not
    a claim that the source dataset is generally offset by the same amount.
    """
    best: tuple[int, int, float, float, float] | None = None
    chosen = (0.0, 0.0)
    tested = []
    for dx in (-4.0, -3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0, 4.0):
        for dy in (-12.0, -11.0, -10.0, -9.0, -8.0, -7.0, -6.0, -5.0, -4.0):
            shifted = [affinity.translate(geom, xoff=dx, yoff=dy) for geom in cmab_geoms]
            tree = STRtree(shifted)
            auto = 0
            review = 0
            total = 0.0
            for osm_geom in osm_geoms:
                candidates = [int(i) for i in tree.query(osm_geom.buffer(12.0))]
                best_iou = 0.0
                best_dist = 999.0
                for index in candidates:
                    metrics = _candidate_metrics(osm_geom, shifted[index])
                    if metrics["iou"] > best_iou:
                        best_iou = metrics["iou"]
                        best_dist = metrics["centre_distance_m"]
                total += best_iou
                if best_iou >= 0.65 and best_dist <= 5.0:
                    auto += 1
                elif best_iou >= 0.30:
                    review += 1
            tested.append({"dx_m": dx, "dy_m": dy, "auto": auto, "review": review, "total_iou": round(total, 4)})
            key = (auto, review, total, -abs(dx), -abs(dy))
            if best is None or key > best:
                best = key
                chosen = (dx, dy)
    assert best is not None
    dx, dy = chosen
    return dx, dy, {
        "chosen": {"dx_m": dx, "dy_m": dy},
        "best_auto": best[0],
        "best_review": best[1],
        "grid_step_m": 1.0,
        "grid_dx_range_m": [-4.0, 4.0],
        "grid_dy_range_m": [-12.0, -4.0],
        "auto_range_across_grid": [min(t["auto"] for t in tested), max(t["auto"] for t in tested)],
        "max_total_iou_on_grid": max(t["total_iou"] for t in tested),
        "tested": tested,
    }


def _evaluate_registration_shift(
    osm_geoms: list[Any],
    shifted_cmab_geoms: list[Any],
    auto_iou: float,
    auto_centre_m: float,
    review_iou: float,
) -> dict[str, Any]:
    tree = STRtree(shifted_cmab_geoms)
    auto = 0
    review = 0
    best_ious: list[float] = []
    for osm_geom in osm_geoms:
        best_iou = 0.0
        best_distance = 999.0
        for raw_index in tree.query(osm_geom.buffer(15.0)):
            metrics = _candidate_metrics(osm_geom, shifted_cmab_geoms[int(raw_index)])
            if metrics["iou"] > best_iou:
                best_iou = metrics["iou"]
                best_distance = metrics["centre_distance_m"]
        best_ious.append(best_iou)
        if best_iou >= auto_iou and best_distance <= auto_centre_m:
            auto += 1
        elif best_iou >= review_iou:
            review += 1
    return {
        "count": len(osm_geoms),
        "auto": auto,
        "review": review,
        "unmatched": len(osm_geoms) - auto - review,
        "coverage": round((auto + review) / max(1, len(osm_geoms)), 4),
        "best_iou_median": round(statistics.median(best_ious), 4) if best_ious else None,
    }


def _select_registration_controls(
    osm_features: list[dict[str, Any]],
    osm_geoms: list[Any],
    max_controls: int = 12,
) -> list[int]:
    """Pick well-shaped, reasonably large footprints spread along the corridor.

    These are selected by geometry only, before looking at CMAB overlap, and are excluded
    from the holdout metrics reported by the enrichment run.
    """
    candidates: list[int] = []
    for index, geom in enumerate(osm_geoms):
        convex_area = float(geom.convex_hull.area)
        if geom.area < 250.0 or convex_area <= 0:
            continue
        if geom.area / convex_area < 0.88:
            continue
        candidates.append(index)
    if len(candidates) < 4:
        return list(range(len(osm_geoms)))
    ordered = sorted(candidates, key=lambda i: (float(osm_geoms[i].centroid.x), i))
    count = min(max_controls, len(ordered))
    if count == 1:
        chosen = [ordered[0]]
    else:
        chosen = [ordered[round(k * (len(ordered) - 1) / (count - 1))] for k in range(count)]
    return sorted(set(chosen))


def load_identity_reviewed_supplements(cmab_features: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Build supplemental footprints from identity-reviewed CMAB-only buildings.

    Registry rows are added only after manual identity review. Geometry and height come from
    CMAB (CC BY 4.0). A registry row may name two or more adjacent CMAB fragments as
    ``id1+id2``; those are fused into an explicitly approximate convex-hull proxy with an
    area-weighted height. Reviewers may use official Baidu Maps labels, but no Baidu geometry
    or height is read, copied or stored here.
    """
    if not SUPPLEMENT_REGISTRY.exists():
        return [], []
    by_id = {str(feature["properties"].get("cmab_id")): feature for feature in cmab_features}
    proj = projection()
    features: list[dict[str, Any]] = []
    audit: list[dict[str, Any]] = []
    seen: set[str] = set()
    with SUPPLEMENT_REGISTRY.open("r", encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            cmab_id = str(row.get("cmab_id") or "").strip()
            cmab_ids = [part.strip() for part in cmab_id.split("+") if part.strip()]
            name = str(row.get("building_name") or "").strip()
            sources = [by_id.get(part) for part in cmab_ids]
            if not cmab_ids or not name or any(source is None for source in sources) or cmab_id in seen:
                audit.append({"cmab_id": cmab_id, "building_name": name, "status": "skipped_missing_or_duplicate_cmab"})
                continue
            source_props = [(source.get("properties") or {}) for source in sources if source is not None]
            heights = [props.get("height_m") for props in source_props]
            if any(height is None or not math.isfinite(float(height)) for height in heights):
                audit.append({"cmab_id": cmab_id, "building_name": name, "status": "skipped_missing_cmab_height"})
                continue
            is_composite = len(cmab_ids) > 1
            if is_composite:
                local_parts = [go_geometry(shape(source["geometry"]), proj) for source in sources if source is not None]
                local_geom = unary_union(local_parts).convex_hull
                part_areas = [float(part.area) for part in local_parts]
                weighted_height = sum(float(h) * area for h, area in zip(heights, part_areas)) / sum(part_areas)
                geom = transform(proj.unproject_point, local_geom)
                local_area = float(local_geom.area)
                height_rounded = round(weighted_height, 2)
                feature_id = f"cmab_supplement_{'_'.join(cmab_ids)}"
                geometry_source = (
                    f"CMAB fragment composite proxy: convex hull of CMAB fragments {'+'.join(cmab_ids)}; "
                    "approximate visualization geometry, not a single source footprint"
                )
                height_method = "ml_estimated_fragment_composite_area_weighted"
                height_confidence = "C"
                data_quality = "D"
                verification_status = "label_reviewed_geometry_approximate"
                supplemental_reason = (
                    "OSM footprint missing; CMAB contains only adjacent fragments at the official Baidu label position; "
                    "the convex-hull footprint and area-weighted height are low-confidence project approximations"
                )
                cmab_function = "/".join(sorted({str(props.get("function")) for props in source_props if props.get("function")}))
                cmab_age = "/".join(str(props.get("age")) for props in source_props if props.get("age") is not None)
                provenance_method = "machine-learning fragment estimates combined by area-weighted mean; geometry by convex hull"
                composite_provenance: dict[str, Any] = {
                    "method": "convex_hull + area_weighted_height",
                    "source_fragments": [
                        {
                            "cmab_id": part,
                            "height_m": round(float(height), 2),
                            "geometry_area_m2": round(area, 2),
                        }
                        for part, height, area in zip(cmab_ids, heights, part_areas)
                    ],
                }
            else:
                source = sources[0]
                assert source is not None
                geom = shape(source["geometry"])
                local_area = float(go_geometry(geom, proj).area)
                height_rounded = round(float(heights[0]), 2)
                feature_id = f"cmab_supplement_{cmab_id}"
                geometry_source = "CMAB V5 machine-learning footprint; added because OSM footprint is missing"
                height_method = "ml_estimated"
                height_confidence = "B"
                data_quality = "C"
                verification_status = "label_reviewed_geometry_unverified"
                supplemental_reason = "OSM footprint missing; building identity manually reviewed against an official Baidu Maps label"
                cmab_function = source_props[0].get("function")
                cmab_age = source_props[0].get("age")
                provenance_method = "machine-learning estimate and machine-learning-derived footprint"
                composite_provenance = {}
            props = {
                "feature_id": feature_id,
                "source_id": f"cmab_{cmab_id}",
                "source_provider": CMAB_PROVIDER,
                "source_license": CMAB_LICENSE,
                "building_type": "apartments",
                "name": name,
                "height_m": height_rounded,
                "display_height_m": height_rounded,
                "height_source": "CMAB",
                "height_method": height_method,
                "height_is_estimated": True,
                "floors_above_ground": None,
                "height_confidence": height_confidence,
                "height_reference_year": CMAB_REFERENCE_YEAR,
                "height_source_id": cmab_id,
                "height_license": CMAB_LICENSE,
                "verification_status": verification_status,
                "data_quality": data_quality,
                "area_m2": round(local_area, 2),
                "geometry_repaired": False,
                "source_tags": {"building": "apartments"},
                "geometry_source": geometry_source,
                "geometry_is_approximate": is_composite,
                "is_supplemental": True,
                "supplemental_reason": supplemental_reason,
                "cmab_match_status": "identity_reviewed_composite_proxy" if is_composite else "identity_reviewed_supplemental_footprint",
                "cmab_height_applied": True,
                "cmab_function": cmab_function,
                "cmab_age": cmab_age,
                "height_provenance": {
                    "provider": CMAB_PROVIDER,
                    "dataset": f"CMAB {CMAB_VERSION}",
                    "doi": CMAB_DOI,
                    "paper_doi": CMAB_PAPER_DOI,
                    "method": provenance_method,
                    "license": CMAB_LICENSE,
                    "license_url": CMAB_LICENSE_URL,
                    "reference_year": CMAB_REFERENCE_YEAR,
                    "reference_year_basis": "dataset release year; not a survey date",
                    "previous": {"height_source": "missing_from_OSM"},
                    **({"composite": composite_provenance} if composite_provenance else {}),
                },
                "reference_review": {
                    "method": row.get("review_method") or "manual review",
                    "building_name": name,
                    "label_offset_m": float(row.get("label_offset_m") or 0.0),
                    "reviewed_at": row.get("reviewed_at") or "",
                    "note": row.get("note") or "",
                    "baidu_geometry_or_height_extracted": False,
                },
            }
            features.append({"type": "Feature", "properties": props, "geometry": mapping(geom)})
            audit.append(
                {
                    "cmab_id": cmab_id,
                    "building_name": name,
                    "feature_id": feature_id,
                    "status": "added_as_approximate_identity_reviewed_composite" if is_composite else "added_as_identity_reviewed_supplemental_footprint",
                    "height_m": height_rounded,
                    "height_confidence": height_confidence,
                    "area_m2": round(local_area, 2),
                    "geometry_is_approximate": is_composite,
                }
            )
            seen.add(cmab_id)
    return features, audit


def enrich_heights(
    auto_iou: float = 0.65,
    auto_centre_m: float = 5.0,
    review_iou: float = 0.30,
    shift: tuple[float, float] | None = None,
    verify_cache: bool = True,
) -> dict[str, Any]:
    cmab_path = PROCESSED_DIR / "cmab_hangzhou_aoi.geojson"
    building_path = PROCESSED_DIR / "buildings.geojson"
    if not cmab_path.exists() or not building_path.exists():
        raise RuntimeError("Run process and download-cmab before enrich-heights")
    if verify_cache:
        cache = cmab_cache_status()
        if not cache["ok"]:
            raise RuntimeError(f"CMAB subset is stale or invalid for the current approved AOI: {cache['reasons']}")
    osm_doc = read_geojson(building_path)
    cmab_doc = read_geojson(cmab_path)
    proj = projection()
    osm_features = osm_doc.get("features", [])
    cmab_features = cmab_doc.get("features", [])
    osm_geoms = [go_geometry(shape(f["geometry"]), proj) for f in osm_features]
    cmab_geoms_raw = [go_geometry(shape(f["geometry"]), proj) for f in cmab_features]
    control_indices = _select_registration_controls(osm_features, osm_geoms)
    if shift is None:
        dx, dy, search = _grid_search_shift([osm_geoms[i] for i in control_indices], cmab_geoms_raw)
    else:
        dx, dy = shift
        search = {"chosen": {"dx_m": dx, "dy_m": dy}, "manual_override": True}
    cmab_geoms = [affinity.translate(geom, xoff=dx, yoff=dy) for geom in cmab_geoms_raw]
    control_set = set(control_indices)
    holdout_indices = [i for i in range(len(osm_geoms)) if i not in control_set]
    search["control_point_selection"] = {
        "method": "regular_large_footprints_spread_along_route_before_cmab_matching",
        "criteria": {"min_area_m2": 250.0, "min_convexity": 0.88, "max_controls": 12},
        "osm_feature_ids": [osm_features[i]["properties"].get("feature_id") for i in control_indices],
    }
    search["validation"] = {
        "mode": "control_point_registration_with_holdout_evaluation",
        "control": _evaluate_registration_shift(
            [osm_geoms[i] for i in control_indices], cmab_geoms, auto_iou, auto_centre_m, review_iou
        ),
        "holdout": _evaluate_registration_shift(
            [osm_geoms[i] for i in holdout_indices], cmab_geoms, auto_iou, auto_centre_m, review_iou
        ),
        "all": _evaluate_registration_shift(osm_geoms, cmab_geoms, auto_iou, auto_centre_m, review_iou),
    }
    tree = STRtree(cmab_geoms)

    all_pairs: list[dict[str, Any]] = []
    for oi, osm_geom in enumerate(osm_geoms):
        for raw_index in tree.query(osm_geom.buffer(15.0)):
            ci = int(raw_index)
            metrics = _candidate_metrics(osm_geom, cmab_geoms[ci])
            if metrics["iou"] < review_iou:
                continue
            cmab_props = cmab_features[ci]["properties"]
            all_pairs.append(
                {
                    "osm_index": oi,
                    "osm_id": osm_features[oi]["properties"].get("source_id"),
                    "osm_feature_id": osm_features[oi]["properties"].get("feature_id"),
                    "cmab_index": ci,
                    "cmab_id": cmab_props.get("cmab_id"),
                    "cmab_height_m": cmab_props.get("height_m"),
                    "cmab_function": cmab_props.get("function"),
                    "cmab_age": cmab_props.get("age"),
                    **metrics,
                    "auto_candidate": metrics["iou"] >= auto_iou and metrics["centre_distance_m"] <= auto_centre_m,
                }
            )

    # Greedy one-to-one auto assignment: highest IoU, then closest centroid.
    assigned: list[dict[str, Any]] = []
    used_osm: set[int] = set()
    used_cmab: set[int] = set()
    auto_conflicts: list[dict[str, Any]] = []
    for pair in sorted(all_pairs, key=lambda p: (-p["iou"], p["centre_distance_m"])):
        if not pair["auto_candidate"]:
            continue
        if pair["osm_index"] in used_osm or pair["cmab_index"] in used_cmab:
            auto_conflicts.append({**pair, "conflict": "one_to_many_or_many_to_one_auto"})
            continue
        used_osm.add(pair["osm_index"])
        used_cmab.add(pair["cmab_index"])
        pair["match_status"] = "auto_accept"
        assigned.append(pair)

    assigned_osm = {p["osm_index"]: p for p in assigned}
    assigned_cmab = {p["cmab_index"] for p in assigned}
    review: list[dict[str, Any]] = []
    review_osm: set[int] = set()
    review_cmab: set[int] = set()
    review_conflicts: list[dict[str, Any]] = []
    blocked_by_auto: list[dict[str, Any]] = []
    candidates = sorted(
        (p for p in all_pairs if not p["auto_candidate"]),
        key=lambda p: (-p["iou"], p["centre_distance_m"]),
    )
    for pair in candidates:
        if pair["osm_index"] in used_osm or pair["cmab_index"] in assigned_cmab:
            blocked_by_auto.append({**pair, "blocked_by": "auto_assignment"})
            continue
        if pair["osm_index"] in review_osm or pair["cmab_index"] in review_cmab:
            review_conflicts.append({**pair, "conflict": "one_to_many_or_many_to_one_review"})
            continue
        review_osm.add(pair["osm_index"])
        review_cmab.add(pair["cmab_index"])
        pair["match_status"] = "manual_review"
        review.append(pair)
    review_by_osm = {p["osm_index"]: p for p in review}

    enriched_features = json.loads(json.dumps(osm_doc))["features"]
    near_threshold_keys = {
        (p["osm_index"], p["cmab_index"])
        for p in assigned
        if p["iou"] < 0.68 or p["centre_distance_m"] > 4.5
    }
    for index, feature in enumerate(enriched_features):
        props = feature["properties"]
        match = assigned_osm.get(index)
        if match:
            height = match["cmab_height_m"]
            # Existing explicit/authorized heights remain higher priority than an ML estimate.
            height_applied = props.get("height_source") not in {"source_height", "authorized_source"} and height is not None
            match["height_applied"] = height_applied
            if height_applied:
                original = {
                    "height_m": props.get("height_m"),
                    "display_height_m": props.get("display_height_m"),
                    "height_source": props.get("height_source"),
                    "data_quality": props.get("data_quality"),
                }
                props.update(
                    {
                        "height_m": round(float(height), 2),
                        "display_height_m": round(float(height), 2),
                        "height_source": "CMAB",
                        "height_method": "ml_estimated",
                        "height_is_estimated": True,
                        "height_confidence": "B",
                        "height_reference_year": CMAB_REFERENCE_YEAR,
                        "height_source_id": str(match["cmab_id"]),
                        "height_license": CMAB_LICENSE,
                        "match_iou": round(float(match["iou"]), 4),
                        "match_centre_distance_m": round(float(match["centre_distance_m"]), 2),
                        "match_area_ratio": round(float(match["area_ratio_osm_over_cmab"]), 3),
                        "verification_status": "unverified",
                        "data_quality": "D" if props.get("data_quality") == "D" else "B",
                        "height_provenance": {
                            "provider": CMAB_PROVIDER,
                            "dataset": f"CMAB {CMAB_VERSION}",
                            "doi": CMAB_DOI,
                            "paper_doi": CMAB_PAPER_DOI,
                            "method": "machine-learning estimate",
                            "license": CMAB_LICENSE,
                            "license_url": CMAB_LICENSE_URL,
                            "reference_year": CMAB_REFERENCE_YEAR,
                            "reference_year_basis": "dataset release year; source processing snapshot is not a survey date",
                            "previous": original,
                        },
                        "cmab_function": match["cmab_function"],
                        "cmab_age": match["cmab_age"],
                    }
                )
            props["cmab_match_status"] = "auto_accept"
            props["cmab_height_applied"] = height_applied
            props["match_near_threshold"] = (match["osm_index"], match["cmab_index"]) in near_threshold_keys
            if not height_applied:
                props["cmab_height_not_applied_reason"] = "existing_explicit_or_authorized_height_retained"
        elif index in review_by_osm:
            candidate = review_by_osm[index]
            props["cmab_match_status"] = "manual_review"
            props["cmab_review_candidate"] = {
                "cmab_id": candidate["cmab_id"],
                "height_m": candidate["cmab_height_m"],
                "iou": round(float(candidate["iou"]), 4),
                "centre_distance_m": round(float(candidate["centre_distance_m"]), 2),
                "area_ratio_osm_over_cmab": round(float(candidate["area_ratio_osm_over_cmab"]), 3),
            }
        else:
            props["cmab_match_status"] = "unmatched"

    supplement_features, supplement_audit = load_identity_reviewed_supplements(cmab_features)
    enriched_features.extend(supplement_features)

    enriched_path = PROCESSED_DIR / "buildings_enriched.geojson"
    write_geojson(enriched_path, enriched_features)
    assigned_keys = {(p["osm_index"], p["cmab_index"]) for p in assigned}
    review_keys = {(p["osm_index"], p["cmab_index"]) for p in review}
    conflict_keys = {
        (p["osm_index"], p["cmab_index"])
        for p in [*auto_conflicts, *review_conflicts, *blocked_by_auto]
    }
    for pair in all_pairs:
        key = (pair["osm_index"], pair["cmab_index"])
        pair["assigned"] = key in assigned_keys
        pair["review"] = key in review_keys
        if key in assigned_keys:
            pair["match_status"] = "auto_accept"
        elif key in review_keys:
            pair["match_status"] = "manual_review"
        elif key in conflict_keys:
            pair["match_status"] = "conflict_or_blocked"
        else:
            pair["match_status"] = "not_selected"
    matches_csv = REPORTS_DIR / "building_height_matches.csv"
    matches_csv.parent.mkdir(parents=True, exist_ok=True)
    columns = [
        "osm_id",
        "osm_feature_id",
        "cmab_id",
        "cmab_height_m",
        "iou",
        "centre_distance_m",
        "area_ratio_osm_over_cmab",
        "auto_candidate",
        "match_status",
        "assigned",
        "review",
    ]
    with matches_csv.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
        writer.writeheader()
        for pair in sorted(all_pairs, key=lambda p: (-p["iou"], p["osm_index"])):
            writer.writerow({key: pair.get(key) for key in columns})

    height_sources = Counter(f["properties"].get("height_source") for f in enriched_features)
    quality = Counter(f["properties"].get("data_quality") for f in enriched_features)
    assigned_heights = [float(p["cmab_height_m"]) for p in assigned if p["cmab_height_m"] is not None]
    assigned_ious = [float(p["iou"]) for p in assigned]
    assigned_distances = [float(p["centre_distance_m"]) for p in assigned]
    assigned_area_ratios = [float(p["area_ratio_osm_over_cmab"]) for p in assigned]
    near_threshold_matches = [
        {
            "osm_feature_id": p.get("osm_feature_id"),
            "osm_id": p.get("osm_id"),
            "cmab_id": p.get("cmab_id"),
            "iou": round(float(p["iou"]), 4),
            "centre_distance_m": round(float(p["centre_distance_m"]), 2),
            "cmab_height_m": round(float(p["cmab_height_m"]), 2) if p.get("cmab_height_m") is not None else None,
            "review_recommendation": "manual_spot_check_near_auto_threshold",
        }
        for p in assigned
        if (p["osm_index"], p["cmab_index"]) in near_threshold_keys
    ]
    aoi_status = current_aoi_status()
    cmab_source_path = METADATA_DIR / "cmab_source.json"
    output_fingerprints = {
        "enrichment_status": "success",
        "generated_at": utc_now(),
        "base_buildings_sha256": _sha256(building_path),
        "cmab_subset_sha256": _sha256(cmab_path),
        "cmab_source_sha256": _sha256(cmab_source_path) if cmab_source_path.exists() else None,
        "aoi_sha256": aoi_status.get("current_aoi_sha256"),
        "aoi_route_id": aoi_status.get("aoi_route_id"),
        "aoi_version_id": aoi_status.get("current_aoi_version_id"),
        "enriched_sha256": _sha256(enriched_path),
        "enriched_feature_count": len(enriched_features),
    }
    report = {
        "generated_at": utc_now(),
        **output_fingerprints,
        "dataset": f"CMAB {CMAB_VERSION}",
        "doi": CMAB_DOI,
        "paper_doi": CMAB_PAPER_DOI,
        "license": CMAB_LICENSE,
        "license_url": CMAB_LICENSE_URL,
        "attribution": CMAB_ATTRIBUTION,
        "thresholds": {
            "auto_accept": {"iou_min": auto_iou, "centre_distance_max_m": auto_centre_m},
            "manual_review": {"iou_min": review_iou},
        },
        "registration": search,
        "counts": {
            "osm_buildings": len(osm_features),
            "cmab_aoi_features": len(cmab_features),
            "candidate_pairs": len(all_pairs),
            "auto_accepted": len(assigned),
            "manual_review": len(review),
            "unmatched_osm": len(osm_features) - len(assigned) - len(review),
            "identity_reviewed_supplemental_footprints_added": len(supplement_features),
            "enriched_output_buildings": len(enriched_features),
            "conflicts": len(auto_conflicts) + len(review_conflicts),
            "auto_conflicts": len(auto_conflicts),
            "review_conflicts": len(review_conflicts),
            "review_candidates_blocked_by_auto_assignment": len(blocked_by_auto),
        },
        "coverage": {
            "auto_ratio": round(len(assigned) / len(osm_features), 4) if osm_features else 0,
            "auto_plus_review_ratio": round((len(assigned) + len(review)) / len(osm_features), 4) if osm_features else 0,
        },
        "assigned_height_summary_m": {
            "min": round(min(assigned_heights), 2) if assigned_heights else None,
            "max": round(max(assigned_heights), 2) if assigned_heights else None,
            "mean": round(sum(assigned_heights) / len(assigned_heights), 2) if assigned_heights else None,
            "median": round(statistics.median(assigned_heights), 2) if assigned_heights else None,
        },
        "assigned_match_metrics": {
            "iou_min": round(min(assigned_ious), 4) if assigned_ious else None,
            "iou_median": round(statistics.median(assigned_ious), 4) if assigned_ious else None,
            "iou_max": round(max(assigned_ious), 4) if assigned_ious else None,
            "centre_distance_max_m": round(max(assigned_distances), 2) if assigned_distances else None,
            "area_ratio_min": round(min(assigned_area_ratios), 3) if assigned_area_ratios else None,
            "area_ratio_max": round(max(assigned_area_ratios), 3) if assigned_area_ratios else None,
        },
        "height_sources_after": dict(height_sources),
        "quality_after": dict(quality),
        "near_threshold_auto_matches": near_threshold_matches,
        "output": {
            "enriched_geojson": str(enriched_path.relative_to(PROCESSED_DIR.parent.parent)).replace("\\", "/"),
            "matches_csv": str(matches_csv.relative_to(PROCESSED_DIR.parent.parent)).replace("\\", "/"),
        },
        "auto_matches": assigned,
        "review_candidates": review,
        "identity_reviewed_supplemental_footprints": supplement_audit,
        "conflicts": [*auto_conflicts, *review_conflicts],
        "review_candidates_blocked_by_auto_assignment": blocked_by_auto,
        "notes": [
            "CMAB heights are ML estimates from remote sensing/street-view features, not official as-built surveys.",
            "CMAB polygon registration translation is applied only during matching; raw CMAB GeoJSON remains unshifted.",
            "Manual-review candidates do not overwrite height_m until independently verified.",
            "Existing explicit or authorized heights are retained instead of being overwritten by CMAB.",
            "Supplemental footprints use CMAB geometry and height only after manual identity review; linked Baidu labels are audit references, not extracted geometry or height.",
        ],
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    write_text_lf(REPORTS_DIR / "building_height_enrichment.json", json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    md = [
        "# CMAB building height enrichment",
        "",
        f"- Dataset: CMAB {CMAB_VERSION}, DOI `{CMAB_DOI}`, paper DOI `{CMAB_PAPER_DOI}`, license `{CMAB_LICENSE}`",
        f"- Registration calibration: dx={dx:.1f} m, dy={dy:.1f} m",
        f"- Holdout validation: control {search.get('validation', {}).get('control', {})}; holdout {search.get('validation', {}).get('holdout', {})}",
        f"- OSM buildings: {len(osm_features)}; CMAB AOI features: {len(cmab_features)}",
        f"- Auto accepted (IoU ≥ {auto_iou}, centre ≤ {auto_centre_m} m): {len(assigned)}",
        f"- Manual review (IoU ≥ {review_iou}): {len(review)}",
        f"- Unmatched: {report['counts']['unmatched_osm']}",
        f"- Identity-reviewed CMAB-only supplemental footprints added (not measured): {len(supplement_features)}",
        f"- One-to-one conflicts: {report['counts']['conflicts']} (auto {len(auto_conflicts)}, review {len(review_conflicts)})",
        f"- Accepted CMAB heights: min {report['assigned_height_summary_m']['min']} m, median {report['assigned_height_summary_m']['median']} m, max {report['assigned_height_summary_m']['max']} m",
        f"- Near-threshold auto matches recommended for spot check: {len(near_threshold_matches)}",
        f"- Height sources after enrichment: `{json.dumps(dict(height_sources), ensure_ascii=False)}`",
        "",
        "> CMAB 高度为机器学习估算（B级），不是竣工实测；复核候选未写回真实高度。",
        "",
    ]
    write_text_lf(REPORTS_DIR / "building_height_enrichment.md", "\n".join(md))
    return report


def main() -> None:
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=["download", "enrich", "all"])
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--keep-archive", action=argparse.BooleanOptionalAction, default=True)
    args = ap.parse_args()
    if args.command in ("download", "all"):
        print(json.dumps(download_and_extract_cmab(args.force, args.keep_archive), ensure_ascii=False, indent=2))
    if args.command in ("enrich", "all"):
        print(
            json.dumps(
                {
                    k: v
                    for k, v in enrich_heights().items()
                    if k not in {"auto_matches", "review_candidates", "conflicts", "identity_reviewed_supplemental_footprints"}
                },
                ensure_ascii=False,
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
