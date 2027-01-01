"""Multi-angle authorized image alignment and facade texture fusion.

This module does NOT acquire screenshots or photos. It only consumes explicitly imported
authorized images/rectifications and fuses them into one metric facade texture.

Pipeline: resize to metric canvas -> phase-correlation translation registration ->
exposure normalization -> per-pixel reliability weights (resolution, viewing angle, local
sharpness, centre prior, occlusion mask) -> weighted fusion + confidence map.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from .facade_image_import import EVIDENCE, load_manifest, save_manifest

VERIFICATION_ALLOWED = {"reviewed", "verified", "limited_projection"}
GRADE_USAGE = {
    "A": "photogrammetry_or_reviewed_real_geometry_and_texture",
    "B": "rectified_front_photo_texture_gis_geometry",
    "C": "authorized_public_limited_projection",
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def _box_blur(array: np.ndarray, radius: int = 2) -> np.ndarray:
    if radius <= 0:
        return array.copy()
    padded = np.pad(array, ((radius, radius), (radius, radius)), mode="edge")
    integral = np.cumsum(np.cumsum(padded, axis=0), axis=1)
    integral = np.pad(integral, ((1, 0), (1, 0)), mode="constant")
    span = radius * 2 + 1
    summed = (
        integral[span:, span:]
        - integral[:-span, span:]
        - integral[span:, :-span]
        + integral[:-span, :-span]
    )
    return summed / float(span * span)


def _gradient_magnitude(gray: np.ndarray) -> np.ndarray:
    gy, gx = np.gradient(gray)
    return np.hypot(gx, gy)


def _phase_correlation_displacement(reference_gray: np.ndarray, moving_gray: np.ndarray) -> tuple[float, float, float]:
    """Return (dx, dy, peak_ratio): translation to apply to moving to align with reference."""
    height, width = reference_gray.shape
    window = np.outer(np.hanning(height), np.hanning(width))
    ref = (reference_gray - reference_gray.mean()) * window
    moving = (moving_gray - moving_gray.mean()) * window
    f_ref = np.fft.rfft2(ref)
    f_mov = np.fft.rfft2(moving)
    cross = f_ref * np.conj(f_mov)
    magnitude = np.abs(cross)
    cross /= np.maximum(magnitude, 1e-7)
    corr = np.fft.irfft2(cross, s=(height, width))
    peak_index = int(np.argmax(corr))
    peak_y, peak_x = divmod(peak_index, width)
    peak = float(corr[peak_y, peak_x])
    mean_abs = float(np.mean(np.abs(corr))) + 1e-9
    peak_ratio = peak / mean_abs

    def subpixel(center: float, minus: float, plus: float) -> float:
        denominator = minus - 2.0 * center + plus
        if abs(denominator) < 1e-9:
            return 0.0
        return float(np.clip(0.5 * (minus - plus) / denominator, -0.5, 0.5))

    dy = float(peak_y)
    dx = float(peak_x)
    if 0 < peak_y < height - 1:
        dy += subpixel(
            float(corr[peak_y, peak_x]),
            float(corr[peak_y - 1, peak_x]),
            float(corr[peak_y + 1, peak_x]),
        )
    if 0 < peak_x < width - 1:
        dx += subpixel(
            float(corr[peak_y, peak_x]),
            float(corr[peak_y, peak_x - 1]),
            float(corr[peak_y, peak_x + 1]),
        )
    if dy > height / 2.0:
        dy -= height
    if dx > width / 2.0:
        dx -= width
    return dx, dy, peak_ratio


def _translate_bilinear(
    rgb: np.ndarray,
    weights: np.ndarray,
    shift_x: float,
    shift_y: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Translate image by (shift_x, shift_y); output(x,y) samples input(x-shift_x, y-shift_y)."""
    height, width = weights.shape
    grid_y, grid_x = np.meshgrid(
        np.arange(height, dtype=np.float32) + 0.5,
        np.arange(width, dtype=np.float32) + 0.5,
        indexing="ij",
    )
    sx = grid_x - shift_x
    sy = grid_y - shift_y
    x_center = sx - 0.5
    y_center = sy - 0.5
    x0 = np.floor(x_center).astype(np.int64)
    y0 = np.floor(y_center).astype(np.int64)
    fx = (x_center - x0)[..., None].astype(np.float32)
    fy = (y_center - y0)[..., None].astype(np.float32)
    valid = (sx >= 0.5) & (sx <= width - 0.5) & (sy >= 0.5) & (sy <= height - 0.5)
    x0c = np.clip(x0, 0, width - 1)
    x1c = np.clip(x0 + 1, 0, width - 1)
    y0c = np.clip(y0, 0, height - 1)
    y1c = np.clip(y0 + 1, 0, height - 1)
    top = rgb[y0c, x0c] * (1.0 - fx) + rgb[y0c, x1c] * fx
    bottom = rgb[y1c, x0c] * (1.0 - fx) + rgb[y1c, x1c] * fx
    shifted_rgb = top * (1.0 - fy) + bottom * fy
    shifted_rgb[~valid] = 0.0
    shifted_weights = _box_blur(weights, 0)
    w00 = shifted_weights[y0c, x0c]
    w10 = shifted_weights[y0c, x1c]
    w01 = shifted_weights[y1c, x0c]
    w11 = shifted_weights[y1c, x1c]
    top_w = w00 * (1.0 - fx[..., 0]) + w10 * fx[..., 0]
    bottom_w = w01 * (1.0 - fx[..., 0]) + w11 * fx[..., 0]
    shifted_weights = top_w * (1.0 - fy[..., 0]) + bottom_w * fy[..., 0]
    shifted_weights[~valid] = 0.0
    return shifted_rgb, shifted_weights


