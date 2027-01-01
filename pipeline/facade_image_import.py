"""Import, hash, license-audit and validate facade source photos."""
from __future__ import annotations

import hashlib
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "data" / "facade_evidence"

ALLOWED_LICENSES = {
    "project_owned",
    "licensed_third_party_derivative",
    "CC0-1.0",
    "CC-BY-4.0",
    "CC-BY-SA-4.0",
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _ratio(value: Any) -> float | None:
    try:
        if isinstance(value, tuple) and len(value) == 2:
            return float(value[0]) / float(value[1]) if value[1] else None
        return float(value)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def _extract_exif(image: Image.Image) -> dict[str, Any]:
    out: dict[str, Any] = {
        "captured_at": None,
        "gps_lat": None,
        "gps_lon": None,
        "gps_altitude_m": None,
        "camera_make": None,
        "camera_model": None,
        "orientation": 1,
    }
    try:
        exif = image.getexif()
    except Exception:
        return out
    if not exif:
        return out
    out["camera_make"] = exif.get(271)
    out["camera_model"] = exif.get(272)
    out["orientation"] = int(exif.get(274, 1) or 1)
    captured = exif.get(36867) or exif.get(306)
    if captured:
        out["captured_at"] = str(captured).replace(":", "-", 2)
    try:
        gps = exif.get_ifd(0x8825)
        lat = gps.get(2)
        lat_ref = gps.get(1)
        lon = gps.get(4)
        lon_ref = gps.get(3)
        if lat and lon and lat_ref and lon_ref:
            lat_value = _ratio(lat[0]) + _ratio(lat[1]) / 60.0 + _ratio(lat[2]) / 3600.0
            lon_value = _ratio(lon[0]) + _ratio(lon[1]) / 60.0 + _ratio(lon[2]) / 3600.0
            if str(lat_ref).upper() != "N":
                lat_value = -lat_value
            if str(lon_ref).upper() != "E":
                lon_value = -lon_value
            out["gps_lat"] = round(lat_value, 8)
            out["gps_lon"] = round(lon_value, 8)
        altitude = gps.get(6)
        if altitude is not None:
            out["gps_altitude_m"] = round(_ratio(altitude), 2)
    except Exception:
        pass
    return out


def load_manifest(evidence_dir: Path | None = None) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    path = evidence_dir / "image_manifest.json"
    if not path.exists():
        return {"schema_version": 1, "updated_at": None, "images": []}
    return json.loads(path.read_text(encoding="utf-8"))


def save_manifest(manifest: dict[str, Any], evidence_dir: Path | None = None) -> Path:
    evidence_dir = evidence_dir or EVIDENCE
    evidence_dir.mkdir(parents=True, exist_ok=True)
    manifest["updated_at"] = now_iso()
    path = evidence_dir / "image_manifest.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def license_audit(
    license_name: str,
    author: str | None,
    source_url: str | None,
    attribution: str | None,
    authorization_reference: str | None = None,
) -> dict[str, Any]:
    issues: list[str] = []
    if license_name not in ALLOWED_LICENSES:
        issues.append(f"license_not_in_allowlist:{license_name}")
    if license_name != "project_owned":
        if not author:
            issues.append("missing_author_for_attribution_license")
        if not source_url:
            issues.append("missing_source_url_for_open_license")
        if license_name.startswith("CC-BY") and not attribution:
            issues.append("missing_attribution_text")
        if license_name == "licensed_third_party_derivative" and not authorization_reference:
            issues.append("missing_written_authorization_reference_for_third_party_derivative")
    return {
        "license": license_name,
        "license_ok": not issues,
        "issues": issues,
        "allowlist": sorted(ALLOWED_LICENSES),
        "authorization_reference": authorization_reference,
    }


