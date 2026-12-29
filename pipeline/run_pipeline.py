"""Command line entry point for the Wensan3D P1 pipeline."""

from __future__ import annotations

import argparse
import json
import shutil
from datetime import date
from pathlib import Path

from .common import PROCESSED_DIR, read_geojson
from .compare_buildings import compare
from .download_osm import download_all
from .download_overture import download as download_overture
from .process_data import build_route_candidate, process_all
from .validate import validate


def build_aoi() -> dict:
    route_path = PROCESSED_DIR / "route_centerline.geojson"
    if not route_path.exists():
        build_route_candidate()
    props = read_geojson(route_path)["features"][0]["properties"]
    if props.get("route_status") != "approved":
        return {
            "status": "blocked",
            "reason": "route_status is not approved; aoi.geojson was not generated",
            "route_status": props.get("route_status"),
            "draft": "data/processed/aoi_draft.geojson",
        }
    shutil.copy2(PROCESSED_DIR / "aoi_draft.geojson", PROCESSED_DIR / "aoi.geojson")
    return {"status": "ok", "file": "data/processed/aoi.geojson"}


def main() -> None:
    ap = argparse.ArgumentParser(description="Wensan3D P1 geodata pipeline")
    ap.add_argument(
        "command",
        choices=[
            "download",
            "download-osm",
            "download-overture",
            "process",
            "validate-route",
            "build-aoi",
            "compare",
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
    elif args.command == "download":
        result = {"osm": download_all(args.force), "overture": download_overture(args.force)}
    elif args.command == "process":
        result = process_all()
    elif args.command == "validate-route":
        route = build_route_candidate()
        result = route["review"]
    elif args.command == "build-aoi":
        result = build_aoi()
    elif args.command == "approve-route":
        route_path = PROCESSED_DIR / "route_centerline.geojson"
        if not route_path.exists():
            build_route_candidate()
        doc = read_geojson(route_path)
        props = doc["features"][0]["properties"]
        props.update(
            {
                "route_status": "approved",
                "approved_by": "local project owner via Codex completion request",
                "approved_at": date.today().isoformat(),
                "approval_note": "Owner instructed completion using the current 富丽苑 → OSM 西溪国家湿地公园边界 candidate.",
                "previous_route_status": props.get("route_status"),
            }
        )
        manual_path = PROCESSED_DIR.parent / "input" / "route_centerline.geojson"
        manual_path.parent.mkdir(parents=True, exist_ok=True)
        manual_path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        shutil.copy2(manual_path, route_path)
        result = {"status": "approved", "manual_file": str(manual_path), "route_length_m": props.get("route_length_m")}
    elif args.command == "compare":
        full = compare()
        result = {key: value for key, value in full.items() if key != "candidates"}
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
        compared = compare()
        report = validate()
        result = {
            "downloads": downloaded,
            "processing": processed,
            "comparison": {"status": compared.get("status"), "possible_duplicate_count": compared.get("possible_duplicate_count")},
            "quality_report": report,
            "aoi": build_aoi(),
        }
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    main()