def _angle_difference_deg(a: float, b: float) -> float:
    diff = abs((a - b + 180.0) % 360.0 - 180.0)
    return float(diff)


def _load_rectified(
    evidence_dir: Path,
    image: dict[str, Any],
    rectification: dict[str, Any],
    output_size: tuple[int, int],
) -> tuple[np.ndarray, np.ndarray, dict[str, Any]]:
    width, height = output_size
    corrected_path = evidence_dir / rectification["corrected_path"]
    if not corrected_path.exists():
        raise FileNotFoundError(corrected_path)
    with Image.open(corrected_path) as corrected:
        resized = corrected.convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
        rgb = np.asarray(resized, dtype=np.float32) / 255.0
    if rectification.get("mask_path") and (evidence_dir / rectification["mask_path"]).exists():
        with Image.open(evidence_dir / rectification["mask_path"]) as mask:
            mask_array = np.asarray(mask.convert("L").resize((width, height), Image.Resampling.NEAREST), dtype=np.float32) / 255.0
        valid = mask_array > 0.5
    else:
        valid = np.ones((height, width), dtype=bool)
    native_area = float(rectification["output_size"][0] * rectification["output_size"][1])
    target_area = float(width * height)
    resolution_factor = float(np.sqrt(np.clip(native_area / max(1.0, target_area), 0.2, 2.0)))
    return rgb, valid.astype(np.float32), {
        "native_pixels": int(rectification["output_size"][0] * rectification["output_size"][1]),
        "target_pixels": int(width * height),
        "resolution_factor": round(resolution_factor, 4),
        "occlusion_valid_ratio": round(float(valid.mean()), 4),
    }


