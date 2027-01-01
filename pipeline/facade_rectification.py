"""Four-corner homography rectification for facade photographs (NumPy + Pillow only)."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageOps

from .facade_image_import import load_manifest, now_iso, save_manifest
from .facade_image_import import EVIDENCE


def solve_homography(
    source_quad: list[tuple[float, float]],
    target_quad: list[tuple[float, float]],
) -> np.ndarray:
    rows: list[list[float]] = []
    values: list[float] = []
    for (sx, sy), (tx, ty) in zip(source_quad, target_quad, strict=True):
        rows.append([sx, sy, 1.0, 0.0, 0.0, 0.0, -tx * sx, -tx * sy])
        values.append(tx)
        rows.append([0.0, 0.0, 0.0, sx, sy, 1.0, -ty * sx, -ty * sy])
        values.append(ty)
    solution = np.linalg.solve(np.asarray(rows, dtype=np.float64), np.asarray(values, dtype=np.float64))
    return np.append(solution, 1.0).reshape(3, 3)


def _bilinear_sample(source: np.ndarray, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    height, width = source.shape[:2]
    x_center = x - 0.5
    y_center = y - 0.5
    x0 = np.floor(x_center).astype(np.int64)
    y0 = np.floor(y_center).astype(np.int64)
    fx = (x_center - x0).astype(np.float32)[..., None]
    fy = (y_center - y0).astype(np.float32)[..., None]
    # Coordinates are continuous pixel-space with pixel centres at n + 0.5; the outer edge
    # x == width / y == height clamps to the last pixel instead of producing a black border.
    valid = (x >= 0.0) & (x <= float(width)) & (y >= 0.0) & (y <= float(height))
    x0c = np.clip(x0, 0, width - 1)
    x1c = np.clip(x0 + 1, 0, width - 1)
    y0c = np.clip(y0, 0, height - 1)
    y1c = np.clip(y0 + 1, 0, height - 1)
    top = source[y0c, x0c] * (1.0 - fx) + source[y0c, x1c] * fx
    bottom = source[y1c, x0c] * (1.0 - fx) + source[y1c, x1c] * fx
    return top * (1.0 - fy) + bottom * fy, valid


def warp_perspective(
    image: Image.Image,
    source_quad: list[tuple[float, float]],
    output_size: tuple[int, int],
) -> Image.Image:
    output_width, output_height = output_size
    rgb = np.asarray(image.convert("RGB"), dtype=np.float32)
    rect_quad = [
        (0.0, 0.0),
        (float(output_width), 0.0),
        (float(output_width), float(output_height)),
        (0.0, float(output_height)),
    ]
    # Map rectified output pixels back to source photo pixels.
    inverse = solve_homography(rect_quad, source_quad)
    grid_u, grid_v = np.meshgrid(
        np.arange(output_width, dtype=np.float64) + 0.5,
        np.arange(output_height, dtype=np.float64) + 0.5,
    )
    denominator = inverse[2, 0] * grid_u + inverse[2, 1] * grid_v + inverse[2, 2]
    source_x = (inverse[0, 0] * grid_u + inverse[0, 1] * grid_v + inverse[0, 2]) / denominator
    source_y = (inverse[1, 0] * grid_u + inverse[1, 1] * grid_v + inverse[1, 2]) / denominator
    sampled, valid = _bilinear_sample(rgb, source_x, source_y)
    sampled[~valid] = 0.0
    return Image.fromarray(np.clip(np.rint(sampled), 0, 255).astype(np.uint8), mode="RGB")


def _mask_image(size: tuple[int, int], polygons: list[list[list[float]]]) -> Image.Image:
    mask = Image.new("L", size, 255)
    draw = ImageDraw.Draw(mask)
    for polygon in polygons:
        if len(polygon) >= 3:
            draw.polygon([(float(x), float(y)) for x, y in polygon], fill=0)
    return mask


def rectify_image(
    image_id: str,
    source_corners: list[tuple[float, float]],
    *,
    output_width: int | None = None,
    metric_aspect: float | None = None,
    mask_polygons: list[list[list[float]]] | None = None,
    note: str | None = None,
    evidence_dir: Path | None = None,
) -> dict[str, Any]:
    evidence_dir = evidence_dir or EVIDENCE
    if len(source_corners) != 4:
        raise ValueError("source_corners must contain exactly 4 points: TL, TR, BR, BL")
    manifest = load_manifest(evidence_dir)
    record = next((item for item in manifest["images"] if item["image_id"] == image_id), None)
    if record is None:
        raise KeyError(f"image_id not found: {image_id}")
    validation = record.get("validation") or {}
    if validation.get("status") == "unusable":
        raise ValueError("image validation status is unusable; rectify a better source or override after manual review")
    raw_path = evidence_dir / record["stored_path"]
    with Image.open(raw_path) as raw:
        oriented = ImageOps.exif_transpose(raw).convert("RGB")
    width, height = oriented.size
    for x, y in source_corners:
        if not (0.0 <= x <= width and 0.0 <= y <= height):
            raise ValueError(f"source corner outside oriented image bounds {width}x{height}: {(x, y)}")
    top_width = float(np.hypot(source_corners[1][0] - source_corners[0][0], source_corners[1][1] - source_corners[0][1]))
    bottom_width = float(np.hypot(source_corners[2][0] - source_corners[3][0], source_corners[2][1] - source_corners[3][1]))
    left_height = float(np.hypot(source_corners[3][0] - source_corners[0][0], source_corners[3][1] - source_corners[0][1]))
    right_height = float(np.hypot(source_corners[2][0] - source_corners[1][0], source_corners[2][1] - source_corners[1][1]))
    if min(top_width, bottom_width, left_height, right_height) < 8.0:
        raise ValueError("source quad is degenerate or too small")
    aspect = float(metric_aspect) if metric_aspect and metric_aspect > 0 else (
        (top_width + bottom_width) / max(1.0, left_height + right_height)
    )
    if output_width is None:
        output_width = 1600
    output_width = int(max(512, min(4096, output_width)))
    output_height = int(max(256, min(4096, round(output_width / aspect))))
    rectified = warp_perspective(oriented, source_corners, (output_width, output_height))
    rect_id_seed = json.dumps(
        {
            "image_sha256": record["sha256"],
            "corners": source_corners,
            "size": [output_width, output_height],
        },
        sort_keys=True,
    ).encode("utf-8")
    rectification_id = "rect_" + hashlib.sha256(rect_id_seed).hexdigest()[:12]
    corrected_dir = evidence_dir / "images" / "corrected"
    corrected_dir.mkdir(parents=True, exist_ok=True)
    corrected_rel = f"images/corrected/{image_id}_{rectification_id}.png"
    corrected_path = evidence_dir / corrected_rel
    rectified.save(corrected_path, format="PNG", optimize=True)
    corrected_sha = hashlib.sha256(corrected_path.read_bytes()).hexdigest()
    mask_rel: str | None = None
    occlusion_ratio = 0.0
    if mask_polygons:
        masks_dir = evidence_dir / "images" / "masks"
        masks_dir.mkdir(parents=True, exist_ok=True)
        mask = _mask_image((output_width, output_height), mask_polygons)
        mask_rel = f"images/masks/{image_id}_{rectification_id}_mask.png"
        mask.save(evidence_dir / mask_rel, format="PNG", optimize=True)
        array = np.asarray(mask)
        occlusion_ratio = float((array == 0).sum() / max(1, array.size))
    rect_quad = [
        (0.0, 0.0),
        (float(output_width), 0.0),
        (float(output_width), float(output_height)),
        (0.0, float(output_height)),
    ]
    homography_rect_to_source = solve_homography(rect_quad, source_corners)
    result = {
        "rectification_id": rectification_id,
        "source_image_id": image_id,
        "source_corners_tl_tr_br_bl": [[float(x), float(y)] for x, y in source_corners],
        "output_size": [output_width, output_height],
        "metric_aspect": round(aspect, 5),
        "corrected_path": corrected_rel,
        "corrected_sha256": corrected_sha,
        "mask_path": mask_rel,
        "mask_polygons_rectified": mask_polygons or [],
        "occlusion_ratio": round(occlusion_ratio, 4),
        "homography_rectified_to_source": homography_rect_to_source.tolist(),
        "note": note,
        "created_at": now_iso(),
    }
    record.setdefault("rectifications", []).append(result)
    save_manifest(manifest, evidence_dir)
    return result
