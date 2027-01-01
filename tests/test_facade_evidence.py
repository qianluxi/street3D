from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from pipeline.facade_evidence import (
    bind_facade,
    build_coverage_report,
    initialize_workspace,
    survey_public_sources,
)
from pipeline.facade_image_import import import_image, load_manifest, validate_image
from pipeline.facade_inventory import write_inventory
from pipeline.facade_multiview import (
    _gradient_magnitude,
    _phase_correlation_displacement,
    bind_fusion,
    fuse_facade_views,
)
from pipeline.facade_rectification import rectify_image


def _synthetic_facade_photo(path: Path, width: int = 1600, height: int = 1000) -> Path:
    rng = np.random.default_rng(20270101)
    block = 10
    small = rng.integers(45, 210, size=(height // block, width // block, 3), dtype=np.uint8)
    noise = np.repeat(np.repeat(small, block, axis=0), block, axis=1)
    image = Image.fromarray(noise, mode="RGB")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width, 90), fill=(205, 220, 228))
    draw.rectangle((70, 130, width - 70, height - 60), outline=(70, 68, 62), width=18)
    for row in range(4):
        for col in range(8):
            x0 = 140 + col * 165
            y0 = 190 + row * 175
            draw.rectangle((x0, y0, x0 + 105, y0 + 120), fill=(45, 67, 78), outline=(220, 220, 210), width=8)
            draw.line((x0 + 52, y0, x0 + 52, y0 + 120), fill=(200, 205, 200), width=5)
    image.save(path, format="PNG")
    return path


def test_inventory_and_pilot_plan_are_current_and_awaiting_photos(tmp_path: Path) -> None:
    initialize_workspace(tmp_path)
    inventory, plan = write_inventory(tmp_path)
    assert len(inventory["buildings"]) == 105
    assert len(inventory["facades"]) == 759
    assert inventory["aoi_version_id"] == "aoi-8df339c35249"
    front = [item for item in inventory["facades"] if item["role"] == "front"]
    assert len(front) == 107
    assert len({item["building_id"] for item in front}) == 105
    assert all(item["road_on_outward_side"] for item in front)
    assert len(plan["candidates"]) == 5
    assert all(item["status"] == "awaiting_authorized_photo" for item in plan["candidates"])
    assert all(item["front_facade_id"].endswith(":front") for item in plan["candidates"])


def test_identity_homography_roundtrip(tmp_path: Path) -> None:
    initialize_workspace(tmp_path)
    source = _synthetic_facade_photo(tmp_path / "identity.png", width=1200, height=750)
    record = import_image(source, license_name="project_owned", author="Test", evidence_dir=tmp_path)
    assert record["license_ok"] is True
    quality = validate_image(record["image_id"], tmp_path)
    assert quality["status"] in {"usable", "needs_review"}
    rect = rectify_image(
        record["image_id"],
        [(0.0, 0.0), (1200.0, 0.0), (1200.0, 750.0), (0.0, 750.0)],
        output_width=1200,
        metric_aspect=1.6,
        evidence_dir=tmp_path,
    )
    assert rect["output_size"] == [1200, 750]
    original = np.asarray(Image.open(source).convert("RGB"), dtype=np.int16)
    corrected = np.asarray(Image.open(tmp_path / rect["corrected_path"]).convert("RGB"), dtype=np.int16)
    assert corrected.shape == original.shape
    assert np.abs(original - corrected).max() <= 2