def fuse_facade_views(
    building_id: str,
    facade_key: str,
    views: list[dict[str, Any]],
    *,
    output_width: int | None = None,
    reference_image_id: str | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    if len(views) < 2:
        raise ValueError("multi-view fusion requires at least 2 rectified views")
    inventory = _load_json(evidence_dir / "facade_inventory.json", None)
    if inventory is None:
        raise FileNotFoundError(evidence_dir / "facade_inventory.json")
    facade = next(
        (
            item
            for item in inventory["facades"]
            if item["building_id"] == building_id and item["facade_key"] == facade_key
        ),
        None,
    )
    if facade is None:
        raise KeyError(f"facade not found: {building_id}:{facade_key}")
    aspect = float(facade["length_m"]) / max(0.1, float(facade["height_m"]))
    if output_width is None:
        output_width = 1600
    output_width = int(max(512, min(4096, output_width)))
    output_height = int(max(256, min(4096, round(output_width / aspect))))
    output_size = (output_width, output_height)
    manifest = load_manifest(evidence_dir)
    image_by_id = {item["image_id"]: item for item in manifest["images"]}
    normalized_views: list[dict[str, Any]] = []
    for raw in views:
        image_id = raw["image_id"]
        rectification_id = raw["rectification_id"]
        image = image_by_id.get(image_id)
        if image is None:
            raise KeyError(f"image_id not found: {image_id}")
        if not image.get("license_ok"):
            raise ValueError(f"source image license is not usable: {image_id}: {image.get('issues')}")
        rectification = next(
            (item for item in image.get("rectifications", []) if item["rectification_id"] == rectification_id),
            None,
        )
        if rectification is None:
            raise KeyError(f"rectification not found: {image_id}:{rectification_id}")
        normalized_views.append(
            {
                "image_id": image_id,
                "rectification_id": rectification_id,
                "weight": float(raw.get("weight", 1.0)),
                "image": image,
                "rectification": rectification,
            }
        )
    if reference_image_id is None:
        reference_image_id = normalized_views[0]["image_id"]
    if reference_image_id not in {item["image_id"] for item in normalized_views}:
        raise KeyError(f"reference_image_id is not among views: {reference_image_id}")

    loaded: list[dict[str, Any]] = []
    for index, view in enumerate(normalized_views):
        rgb, valid, quality = _load_rectified(
            evidence_dir,
            view["image"],
            view["rectification"],
            output_size,
        )
        loaded.append({**view, "index": index, "rgb": rgb, "valid": valid, **quality})
    reference = next(item for item in loaded if item["image_id"] == reference_image_id)
    reference_gray = _luminance(reference["rgb"])
    reference_grad = _box_blur(_gradient_magnitude(reference_gray), 2)
    ref_valid_lum = _luminance(reference["rgb"])[reference["valid"] > 0.5]
    target_luminance = float(ref_valid_lum.mean()) if ref_valid_lum.size else 0.5
    grid_y, grid_x = np.meshgrid(
        np.linspace(-1.0, 1.0, output_height, dtype=np.float32),
        np.linspace(-1.0, 1.0, output_width, dtype=np.float32),
        indexing="ij",
    )
    center_prior = np.clip(1.0 - 0.32 * (0.55 * grid_x * grid_x + 0.45 * grid_y * grid_y), 0.68, 1.0)
    accumulated_rgb = np.zeros((output_height, output_width, 3), dtype=np.float32)
    accumulated_weight = np.zeros((output_height, output_width), dtype=np.float32)
    effective_total_weight = 0.0
    diagnostics: list[dict[str, Any]] = []

    for item in loaded:
        rgb = item["rgb"]
        valid = item["valid"]
        gray = _luminance(rgb)
        sharpness = _box_blur(_gradient_magnitude(gray), 2)
        positive = sharpness[valid > 0.5]
        sharp_median = float(np.median(positive)) if positive.size else 1e-4
        sharp_factor = np.clip(sharpness / max(sharp_median, 1e-4), 0.28, 2.0)
        heading = (item["image"].get("camera") or {}).get("heading_deg")
        if heading is None:
            angle_factor = 1.0
            angle_diff = None
        else:
            ideal_heading = (float(facade["orientation_deg"]) + 180.0) % 360.0
            angle_diff = _angle_difference_deg(float(heading), ideal_heading)
            angle_factor = float(np.clip(np.cos(np.radians(min(angle_diff, 89.0))), 0.22, 1.0))
        weights = (
            item["weight"]
            * item["resolution_factor"]
            * angle_factor
            * sharp_factor
            * center_prior
            * valid
        ).astype(np.float32)
        # Translation registration relative to the highest-quality/reference view.
        if item["image_id"] == reference_image_id:
            dx = dy = 0.0
            peak_ratio = 0.0
        else:
            moving_grad = _box_blur(_gradient_magnitude(gray), 2)
            dx, dy, peak_ratio = _phase_correlation_displacement(reference_grad, moving_grad)
            max_shift_x = output_width * 0.04
            max_shift_y = output_height * 0.04
            if abs(dx) > max_shift_x or abs(dy) > max_shift_y or peak_ratio < 1.8:
                dx = dy = 0.0
            elif abs(dx) > 0.01 or abs(dy) > 0.01:
                # Phase correlation returns the shift to apply to the moving view (output samples
                # the moving image at x-shift) so it lands on the reference.
                rgb, weights = _translate_bilinear(rgb, weights, dx, dy)
        valid_lum = _luminance(rgb)[weights > 1e-4]
        mean_lum = float(valid_lum.mean()) if valid_lum.size else target_luminance
        gain = float(np.clip((target_luminance + 0.02) / (mean_lum + 0.02), 0.62, 1.55))
        rgb = np.clip(rgb * gain, 0.0, 1.0)
        weights = np.where(weights > 0.0, weights, 0.0)
        accumulated_rgb += rgb * weights[..., None]
        accumulated_weight += weights
        effective_total_weight += float(weights.sum())
        diagnostics.append(
            {
                "image_id": item["image_id"],
                "rectification_id": item["rectification_id"],
                "user_weight": item["weight"],
                "resolution_factor": item["resolution_factor"],
                "occlusion_valid_ratio": item["occlusion_valid_ratio"],
                "camera_heading_deg": heading,
                "angle_difference_deg": None if angle_diff is None else round(angle_diff, 2),
                "angle_factor": round(angle_factor, 4),
                "registration_dx_px": round(dx, 3),
                "registration_dy_px": round(dy, 3),
                "phase_peak_ratio": round(peak_ratio, 3) if peak_ratio else None,
                "exposure_gain": round(gain, 4),
                "mean_weight": round(float(weights.mean()), 5),
                "weight_share": 0.0,
            }
        )
    if effective_total_weight <= 1e-8:
        raise ValueError("all views have zero valid weight after masks/alignment")
    fused = accumulated_rgb / np.maximum(accumulated_weight[..., None], 1e-8)
    fused[accumulated_weight <= 1e-8] = reference["rgb"][accumulated_weight <= 1e-8]
    for item in diagnostics:
        per_view_total = item["mean_weight"] * output_width * output_height
        item["weight_share"] = round(per_view_total / max(effective_total_weight, 1e-8), 4)
    confidence = accumulated_weight / max(float(accumulated_weight.max()), 1e-8)
    output_dir = evidence_dir / "reconstruction" / "textures"
    output_dir.mkdir(parents=True, exist_ok=True)
    safe_building = building_id.replace("/", "_").replace("\\", "_")
    fusion_seed = json.dumps(
        {
            "building_id": building_id,
            "facade_key": facade_key,
            "views": [(item["image_id"], item["rectification_id"], item["weight"]) for item in normalized_views],
            "size": [output_width, output_height],
            "reference": reference_image_id,
        },
        sort_keys=True,
    ).encode("utf-8")
    fusion_id = "fusion_" + hashlib.sha256(fusion_seed).hexdigest()[:12]
    fused_rel = f"reconstruction/textures/{safe_building}__{facade_key}__{fusion_id}.png"
    confidence_rel = f"reconstruction/textures/{safe_building}__{facade_key}__{fusion_id}_confidence.png"
    fused_path = evidence_dir / fused_rel
    confidence_path = evidence_dir / confidence_rel
    Image.fromarray(np.clip(np.rint(fused * 255.0), 0, 255).astype(np.uint8), mode="RGB").save(
        fused_path,
        format="PNG",
        optimize=True,
    )
    Image.fromarray(np.clip(np.rint(confidence * 255.0), 0, 255).astype(np.uint8), mode="L").save(
        confidence_path,
        format="PNG",
        optimize=True,
    )
    fused_sha = hashlib.sha256(fused_path.read_bytes()).hexdigest()
    licenses = sorted({str(item["image"].get("license")) for item in normalized_views})
    providers = sorted({str(item["image"].get("source_provider") or "local_capture") for item in normalized_views})
    authors = sorted({str(item["image"].get("author")) for item in normalized_views if item["image"].get("author")})
    attributions = sorted({str(item["image"].get("attribution")) for item in normalized_views if item["image"].get("attribution")})
    authorization_refs = sorted(
        {
            str(item["image"].get("authorization_reference"))
            for item in normalized_views
            if item["image"].get("authorization_reference")
        }
    )
    record = {
        "fusion_id": fusion_id,
        "building_id": building_id,
        "facade_id": facade["facade_id"],
        "facade_key": facade_key,
        "part_index": facade["part_index"],
        "algorithm": "phase_correlation_metric_weighted_fusion_v1",
        "algorithm_steps": [
            "resize_rectified_views_to_metric_canvas",
            "exposure_match_to_reference",
            "gradient_phase_correlation_translation_registration",
            "per_pixel_resolution_angle_sharpness_center_mask_weights",
            "weighted_average_fusion_with_confidence_map",
        ],
        "reference_image_id": reference_image_id,
        "views": [
            {
                "image_id": item["image_id"],
                "rectification_id": item["rectification_id"],
                "weight": item["weight"],
                "license": item["image"].get("license"),
                "license_ok": bool(item["image"].get("license_ok")),
                "author": item["image"].get("author"),
                "source_url": item["image"].get("source_url"),
                "attribution": item["image"].get("attribution"),
                "authorization_reference": item["image"].get("authorization_reference"),
                "source_provider": item["image"].get("source_provider"),
                "camera": item["image"].get("camera") or {},
                "captured_at": item["image"].get("captured_at"),
                "diagnostics": diagnostics[index],
            }
            for index, item in enumerate(normalized_views)
        ],
        "licenses": licenses,
        "source_providers": providers,
        "authors": authors,
        "attributions": attributions,
        "authorization_references": authorization_refs,
        "all_licenses_ok": all(bool(item["image"].get("license_ok")) for item in normalized_views),
        "output_size": [output_width, output_height],
        "metric_aspect": round(aspect, 5),
        "fused_path": fused_rel,
        "fused_sha256": fused_sha,
        "confidence_path": confidence_rel,
        "confidence_min": round(float(confidence.min()), 4),
        "confidence_mean": round(float(confidence.mean()), 4),
        "created_at": _now(),
    }
    document = _load_json(
        evidence_dir / "multiview_fusions.json",
        {"schema_version": 1, "updated_at": None, "fusions": []},
    )
    document["fusions"] = [existing for existing in document["fusions"] if existing["fusion_id"] != fusion_id]
    document["fusions"].append(record)
    document["updated_at"] = _now()
    _write_json(evidence_dir / "multiview_fusions.json", document)
    return record


def bind_fusion(
    *,
    fusion_id: str,
    building_id: str,
    facade_key: str,
    grade: str = "B",
    verification_status: str = "reviewed",
    confidence: str = "high",
    camera_error_m: float | None = None,
    note: str | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    fusions = _load_json(evidence_dir / "multiview_fusions.json", {"fusions": []})
    fusion = next((item for item in fusions["fusions"] if item["fusion_id"] == fusion_id), None)
    if fusion is None:
        raise KeyError(f"fusion_id not found: {fusion_id}")
    if fusion["building_id"] != building_id or fusion["facade_key"] != facade_key:
        raise ValueError("fusion target does not match requested building/facade")
    if not fusion.get("all_licenses_ok"):
        raise ValueError("fusion contains source image with failed license audit")
    if grade not in {"A", "B", "C"}:
        raise ValueError("grade must be A, B or C")
    if verification_status not in VERIFICATION_ALLOWED:
        raise ValueError(f"verification_status must be one of {sorted(VERIFICATION_ALLOWED)}")
    fused_path = evidence_dir / fusion["fused_path"]
    if not fused_path.exists():
        raise FileNotFoundError(fused_path)
    bindings = _load_json(
        evidence_dir / "facade_bindings.json",
        {"schema_version": 1, "updated_at": None, "bindings": []},
    )
    binding_id = "binding_" + hashlib.sha256(
        f"{building_id}:{facade_key}:{fusion_id}".encode("utf-8")
    ).hexdigest()[:12]
    binding = {
        "binding_id": binding_id,
        "building_id": building_id,
        "facade_id": fusion["facade_id"],
        "facade_key": facade_key,
        "part_index": fusion["part_index"],
        "grade": grade,
        "grade_usage": GRADE_USAGE[grade],
        "evidence_method": "multiview_authorized_rectified_fusion",
        "verification_status": verification_status,
        "confidence": confidence,
        "camera_error_m": camera_error_m,
        "source_type": "multiview_fusion",
        "fusion_id": fusion_id,
        "source_image_id": fusion["views"][0]["image_id"],
        "source_images": [item["image_id"] for item in fusion["views"]],
        "source_image_sha256": None,
        "rectification_id": "multiview_fusion",
        "corrected_path": fusion["fused_path"],
        "corrected_sha256": fusion["fused_sha256"],
        "output_size": fusion["output_size"],
        "metric_aspect": fusion["metric_aspect"],
        "occlusion_ratio": 0.0,
        "mask_path": None,
        "license": fusion["licenses"][0],
        "source_licenses": fusion["licenses"],
        "license_ok": True,
        "author": "; ".join(fusion["authors"]) if fusion["authors"] else None,
        "source_url": next((v.get("source_url") for v in fusion["views"] if v.get("source_url")), None),
        "attribution": "; ".join(fusion["attributions"]) if fusion["attributions"] else None,
        "authorization_reference": "; ".join(fusion["authorization_references"]) if fusion["authorization_references"] else None,
        "source_provider": "; ".join(fusion["source_providers"]),
        "captured_at": next((v.get("captured_at") for v in fusion["views"] if v.get("captured_at")), None),
        "camera": {"views": [v.get("camera") for v in fusion["views"]]},
        "validation": None,
        "note": note,
        "bound_at": _now(),
    }
    bindings["bindings"] = [
        item
        for item in bindings["bindings"]
        if not (item["building_id"] == building_id and item["facade_key"] == facade_key)
    ] + [binding]
    bindings["updated_at"] = _now()
    _write_json(evidence_dir / "facade_bindings.json", bindings)
    return binding
