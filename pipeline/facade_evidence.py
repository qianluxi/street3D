"""Wensan3D Facade Reconstruction V1 pipeline orchestration and CLI.

This module never downloads photos from Baidu or Mapillary automatically. It inventories
facades, records public-source availability, imports explicitly authorized local photos,
performs four-corner rectification, binds evidence to a real building facade, audits licenses,
exports web-ready textures and always reports un-evidenced facades as grade D fallback.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests
from PIL import Image

from .facade_image_import import (
    ALLOWED_LICENSES,
    EVIDENCE,
    import_image,
    load_manifest,
    now_iso,
    save_manifest,
    validate_image,
)
from .facade_inventory import build_inventory, build_pilot_plan, write_inventory
from .facade_rectification import rectify_image

ROOT = Path(__file__).resolve().parents[1]
WEB_PUBLIC_DATA = ROOT / "web" / "public" / "data"

GRADE_USAGE = {
    "A": "photogrammetry_or_reviewed_real_geometry_and_texture",
    "B": "rectified_front_photo_texture_gis_geometry",
    "C": "authorized_public_limited_projection",
    "D": "procedural_fallback_no_photo_evidence",
}
VERIFICATION_ALLOWED = {"reviewed", "verified", "limited_projection"}


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def load_bindings(evidence_dir: Path | None = None) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    return _load_json(
        evidence_dir / "facade_bindings.json",
        {"schema_version": 1, "updated_at": None, "bindings": []},
    )


def save_bindings(document: dict[str, Any], evidence_dir: Path | None = None) -> None:
    evidence_dir = evidence_dir or EVIDENCE
    document["updated_at"] = now_iso()
    _write_json(evidence_dir / "facade_bindings.json", document)


def bind_facade(
    *,
    image_id: str,
    rectification_id: str,
    building_id: str,
    facade_key: str,
    grade: str = "B",
    evidence_method: str = "manual_rectified",
    verification_status: str = "reviewed",
    confidence: str = "high",
    camera_error_m: float | None = None,
    note: str | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    inventory = _load_json(evidence_dir / "facade_inventory.json", None)
    if inventory is None:
        inventory, _ = write_inventory(evidence_dir)
    manifest = load_manifest(evidence_dir)
    image = next((item for item in manifest["images"] if item["image_id"] == image_id), None)
    if image is None:
        raise KeyError(f"image_id not found: {image_id}")
    rect = next((item for item in image.get("rectifications", []) if item["rectification_id"] == rectification_id), None)
    if rect is None:
        raise KeyError(f"rectification_id not found on image {image_id}: {rectification_id}")
    facade = next(
        (
            item
            for item in inventory["facades"]
            if item["building_id"] == building_id and item["facade_key"] == facade_key
        ),
        None,
    )
    if facade is None:
        raise KeyError(f"facade not found in inventory: {building_id}:{facade_key}")
    if grade not in {"A", "B", "C"}:
        raise ValueError("grade must be A, B or C for evidence binding; grade D is fallback")
    if verification_status not in VERIFICATION_ALLOWED:
        raise ValueError(f"verification_status must be one of {sorted(VERIFICATION_ALLOWED)}")
    validation = image.get("validation") or {}
    if validation.get("status") == "unusable":
        raise ValueError("source image validation is unusable")
    if not image.get("license_ok"):
        raise ValueError(f"source image license is not usable: {image.get('issues')}")
    corrected_path = evidence_dir / rect["corrected_path"]
    if not corrected_path.exists():
        raise FileNotFoundError(corrected_path)
    binding_seed = f"{building_id}:{facade_key}:{image_id}:{rectification_id}".encode("utf-8")
    binding_id = "binding_" + hashlib.sha256(binding_seed).hexdigest()[:12]
    binding = {
        "binding_id": binding_id,
        "building_id": building_id,
        "facade_id": facade["facade_id"],
        "facade_key": facade_key,
        "part_index": facade["part_index"],
        "grade": grade,
        "grade_usage": GRADE_USAGE[grade],
        "evidence_method": evidence_method,
        "verification_status": verification_status,
        "confidence": confidence,
        "camera_error_m": camera_error_m,
        "source_image_id": image_id,
        "source_image_sha256": image["sha256"],
        "rectification_id": rectification_id,
        "corrected_path": rect["corrected_path"],
        "corrected_sha256": rect["corrected_sha256"],
        "output_size": rect["output_size"],
        "metric_aspect": rect["metric_aspect"],
        "occlusion_ratio": rect.get("occlusion_ratio", 0.0),
        "mask_path": rect.get("mask_path"),
        "license": image.get("license"),
        "license_ok": bool(image.get("license_ok")),
        "author": image.get("author"),
        "source_url": image.get("source_url"),
        "attribution": image.get("attribution"),
        "authorization_reference": image.get("authorization_reference"),
        "source_provider": image.get("source_provider"),
        "captured_at": image.get("captured_at"),
        "camera": image.get("camera") or {},
        "validation": validation,
        "note": note,
        "bound_at": now_iso(),
    }
    document = load_bindings(evidence_dir)
    previous = [
        item
        for item in document["bindings"]
        if not (item["building_id"] == building_id and item["facade_key"] == facade_key)
    ]
    document["bindings"] = previous + [binding]
    save_bindings(document, evidence_dir)
    return binding


def survey_public_sources(
    evidence_dir: Path | None = None,
    timeout_s: int = 20,
) -> dict[str, Any]:
    """Record open street-level imagery availability without downloading image bytes."""
    evidence_dir = evidence_dir or EVIDENCE
    bbox = [120.1011192, 30.2762417, 120.1100934, 30.2805553]
    report: dict[str, Any] = {
        "schema_version": 1,
        "checked_at": now_iso(),
        "aoi_bbox_wgs84": bbox,
        "sources": {},
        "local_imported_images": len(load_manifest(evidence_dir)["images"]),
    }
    mapillary_token = os.environ.get("MAPILLARY_ACCESS_TOKEN")
    if not mapillary_token:
        report["sources"]["mapillary"] = {
            "status": "skipped_missing_token",
            "required_env": "MAPILLARY_ACCESS_TOKEN",
            "note": "No public API request was attempted; no token is stored in this repository.",
        }
    else:
        try:
            response = requests.get(
                "https://graph.mapillary.com/images",
                params={
                    "access_token": mapillary_token,
                    "bbox": ",".join(str(value) for value in bbox),
                    "fields": "id,computed_geometry,compass_angle,captured_at,width,height,sequence,is_pano",
                    "limit": 2000,
                },
                timeout=timeout_s,
                headers={"User-Agent": "Wensan3D-FacadeEvidence/1.0"},
            )
            response.raise_for_status()
            data = response.json().get("data", [])
            report["sources"]["mapillary"] = {
                "status": "ok",
                "image_count_in_bbox": len(data),
                "sequence_count": len({item.get("sequence") for item in data if item.get("sequence")}),
                "pano_count": sum(1 for item in data if item.get("is_pano")),
                "captured_range": [
                    min((item.get("captured_at") for item in data if item.get("captured_at")), default=None),
                    max((item.get("captured_at") for item in data if item.get("captured_at")), default=None),
                ],
                "license": "CC-BY-SA-4.0",
                "note": "Metadata coverage only; image bytes were not downloaded.",
            }
        except Exception as error:  # network/credential failures are recorded, never silently ignored
            report["sources"]["mapillary"] = {"status": "error", "error": str(error)[:300]}
    kartaview_token = os.environ.get("KARTAVIEW_ACCESS_TOKEN")
    if not kartaview_token:
        report["sources"]["kartaview"] = {
            "status": "skipped_missing_token",
            "required_env": "KARTAVIEW_ACCESS_TOKEN",
            "note": "KartaView CC-BY-SA coverage requires an authorized API token.",
        }
    else:
        endpoint = os.environ.get("KARTAVIEW_SEQUENCE_URL", "https://api.openstreetcam.org/2.0/sequence/")
        try:
            response = requests.get(
                endpoint,
                params={"access_token": kartaview_token, "bbox": ",".join(str(value) for value in bbox), "limit": 500},
                timeout=timeout_s,
                headers={"User-Agent": "Wensan3D-FacadeEvidence/1.0"},
            )
            response.raise_for_status()
            data = response.json().get("result", {}).get("data", [])
            report["sources"]["kartaview"] = {
                "status": "ok",
                "sequence_count_in_bbox": len(data),
                "license": "CC-BY-SA-4.0",
                "note": "Metadata coverage only; image bytes were not downloaded.",
            }
        except Exception as error:
            report["sources"]["kartaview"] = {"status": "error", "error": str(error)[:300]}
    verified = sum(
        int(source.get("image_count_in_bbox", 0) or source.get("sequence_count_in_bbox", 0) or 0)
        for source in report["sources"].values()
        if source.get("status") == "ok"
    )
    report["verified_open_imagery_count"] = verified
    report["conclusion"] = (
        "open_imagery_available_for_review"
        if verified > 0
        else "no_open_imagery_coverage_verified_for_aoi"
    )
    report["recommended_action"] = (
        "Review returned sequences and confirm license/geometry before import."
        if verified > 0
        else "Collect authorized ground-level photos of the 302.5 m sample at 3-5 m spacing; do not scrape Baidu panoramas."
    )
    _write_json(evidence_dir / "public_source_survey.json", report)
    return report


def build_coverage_report(
    evidence_dir: Path | None = None,
    web_public_data: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    web_public_data = web_public_data or WEB_PUBLIC_DATA
    inventory = _load_json(evidence_dir / "facade_inventory.json", None)
    if inventory is None:
        inventory = build_inventory(evidence_dir=evidence_dir)
    manifest = load_manifest(evidence_dir)
    bindings_doc = load_bindings(evidence_dir)
    bindings_by_facade = {
        (item["building_id"], item["facade_key"]): item for item in bindings_doc["bindings"]
    }
    grade_counts = {"A": 0, "B": 0, "C": 0, "D": 0}
    evidence_items: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for facade in inventory["facades"]:
        binding = bindings_by_facade.get((facade["building_id"], facade["facade_key"]))
        if binding and binding.get("license_ok") and binding.get("grade") in {"A", "B", "C"}:
            image = next((item for item in manifest["images"] if item["image_id"] == binding["source_image_id"]), None)
            corrected_path = evidence_dir / binding["corrected_path"]
            if image and corrected_path.exists():
                facade["evidence_grade"] = binding["grade"]
                facade["evidence_status"] = binding["verification_status"]
                facade["evidence_method"] = binding["evidence_method"]
                facade["source_image_ids"] = [binding["source_image_id"]]
                facade["binding_id"] = binding["binding_id"]
                facade["confidence"] = binding["confidence"]
                facade["license"] = binding["license"]
                facade["attribution"] = binding.get("attribution")
                facade["occlusion_ratio"] = binding.get("occlusion_ratio", 0.0)
                grade_counts[binding["grade"]] += 1
                evidence_items.append({**binding, "facade": facade})
                continue
            excluded.append({"facade_id": facade["facade_id"], "reason": "bound_texture_missing"})
        elif binding:
            excluded.append({"facade_id": facade["facade_id"], "reason": "binding_failed_license_grade_or_review_gate"})
        facade["evidence_grade"] = "D"
        facade["evidence_status"] = "missing_photo"
        facade["source_image_ids"] = []
        grade_counts["D"] += 1
    facade_count = len(inventory["facades"])
    evidence_count = facade_count - grade_counts["D"]
    survey = _load_json(
        evidence_dir / "public_source_survey.json",
        {"status": "not_run", "conclusion": "public_source_survey_not_run"},
    )
    report = {
        "schema_version": 1,
        "generated_at": now_iso(),
        "aoi_version_id": inventory.get("aoi_version_id"),
        "buildings_total": len(inventory["buildings"]),
        "facades_total": facade_count,
        "evidence_facades": evidence_count,
        "fallback_facades": grade_counts["D"],
        "coverage_ratio": round(evidence_count / max(1, facade_count), 5),
        "facade_grade_counts": grade_counts,
        "grade_usage": GRADE_USAGE,
        "imported_images": len(manifest["images"]),
        "validated_usable_images": sum(
            1 for item in manifest["images"] if (item.get("validation") or {}).get("status") in {"usable", "needs_review"}
        ),
        "bindings_total": len(bindings_doc["bindings"]),
        "excluded_bindings": excluded,
        "public_source_survey": survey,
        "recommended_next_step": (
            "Import authorized photos for pilot facades; current imagery coverage is zero."
            if evidence_count == 0
            else "Review evidence-vs-photo QA pairs for each textured facade."
        ),
    }
    _write_json(evidence_dir / "facade_inventory.json", inventory)
    _write_json(evidence_dir / "coverage_report.json", report)
    web_manifest = {
        "schema_version": 1,
        "generated_at": report["generated_at"],
        "aoi_version_id": inventory.get("aoi_version_id"),
        "policy": {
            "allowed_licenses": sorted(ALLOWED_LICENSES),
            "grades": GRADE_USAGE,
            "rule": "Only reviewed A/B/C evidence with passing license may replace procedural facade rendering; all other facades remain procedural fallback.",
        },
        "summary": {
            "buildings_total": report["buildings_total"],
            "facades_total": facade_count,
            "evidence_facades": evidence_count,
            "fallback_facades": grade_counts["D"],
            "coverage_ratio": report["coverage_ratio"],
            "facade_grade_counts": grade_counts,
            "imported_images": report["imported_images"],
            "public_source_survey_conclusion": survey.get("conclusion"),
        },
        "evidence": [],
    }
    textures_dir = web_public_data / "facade_evidence" / "textures"
    textures_dir.mkdir(parents=True, exist_ok=True)
    for binding in evidence_items:
        facade = binding["facade"]
        corrected_path = evidence_dir / binding["corrected_path"]
        safe_building = facade["building_id"].replace("/", "_").replace("\\", "_")
        web_filename = f"{safe_building}__{facade['facade_key']}.webp"
        web_destination = textures_dir / web_filename
        with Image.open(corrected_path) as corrected:
            corrected.convert("RGB").save(web_destination, format="WEBP", quality=90, method=4)
        texture_sha = hashlib.sha256(web_destination.read_bytes()).hexdigest()
        web_manifest["evidence"].append(
            {
                "binding_id": binding["binding_id"],
                "building_id": facade["building_id"],
                "facade_id": facade["facade_id"],
                "facade_key": facade["facade_key"],
                "part_index": facade["part_index"],
                "grade": binding["grade"],
                "evidence_method": binding["evidence_method"],
                "verification_status": binding["verification_status"],
                "confidence": binding["confidence"],
                "license": binding["license"],
                "license_ok": True,
                "author": binding.get("author"),
                "source_url": binding.get("source_url"),
                "attribution": binding.get("attribution"),
                "authorization_reference": binding.get("authorization_reference"),
                "source_provider": binding.get("source_provider"),
                "source_type": binding.get("source_type", "single_rectified_image"),
                "fusion_id": binding.get("fusion_id"),
                "source_images": binding.get("source_images", [binding["source_image_id"]]),
                "captured_at": binding.get("captured_at"),
                "source_image_id": binding["source_image_id"],
                "rectification_id": binding["rectification_id"],
                "texture": f"/data/facade_evidence/textures/{web_filename}",
                "texture_sha256": texture_sha,
                "output_size": binding["output_size"],
                "metric_aspect": binding["metric_aspect"],
                "occlusion_ratio": binding.get("occlusion_ratio", 0.0),
                "orientation_deg": facade["orientation_deg"],
                "outward_east": facade["outward_east"],
                "outward_north": facade["outward_north"],
                "tangent_east": facade["tangent_east"],
                "tangent_north": facade["tangent_north"],
            }
        )
    _write_json(web_public_data / "facade_evidence.json", web_manifest)
    evidence_report = {
        "schema_version": 1,
        "generated_at": report["generated_at"],
        "summary": {**report, "public_source_survey": None},
        "evidence_items": [
            {
                key: value
                for key, value in binding.items()
                if key != "facade"
            }
            for binding in evidence_items
        ],
        "excluded_bindings": excluded,
    }
    _write_json(evidence_dir / "evidence_report.json", evidence_report)
    return report


def initialize_workspace(evidence_dir: Path | None = None) -> None:
    evidence_dir = evidence_dir or EVIDENCE
    for relative in [
        "images/raw",
        "images/corrected",
        "images/masks",
        "reconstruction/pointcloud",
        "reconstruction/meshes",
        "reconstruction/textures",
    ]:
        (evidence_dir / relative).mkdir(parents=True, exist_ok=True)
    if not (evidence_dir / "image_manifest.json").exists():
        save_manifest({"schema_version": 1, "updated_at": None, "images": []}, evidence_dir)
    if not (evidence_dir / "facade_bindings.json").exists():
        save_bindings({"schema_version": 1, "updated_at": None, "bindings": []}, evidence_dir)


def parse_corners(text: str) -> list[tuple[float, float]]:
    corners: list[tuple[float, float]] = []
    for pair in text.split(";"):
        x_str, y_str = pair.strip().split(",")
        corners.append((float(x_str), float(y_str)))
    if len(corners) != 4:
        raise argparse.ArgumentTypeError("corners must be 'x0,y0;x1,y1;x2,y2;x3,y3' in TL,TR,BR,BL order")
    return corners


def parse_polygons(values: list[str] | None) -> list[list[list[float]]]:
    polygons: list[list[list[float]]] = []
    for value in values or []:
        polygon: list[list[float]] = []
        for pair in value.split(";"):
            x_str, y_str = pair.strip().split(",")
            polygon.append([float(x_str), float(y_str)])
        if len(polygon) >= 3:
            polygons.append(polygon)
    return polygons


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Wensan3D Facade Reconstruction V1 evidence pipeline")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init")
    inventory_parser = sub.add_parser("inventory")
    inventory_parser.add_argument("--survey-public", action="store_true")
    sub.add_parser("survey-public")
    sub.add_parser("coverage")
    import_parser = sub.add_parser("import-image")
    import_parser.add_argument("path")
    import_parser.add_argument("--license", required=True)
    import_parser.add_argument("--author")
    import_parser.add_argument("--source-url")
    import_parser.add_argument("--attribution")
    import_parser.add_argument("--authorization-reference")
    import_parser.add_argument("--source-provider", default="local_capture")
    import_parser.add_argument("--captured-at")
    import_parser.add_argument("--heading", type=float)
    import_parser.add_argument("--pitch", type=float)
    import_parser.add_argument("--fov", type=float)
    import_parser.add_argument("--note")
    validate_parser = sub.add_parser("validate-image")
    validate_parser.add_argument("--image-id", required=True)
    rectify_parser = sub.add_parser("rectify")
    rectify_parser.add_argument("--image-id", required=True)
    rectify_parser.add_argument("--corners", required=True, type=parse_corners)
    rectify_parser.add_argument("--building-id")
    rectify_parser.add_argument("--facade-key")
    rectify_parser.add_argument("--output-width", type=int)
    rectify_parser.add_argument("--mask-polygon", action="append")
    rectify_parser.add_argument("--note")
    bind_parser = sub.add_parser("bind-facade")
    bind_parser.add_argument("--image-id", required=True)
    bind_parser.add_argument("--rectification-id", required=True)
    bind_parser.add_argument("--building-id", required=True)
    bind_parser.add_argument("--facade-key", required=True)
    bind_parser.add_argument("--grade", default="B", choices=["A", "B", "C"])
    bind_parser.add_argument("--method", default="manual_rectified")
    bind_parser.add_argument("--verification-status", default="reviewed", choices=sorted(VERIFICATION_ALLOWED))
    bind_parser.add_argument("--confidence", default="high", choices=["high", "medium", "low"])
    bind_parser.add_argument("--camera-error-m", type=float)
    bind_parser.add_argument("--note")
    fuse_parser = sub.add_parser("fuse-views")
    fuse_parser.add_argument("--building-id", required=True)
    fuse_parser.add_argument("--facade-key", required=True)
    fuse_parser.add_argument(
        "--view",
        action="append",
        required=True,
        help="image_id:rectification_id[:user_weight], repeat for at least two rectified views",
    )
    fuse_parser.add_argument("--output-width", type=int)
    fuse_parser.add_argument("--reference-image-id")
    bind_fusion_parser = sub.add_parser("bind-fusion")
    bind_fusion_parser.add_argument("--fusion-id", required=True)
    bind_fusion_parser.add_argument("--building-id", required=True)
    bind_fusion_parser.add_argument("--facade-key", required=True)
    bind_fusion_parser.add_argument("--grade", default="B", choices=["A", "B", "C"])
    bind_fusion_parser.add_argument("--verification-status", default="reviewed", choices=sorted(VERIFICATION_ALLOWED))
    bind_fusion_parser.add_argument("--confidence", default="high", choices=["high", "medium", "low"])
    bind_fusion_parser.add_argument("--camera-error-m", type=float)
    bind_fusion_parser.add_argument("--note")
    sub.add_parser("export")
    sub.add_parser("status")
    args = parser.parse_args(argv)
    initialize_workspace()

    if args.command == "init":
        print("Facade evidence workspace initialized.")
    elif args.command == "inventory":
        inventory, plan = write_inventory()
        if args.survey_public:
            survey_public_sources()
        report = build_coverage_report()
        print(json.dumps({
            "buildings": len(inventory["buildings"]),
            "facades": len(inventory["facades"]),
            "pilot_candidates": len(plan["candidates"]),
            "evidence_facades": report["evidence_facades"],
            "fallback_facades": report["fallback_facades"],
        }, ensure_ascii=False, indent=2))
    elif args.command == "survey-public":
        report = survey_public_sources()
        build_coverage_report()
        print(json.dumps(report, ensure_ascii=False, indent=2))
    elif args.command == "coverage":
        print(json.dumps(build_coverage_report(), ensure_ascii=False, indent=2))
    elif args.command == "import-image":
        record = import_image(
            Path(args.path),
            license_name=args.license,
            author=args.author,
            source_url=args.source_url,
            attribution=args.attribution,
            authorization_reference=args.authorization_reference,
            source_provider=args.source_provider,
            captured_at=args.captured_at,
            camera_heading_deg=args.heading,
            camera_pitch_deg=args.pitch,
            horizontal_fov_deg=args.fov,
            note=args.note,
        )
        print(json.dumps(record, ensure_ascii=False, indent=2))
    elif args.command == "validate-image":
        quality = validate_image(args.image_id)
        build_coverage_report()
        print(json.dumps(quality, ensure_ascii=False, indent=2))
    elif args.command == "rectify":
        aspect = None
        output_width = args.output_width
        if args.building_id and args.facade_key:
            inventory = _load_json(EVIDENCE / "facade_inventory.json", None)
            if inventory is None:
                inventory, _ = write_inventory()
            facade = next(
                (
                    item
                    for item in inventory["facades"]
                    if item["building_id"] == args.building_id and item["facade_key"] == args.facade_key
                ),
                None,
            )
            if facade:
                aspect = facade["length_m"] / max(0.1, facade["height_m"])
                if output_width is None:
                    output_width = int(max(1024, min(2048, round(facade["length_m"] * 120))))
        result = rectify_image(
            args.image_id,
            args.corners,
            output_width=output_width,
            metric_aspect=aspect,
            mask_polygons=parse_polygons(args.mask_polygon),
            note=args.note,
        )
        build_coverage_report()
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif args.command == "bind-facade":
        binding = bind_facade(
            image_id=args.image_id,
            rectification_id=args.rectification_id,
            building_id=args.building_id,
            facade_key=args.facade_key,
            grade=args.grade,
            evidence_method=args.method,
            verification_status=args.verification_status,
            confidence=args.confidence,
            camera_error_m=args.camera_error_m,
            note=args.note,
        )
        build_coverage_report()
        print(json.dumps(binding, ensure_ascii=False, indent=2))
    elif args.command == "fuse-views":
        from .facade_multiview import fuse_facade_views
        parsed_views: list[dict[str, Any]] = []
        for text in args.view:
            parts = text.split(":")
            if len(parts) not in {2, 3}:
                raise ValueError(f"invalid --view value: {text}")
            parsed_views.append(
                {
                    "image_id": parts[0],
                    "rectification_id": parts[1],
                    "weight": float(parts[2]) if len(parts) == 3 and parts[2] else 1.0,
                }
            )
        fusion = fuse_facade_views(
            args.building_id,
            args.facade_key,
            parsed_views,
            output_width=args.output_width,
            reference_image_id=args.reference_image_id,
        )
        print(json.dumps(fusion, ensure_ascii=False, indent=2))
    elif args.command == "bind-fusion":
        from .facade_multiview import bind_fusion
        binding = bind_fusion(
            fusion_id=args.fusion_id,
            building_id=args.building_id,
            facade_key=args.facade_key,
            grade=args.grade,
            verification_status=args.verification_status,
            confidence=args.confidence,
            camera_error_m=args.camera_error_m,
            note=args.note,
        )
        build_coverage_report()
        print(json.dumps(binding, ensure_ascii=False, indent=2))
    elif args.command == "export":
        report = build_coverage_report()
        print(json.dumps(report, ensure_ascii=False, indent=2))
    elif args.command == "status":
        report = _load_json(EVIDENCE / "coverage_report.json", None)
        if report is None:
            report = build_coverage_report()
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