def import_image(
    input_path: Path,
    *,
    license_name: str,
    author: str | None = None,
    source_url: str | None = None,
    attribution: str | None = None,
    authorization_reference: str | None = None,
    source_provider: str = "local_capture",
    captured_at: str | None = None,
    camera_heading_deg: float | None = None,
    camera_pitch_deg: float | None = None,
    horizontal_fov_deg: float | None = None,
    note: str | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    input_path = Path(input_path)
    if not input_path.exists():
        raise FileNotFoundError(input_path)
    raw_dir = evidence_dir / "images" / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    sha256 = _sha256_file(input_path)
    manifest = load_manifest(evidence_dir)
    existing = next((item for item in manifest["images"] if item.get("sha256") == sha256), None)
    if existing:
        return existing
    with Image.open(input_path) as image:
        image.load()
        exif = _extract_exif(image)
        oriented = ImageOps.exif_transpose(image)
        width, height = oriented.size
        original_width, original_height = image.size
        image_format = (image.format or input_path.suffix.lstrip(".")).upper()
    extension = {
        "JPEG": "jpg",
        "PNG": "png",
        "WEBP": "webp",
        "TIFF": "tif",
    }.get(image_format, input_path.suffix.lstrip(".").lower() or "img")
    image_id = f"img_{sha256[:12]}"
    stored_rel = f"images/raw/{image_id}.{extension}"
    stored_path = evidence_dir / stored_rel
    shutil.copy2(input_path, stored_path)
    audit = license_audit(license_name, author, source_url, attribution, authorization_reference)
    record = {
        "image_id": image_id,
        "original_filename": input_path.name,
        "stored_path": stored_rel,
        "sha256": sha256,
        "bytes": input_path.stat().st_size,
        "format": image_format,
        "original_width": original_width,
        "original_height": original_height,
        "oriented_width": width,
        "oriented_height": height,
        "exif": exif,
        "captured_at": captured_at or exif.get("captured_at"),
        "author": author,
        "source_url": source_url,
        "attribution": attribution,
        "authorization_reference": authorization_reference,
        "source_provider": source_provider,
        **audit,
        "camera": {
            "heading_deg": camera_heading_deg,
            "pitch_deg": camera_pitch_deg,
            "horizontal_fov_deg": horizontal_fov_deg,
        },
        "note": note,
        "imported_at": now_iso(),
        "validation": None,
        "rectifications": [],
    }
    manifest["images"].append(record)
    save_manifest(manifest, evidence_dir)
    return record


def _laplacian_variance(gray: np.ndarray) -> float:
    lap = (
        -4.0 * gray
        + np.roll(gray, 1, axis=0)
        + np.roll(gray, -1, axis=0)
        + np.roll(gray, 1, axis=1)
        + np.roll(gray, -1, axis=1)
    )
    return float(lap[1:-1, 1:-1].var())


def validate_image(
    image_id: str,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    manifest = load_manifest(evidence_dir)
    record = next((item for item in manifest["images"] if item["image_id"] == image_id), None)
    if record is None:
        raise KeyError(f"image_id not found: {image_id}")
    path = evidence_dir / record["stored_path"]
    with Image.open(path) as image:
        oriented = ImageOps.exif_transpose(image).convert("RGB")
        width, height = oriented.size
        preview = oriented.copy()
        preview.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        array = np.asarray(preview, dtype=np.float32) / 255.0
    gray = (array[..., 0] * 0.2126 + array[..., 1] * 0.7152 + array[..., 2] * 0.0722) * 255.0
    brightness = float(gray.mean())
    contrast = float(gray.std())
    sharpness = _laplacian_variance(gray)
    issues: list[str] = []
    if width < 1000 or height < 600:
        issues.append("low_resolution_below_1000x600")
    elif width < 1600 or height < 900:
        issues.append("moderate_resolution_below_1600x900")
    if sharpness < 12.0:
        issues.append("likely_blurry_low_laplacian_variance")
    if brightness < 28.0:
        issues.append("too_dark")
    if brightness > 238.0:
        issues.append("overexposed")
    if contrast < 12.0:
        issues.append("low_contrast_or_blank")
    blocking = {
        "low_resolution_below_1000x600",
        "likely_blurry_low_laplacian_variance",
        "too_dark",
        "overexposed",
        "low_contrast_or_blank",
    }
    status = "unusable" if any(issue in blocking for issue in issues) else (
        "needs_review" if issues else "usable"
    )
    quality = {
        "status": status,
        "width": width,
        "height": height,
        "brightness_mean_0_255": round(brightness, 2),
        "contrast_std_0_255": round(contrast, 2),
        "sharpness_laplacian_variance": round(sharpness, 3),
        "issues": issues,
        "checked_at": now_iso(),
    }
    record["validation"] = quality
    save_manifest(manifest, evidence_dir)
    return quality
