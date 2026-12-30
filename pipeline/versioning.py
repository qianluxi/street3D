"""Deterministic fingerprints for routes, AOIs and staged datasets.

Timestamps and display-only fields are excluded so repeated runs over the same geometry
produce the same version IDs.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from .common import PROCESSED_DIR, read_geojson, utc_now


def canonical_json_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_value(value: Any) -> str:
    return hashlib.sha256(canonical_json_bytes(value)).hexdigest()


def route_semantics(feature: dict[str, Any]) -> dict[str, Any]:
    props = feature.get("properties") or {}
    return {
        "geometry": feature.get("geometry"),
        "name": props.get("name"),
        "start_name": props.get("start_name"),
        "end_name": props.get("end_name"),
        "route_length_m": props.get("route_length_m"),
        "start_route_point": props.get("start_route_point"),
        "end_route_point": props.get("end_route_point"),
    }


def aoi_semantics(feature: dict[str, Any]) -> dict[str, Any]:
    props = feature.get("properties") or {}
    return {
        "geometry": feature.get("geometry"),
        "corridor_half_width_m": props.get("corridor_half_width_m"),
        "endpoint_extension_m": props.get("endpoint_extension_m"),
        "route_length_m": props.get("route_length_m"),
    }


def route_identity(feature: dict[str, Any]) -> dict[str, str]:
    digest = sha256_value(route_semantics(feature))
    return {"route_sha256": digest, "aoi_route_id": f"route-{digest[:12]}"}


def aoi_identity(feature: dict[str, Any]) -> dict[str, str]:
    digest = sha256_value(aoi_semantics(feature))
    return {"aoi_sha256": digest, "aoi_version_id": f"aoi-{digest[:12]}"}


def _read_optional(path: Path) -> dict[str, Any] | None:
    return read_geojson(path) if path.exists() else None


def current_aoi_status(processed_dir: Path | None = None) -> dict[str, Any]:
    root = processed_dir or PROCESSED_DIR
    route_doc = _read_optional(root / "route_centerline.geojson")
    draft_doc = _read_optional(root / "aoi_draft.geojson")
    official_doc = _read_optional(root / "aoi.geojson")
    route_feature = (route_doc or {}).get("features", [None])[0]
    draft_feature = (draft_doc or {}).get("features", [None])[0]
    official_feature = (official_doc or {}).get("features", [None])[0]
    route_props = (route_feature or {}).get("properties") or {}
    approved = route_props.get("route_status") == "approved"
    route_info = route_identity(route_feature) if route_feature else {}
    draft_info = aoi_identity(draft_feature) if draft_feature else {}
    official_info = aoi_identity(official_feature) if official_feature else {}
    official_props = (official_feature or {}).get("properties") or {}
    reasons: list[str] = []
    if not route_feature:
        reasons.append("missing_route")
    elif not approved:
        reasons.append("route_not_approved")
    if not draft_feature:
        reasons.append("missing_aoi_draft")
    if official_feature is None:
        reasons.append("missing_official_aoi")
    elif draft_info and official_info.get("aoi_sha256") != draft_info.get("aoi_sha256"):
        reasons.append("official_aoi_geometry_or_corridor_mismatch")
    elif route_info and official_props.get("aoi_route_id") != route_info.get("aoi_route_id"):
        reasons.append("official_aoi_route_id_mismatch")
    official_valid = approved and not reasons
    return {
        "checked_at": utc_now(),
        "route_approved": approved,
        "route_feature": route_feature,
        "draft_feature": draft_feature,
        "official_feature": official_feature,
        "route_sha256": route_info.get("route_sha256"),
        "aoi_route_id": route_info.get("aoi_route_id"),
        "current_aoi_sha256": draft_info.get("aoi_sha256"),
        "current_aoi_version_id": draft_info.get("aoi_version_id"),
        "official_aoi_sha256": official_info.get("aoi_sha256"),
        "official_aoi_version_id": official_info.get("aoi_version_id"),
        "official_valid": official_valid,
        "reasons": reasons,
    }