def test_import_rectify_bind_export_and_license_gate(tmp_path: Path) -> None:
    evidence_dir = tmp_path / "evidence"
    web_dir = tmp_path / "webdata"
    initialize_workspace(evidence_dir)
    inventory, _ = write_inventory(evidence_dir)
    facade = max(
        (item for item in inventory["facades"] if item["role"] == "front" and item["length_m"] >= 4.2),
        key=lambda item: item["priority_score"],
    )
    source = _synthetic_facade_photo(tmp_path / "facade.png")
    record = import_image(
        source,
        license_name="project_owned",
        author="Wensan3D Test",
        captured_at="2027-01-01T09:00:00",
        camera_heading_deg=180.0,
        camera_pitch_deg=-2.0,
        horizontal_fov_deg=72.0,
        evidence_dir=evidence_dir,
    )
    assert record["sha256"]
    assert (evidence_dir / record["stored_path"]).exists()
    quality = validate_image(record["image_id"], evidence_dir)
    assert quality["status"] == "usable"
    aspect = facade["length_m"] / facade["height_m"]
    rect = rectify_image(
        record["image_id"],
        [(260.0, 170.0), (1370.0, 130.0), (1460.0, 880.0), (190.0, 900.0)],
        output_width=1000,
        metric_aspect=aspect,
        mask_polygons=[[[0, 0], [80, 0], [80, 55], [0, 55]]],
        evidence_dir=evidence_dir,
    )
    assert rect["output_size"][0] == 1000
    assert rect["output_size"][1] == max(256, min(4096, round(1000 / aspect)))
    assert (evidence_dir / rect["corrected_path"]).exists()
    assert (evidence_dir / rect["mask_path"]).exists()
    assert 0.0 < rect["occlusion_ratio"] < 0.1
    binding = bind_facade(
        image_id=record["image_id"],
        rectification_id=rect["rectification_id"],
        building_id=facade["building_id"],
        facade_key=facade["facade_key"],
        grade="B",
        verification_status="reviewed",
        confidence="high",
        evidence_dir=evidence_dir,
    )
    assert binding["license_ok"] is True
    assert binding["grade"] == "B"
    report = build_coverage_report(evidence_dir=evidence_dir, web_public_data=web_dir)
    assert report["evidence_facades"] == 1
    assert report["fallback_facades"] == 758
    assert report["facade_grade_counts"]["B"] == 1
    assert report["coverage_ratio"] > 0
    web_manifest = json.loads((web_dir / "facade_evidence.json").read_text(encoding="utf-8"))
    assert web_manifest["summary"]["evidence_facades"] == 1
    assert web_manifest["summary"]["fallback_facades"] == 758
    item = web_manifest["evidence"][0]
    assert item["grade"] == "B"
    assert item["license"] == "project_owned"
    assert item["texture"].startswith("/data/facade_evidence/textures/")
    texture_path = web_dir / "facade_evidence" / "textures" / Path(item["texture"]).name
    assert texture_path.exists()
    assert texture_path.stat().st_size > 1000

    # A non-allowlisted or missing-attribution image is imported for audit but cannot bind/export.
    restricted = import_image(
        _synthetic_facade_photo(tmp_path / "restricted.png", width=800, height=600),
        license_name="all-rights-reserved",
        author="Unknown",
        evidence_dir=evidence_dir,
    )
    assert restricted["license_ok"] is False
    assert "license_not_in_allowlist:all-rights-reserved" in restricted["issues"]
    restricted_rect = rectify_image(
        restricted["image_id"],
        [(20.0, 20.0), (780.0, 20.0), (780.0, 580.0), (20.0, 580.0)],
        output_width=600,
        metric_aspect=1.5,
        evidence_dir=evidence_dir,
    )
    with pytest.raises(ValueError, match="license is not usable"):
        bind_facade(
            image_id=restricted["image_id"],
            rectification_id=restricted_rect["rectification_id"],
            building_id=facade["building_id"],
            facade_key=facade["facade_key"],
            evidence_dir=evidence_dir,
        )
    # Duplicate import returns the existing hashed record rather than copying again.
    duplicate = import_image(source, license_name="project_owned", evidence_dir=evidence_dir)
    assert duplicate["image_id"] == record["image_id"]
    assert len(load_manifest(evidence_dir)["images"]) == 2


