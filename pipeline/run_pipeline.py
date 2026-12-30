"""Command line entry point for the Wensan3D P1 pipeline."""

from __future__ import annotations

import argparse
import json
import shutil
from datetime import date
from pathlib import Path

from .common import DATA_DIR, PROCESSED_DIR, area_config, read_geojson, utc_now, write_geojson, write_text_lf
from .building_height_enrichment import download_and_extract_cmab, enrich_heights, ensure_cmab_subset
from .compare_buildings import compare
from .download_osm import download_all
from .download_overture import download as download_overture
from .osm2threejs_adapter import run_osm2threejs_experiment
from .process_data import build_route_candidate, process_all, validate_route_geometry
from .validate import validate
from .versioning import aoi_identity, current_aoi_status, route_identity


def _archive_invalid_official_aoi(reason: str, status: dict) -> dict | None:
    official = PROCESSED_DIR / "aoi.geojson"
    if not official.exists():
        return None
    old_id = status.get("official_aoi_version_id") or "aoi-unversioned"
    history_dir = DATA_DIR / "history" / "aoi" / old_id
    history_dir.mkdir(parents=True, exist_ok=True)
    target = history_dir / "aoi.geojson"
    if target.exists():
        target.unlink()
    shutil.move(str(official), str(target))
    entry = {
        "aoi_version_id": old_id,
        "aoi_sha256": status.get("official_aoi_sha256"),
        "archived_at": utc_now(),
        "reason": reason,
        "history_file": str(target.relative_to(PROCESSED_DIR.parent.parent)).replace("\\", "/"),
    }
    index_path = DATA_DIR / "history" / "aoi" / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"archived": []}
    index["archived"].append(entry)
    write_text_lf(index_path, json.dumps(index, ensure_ascii=False, indent=2) + "\n")
    return entry