def test_public_source_survey_records_missing_tokens_without_network(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    initialize_workspace(tmp_path)
    monkeypatch.delenv("MAPILLARY_ACCESS_TOKEN", raising=False)
    monkeypatch.delenv("KARTAVIEW_ACCESS_TOKEN", raising=False)
    report = survey_public_sources(tmp_path, timeout_s=1)
    assert report["sources"]["mapillary"]["status"] == "skipped_missing_token"
    assert report["sources"]["kartaview"]["status"] == "skipped_missing_token"
    assert report["verified_open_imagery_count"] == 0
    assert report["conclusion"] == "no_open_imagery_coverage_verified_for_aoi"
    assert "do not scrape Baidu" in report["recommended_action"]
    assert (tmp_path / "public_source_survey.json").exists()


def test_phase_correlation_recovers_subpixel_translation() -> None:
    rng = np.random.default_rng(7)
    reference = rng.random((180, 260)).astype(np.float32)
    moving = np.roll(np.roll(reference, 4, axis=0), 7, axis=1)
    dx, dy, peak_ratio = _phase_correlation_displacement(
        _gradient_magnitude(reference),
        _gradient_magnitude(moving),
    )
    assert dx == pytest.approx(-7.0, abs=0.15)
    assert dy == pytest.approx(-4.0, abs=0.15)
    assert peak_ratio > 10.0


def test_multiview_fusion_registration_mask_and_web_export(tmp_path: Path) -> None:
    evidence_dir = tmp_path / "evidence"
    web_dir = tmp_path / "webdata"
    initialize_workspace(evidence_dir)
    inventory, _ = write_inventory(evidence_dir)
    facade = max(
        (item for item in inventory["facades"] if item["role"] == "front" and item["length_m"] >= 4.2),
        key=lambda item: item["priority_score"],
    )
    first_photo = _synthetic_facade_photo(tmp_path / "view1.png")
    # Second view: brighter and translated by (10, 6) pixels, simulating a nearby multi-angle shot.
    base = np.asarray(Image.open(first_photo).convert("RGB"), dtype=np.int16)
    shifted = np.zeros_like(base)
    shifted[6:, 10:] = np.clip(base[:-6, :-10] * 1.16, 0, 255)
    second_photo = tmp_path / "view2.png"
    Image.fromarray(shifted.astype(np.uint8), mode="RGB").save(second_photo, format="PNG")
    corners = [(260.0, 170.0), (1370.0, 130.0), (1460.0, 880.0), (190.0, 900.0)]
    aspect = facade["length_m"] / facade["height_m"]
    views = []
    rects = []
    for index, (photo, heading) in enumerate([(first_photo, 180.0), (second_photo, 196.0)]):
        record = import_image(
            photo,
            license_name="project_owned",
            author="Multi View Test",
            camera_heading_deg=heading,
            evidence_dir=evidence_dir,
        )
        validate_image(record["image_id"], evidence_dir)
        rect = rectify_image(
            record["image_id"],
            corners,
            output_width=700,
            metric_aspect=aspect,
            evidence_dir=evidence_dir,
        )
        rects.append(rect)
        views.append({"image_id": record["image_id"], "rectification_id": rect["rectification_id"], "weight": 1.0})
    fusion = fuse_facade_views(
        facade["building_id"],
        facade["facade_key"],
        views,
        output_width=600,
        reference_image_id=views[0]["image_id"],
        evidence_dir=evidence_dir,
    )
    assert len(fusion["views"]) == 2
    assert fusion["all_licenses_ok"] is True
    assert fusion["algorithm"] == "phase_correlation_metric_weighted_fusion_v1"
    assert fusion["output_size"][0] == 600
    fused_path = evidence_dir / fusion["fused_path"]
    confidence_path = evidence_dir / fusion["confidence_path"]
    assert fused_path.exists() and confidence_path.exists()
    second_diag = fusion["views"][1]["diagnostics"]
    # The second view moved right/down, so alignment translation is negative; scaling from
    # 1600 px source quad to 600 px output reduces the shift magnitude.
    assert second_diag["registration_dx_px"] < -0.3
    assert second_diag["registration_dy_px"] < -0.1
    assert 0.5 < second_diag["exposure_gain"] < 1.0
    assert 0.0 < fusion["confidence_mean"] <= 1.0
    binding = bind_fusion(
        fusion_id=fusion["fusion_id"],
        building_id=facade["building_id"],
        facade_key=facade["facade_key"],
        grade="B",
        verification_status="reviewed",
        confidence="high",
        evidence_dir=evidence_dir,
    )
    assert binding["source_type"] == "multiview_fusion"
    assert len(binding["source_images"]) == 2
    report = build_coverage_report(evidence_dir=evidence_dir, web_public_data=web_dir)
    assert report["evidence_facades"] == 1
    assert report["fallback_facades"] == 758
    web_manifest = json.loads((web_dir / "facade_evidence.json").read_text(encoding="utf-8"))
    evidence = web_manifest["evidence"][0]
    assert evidence["source_type"] == "multiview_fusion"
    assert evidence["fusion_id"] == fusion["fusion_id"]
    assert len(evidence["source_images"]) == 2
    assert (web_dir / "facade_evidence" / "textures" / Path(evidence["texture"]).name).exists()


def test_third_party_derivative_license_requires_written_authorization(tmp_path: Path) -> None:
    evidence_dir = tmp_path / "evidence"
    initialize_workspace(evidence_dir)
    source = _synthetic_facade_photo(tmp_path / "third_party.png", width=1200, height=750)
    missing = import_image(
        source,
        license_name="licensed_third_party_derivative",
        author="Provider",
        source_url="https://example.invalid/licensed",
        attribution="Licensed provider",
        authorization_reference=None,
        evidence_dir=evidence_dir,
    )
    assert missing["license_ok"] is False
    assert "missing_written_authorization_reference_for_third_party_derivative" in missing["issues"]
    # Same bytes are deduplicated, so use another image for the authorized case.
    authorized_source = _synthetic_facade_photo(tmp_path / "third_party_ok.png", width=1220, height=760)
    authorized = import_image(
        authorized_source,
        license_name="licensed_third_party_derivative",
        author="Provider",
        source_url="https://example.invalid/licensed",
        attribution="Licensed provider",
        authorization_reference="contract-2027-001",
        source_provider="manually_supplied_authorized_capture",
        evidence_dir=evidence_dir,
    )
    assert authorized["license_ok"] is True
    assert authorized["authorization_reference"] == "contract-2027-001"
    assert authorized["source_provider"] == "manually_supplied_authorized_capture"