def build_aoi() -> dict:
    route_path = PROCESSED_DIR / "route_centerline.geojson"
    if not route_path.exists():
        build_route_candidate()
    route_feature = read_geojson(route_path)["features"][0]
    props = route_feature["properties"]
    validation = validate_route_geometry(route_feature)
    if props.get("route_status") != "approved" or not validation["valid"]:
        status = current_aoi_status()
        reason = "route_not_approved" if props.get("route_status") != "approved" else "route_geometry_invalid"
        invalidated = _archive_invalid_official_aoi(reason, status)
        return {
            "status": "blocked",
            "reason": reason,
            "route_status": props.get("route_status"),
            "route_geometry_validation": validation,
            "draft": "data/processed/aoi_draft.geojson",
            "invalidated_official_aoi": invalidated,
        }
    draft_path = PROCESSED_DIR / "aoi_draft.geojson"
    if not draft_path.exists():
        raise RuntimeError("aoi_draft.geojson is missing; run process before build-aoi")
    draft_doc = read_geojson(draft_path)
    draft_feature = draft_doc["features"][0]
    route_ids = route_identity(route_feature)
    aoi_ids = aoi_identity(draft_feature)
    version_fields = {**route_ids, **aoi_ids, "versioned_at": utc_now()}
    draft_feature["properties"].update(version_fields)
    write_geojson(draft_path, [draft_feature])
    write_geojson(PROCESSED_DIR / "aoi.geojson", [draft_feature])
    return {
        "status": "ok",
        "file": "data/processed/aoi.geojson",
        **route_ids,
        **aoi_ids,
        "route_geometry_valid": True,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Wensan3D P1 geodata pipeline")
    ap.add_argument(
        "command",
        choices=[
            "download",
            "download-osm",
            "download-overture",
            "download-cmab",
            "process",
            "enrich-heights",
            "validate-route",
            "build-aoi",
            "compare",
            "osm2threejs-experiment",
            "validate",
            "approve-route",
            "all",
        ],
    )
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    result: object
    if args.command == "download-osm":
        result = download_all(args.force)
    elif args.command == "download-overture":
        result = download_overture(args.force)
    elif args.command == "download-cmab":
        result = download_and_extract_cmab(args.force, keep_archive=True)
    elif args.command == "download":
        result = {"osm": download_all(args.force), "overture": download_overture(args.force)}
    elif args.command == "process":
        result = process_all()
    elif args.command == "enrich-heights":
        full = enrich_heights()
        result = {
            key: value
            for key, value in full.items()
            if key not in {"auto_matches", "review_candidates", "conflicts", "identity_reviewed_supplemental_footprints"}
        }
    elif args.command == "validate-route":
        route = build_route_candidate()
        result = route["review"]
    elif args.command == "build-aoi":
        result = build_aoi()
    elif args.command == "approve-route":
        build_route_candidate()
        route_path = PROCESSED_DIR / "route_centerline.geojson"
        doc = read_geojson(route_path)
        feature = doc["features"][0]
        props = feature["properties"]
        validation = validate_route_geometry(feature)
        if not validation["valid"]:
            raise RuntimeError(f"Route approval rejected by geometry validation: {validation['errors']}")
        cfg_area = area_config()["area"]
        props.update(
            {
                "route_status": "approved",
                "route_geometry_validation": validation,
                "approved_by": "local project owner via Codex route-revision request",
                "approved_at": date.today().isoformat(),
                "approval_note": (
                    f"Owner instructed shortening the route to {cfg_area['start']['name']} → {cfg_area['end']['name']} "
                    f"along {cfg_area['street']}; keep all roadside OSM buildings within the approved corridor."
                ),
                "previous_route_status": props.get("route_status"),
            }
        )
        manual_path = PROCESSED_DIR.parent / "input" / "route_centerline.geojson"
        manual_path.parent.mkdir(parents=True, exist_ok=True)
        write_text_lf(manual_path, json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")
        shutil.copy2(manual_path, route_path)
        result = {
            "status": "approved",
            "manual_file": str(manual_path),
            "route_length_m": props.get("route_length_m"),
            "route_geometry_validation": validation,
        }
    elif args.command == "compare":
        full = compare()
        result = {key: value for key, value in full.items() if key != "candidates"}
    elif args.command == "osm2threejs-experiment":
        result = run_osm2threejs_experiment()
    elif args.command == "validate":
        result = validate()
    else:
        downloaded = {"osm": download_all(args.force)}
        overture_error = None
        try:
            downloaded["overture"] = download_overture(args.force)
        except Exception as exc:  # noqa: BLE001
            overture_error = str(exc)
            downloaded["overture"] = {"status": "failed", "error": overture_error}
        processed = process_all()
        aoi_result = build_aoi()
        cmab_result: dict[str, object]
        if aoi_result.get("status") != "ok":
            cmab_result = {"status": "blocked", "reason": "official AOI is not valid for the current approved route"}
        else:
            try:
                cache_result = ensure_cmab_subset(force_download=args.force, keep_archive=False)
                enriched = enrich_heights()
                cmab_result = {
                    "status": "ok",
                    "cmab_cache": {k: cache_result.get(k) for k in ("status", "ok", "reasons", "aoi_sha256", "aoi_route_id")},
                    "counts": enriched["counts"],
                    "coverage": enriched["coverage"],
                    "registration": {
                        "chosen": enriched["registration"]["chosen"],
                        "grid_step_m": enriched["registration"].get("grid_step_m"),
                        "validation": enriched["registration"].get("validation"),
                    },
                }
            except Exception as exc:  # noqa: BLE001
                cmab_result = {"status": "warning", "error": str(exc)}
        compared = compare()
        report = validate()
        result = {
            "downloads": downloaded,
            "processing": processed,
            "aoi": aoi_result,
            "building_height_enrichment": cmab_result,
            "comparison": {"status": compared.get("status"), "possible_duplicate_count": compared.get("possible_duplicate_count")},
            "quality_report": report,
        }
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    main()
