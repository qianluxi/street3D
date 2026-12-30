"""Shared P1 configuration, projection, GeoJSON and OSM helpers."""

from __future__ import annotations

import hashlib
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests
import yaml
from pyproj import Transformer
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, mapping, shape
from shapely.ops import linemerge, polygonize, unary_union

PROJECT_ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = PROJECT_ROOT / "config"
DATA_DIR = PROJECT_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
METADATA_DIR = DATA_DIR / "metadata"
REPORTS_DIR = PROJECT_ROOT / "reports"
WEB_DATA_DIR = PROJECT_ROOT / "web" / "public" / "data"


def load_yaml(name: str) -> dict[str, Any]:
    return yaml.safe_load((CONFIG_DIR / name).read_text(encoding="utf-8"))


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class LocalProjection:
    """WGS84 <-> local Azimuthal Equidistant metres."""

    def __init__(self, lon0: float, lat0: float):
        self.lon0 = lon0
        self.lat0 = lat0
        proj = f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs +type=crs"
        self.forward = Transformer.from_crs("EPSG:4326", proj, always_xy=True)
        self.inverse = Transformer.from_crs(proj, "EPSG:4326", always_xy=True)

    def project_point(self, lon: float, lat: float) -> tuple[float, float]:
        east, north = self.forward.transform(lon, lat)
        return float(east), float(north)

    def unproject_point(self, east: float, north: float) -> tuple[float, float]:
        lon, lat = self.inverse.transform(east, north)
        return float(lon), float(lat)

    def three(self, lon: float, lat: float) -> tuple[float, float, float]:
        east, north = self.project_point(lon, lat)
        return east, 0.0, -north


def area_config() -> dict[str, Any]:
    return load_yaml("area.yaml")


def sources_config() -> dict[str, Any]:
    return load_yaml("data_sources.yaml")


def projection() -> LocalProjection:
    origin = area_config()["area"]["projection_origin"]
    return LocalProjection(float(origin["longitude"]), float(origin["latitude"]))


def bbox_tuple() -> tuple[float, float, float, float]:
    bbox = area_config()["area"]["bbox"]
    return (
        float(bbox["west"]),
        float(bbox["south"]),
        float(bbox["east"]),
        float(bbox["north"]),
    )


def bounds_tuple() -> tuple[float, float, float, float]:
    bbox = area_config()["area"]["bbox"]
    return (
        float(bbox["south"]),
        float(bbox["west"]),
        float(bbox["north"]),
        float(bbox["east"]),
    )


def parse_length(value: Any) -> float | None:
    if value is None:
        return None
    text = str(value).strip().lower().replace(",", ".")
    for suffix in ("meters", "meter", "metres", "metre", "m", "米"):
        if text.endswith(suffix):
            text = text[: -len(suffix)].strip()
            break
    try:
        number = float(text)
        return number if math.isfinite(number) and number > 0 else None
    except ValueError:
        return None


def parse_number(value: Any) -> float | None:
    if value is None:
        return None
    try:
        number = float(str(value).strip())
        return number if math.isfinite(number) else None
    except ValueError:
        return None


def building_height_properties(tags: dict[str, Any], cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = cfg or area_config()["building"]
    floor_height = float(cfg["default_floor_height_m"])
    preview_height = float(cfg["unknown_height_preview_m"])
    explicit = parse_length(tags.get("height"))
    floors = parse_number(tags.get("building:levels"))
    roof_height = parse_length(tags.get("roof:height"))
    if explicit is not None:
        height_m = explicit + (roof_height or 0.0)
        source = "source_height"
        estimated = False
        quality = "A"
    elif floors is not None and floors > 0:
        height_m = floors * floor_height
        source = "estimated_from_floors"
        estimated = True
        quality = "B"
    else:
        height_m = None
        source = "unknown"
        estimated = False
        quality = "C"
    return {
        "height_m": round(height_m, 2) if height_m is not None else None,
        "display_height_m": round(height_m if height_m is not None else preview_height, 2),
        "height_source": source,
        "height_is_estimated": estimated,
        "floors_above_ground": int(round(floors)) if floors is not None and floors > 0 else None,
        "data_quality": quality,
        "verification_status": "unverified",
    }


def osm_element_geometry(element: dict[str, Any]) -> Any | None:
    kind = element.get("type")
    if kind == "node":
        if "lon" in element and "lat" in element:
            return Point(float(element["lon"]), float(element["lat"]))
        return None
    if kind == "way":
        points = [(float(p["lon"]), float(p["lat"])) for p in element.get("geometry", []) if "lon" in p]
        if len(points) < 2:
            return None
        closed = len(points) >= 4 and points[0] == points[-1]
        return Polygon(points) if closed else LineString(points)
    if kind == "relation":
        lines: list[LineString] = []
        for member in element.get("members", []):
            points = [(float(p["lon"]), float(p["lat"])) for p in member.get("geometry", []) if "lon" in p]
            if len(points) >= 2:
                lines.append(LineString(points))
        if not lines:
            return None
        merged = unary_union(lines)
        polygons = list(polygonize(merged))
        if not polygons:
            return MultiLineString(lines)
        polygons.sort(key=lambda poly: poly.area, reverse=True)
        return MultiPolygon(polygons) if len(polygons) > 1 else polygons[0]
    return None


def go_geometry(geom: Any, proj: LocalProjection) -> Any:
    """Project a shapely geometry from WGS84 to local metres."""
    def transform_coords(coords: Any) -> Any:
        if isinstance(coords, (tuple, list)) and len(coords) >= 2 and isinstance(coords[0], (int, float)):
            return proj.project_point(float(coords[0]), float(coords[1]))
        return [transform_coords(item) for item in coords]

    return shape({"type": geom.geom_type, "coordinates": transform_coords(mapping(geom)["coordinates"])})


def clean_polygon_geometry(geom: Any) -> tuple[Any | None, bool, str]:
    """Validate/repair a geometry and keep only Polygon/MultiPolygon parts."""
    if geom is None or geom.is_empty:
        return None, False, "empty"
    original_valid = bool(geom.is_valid)
    fixed = geom if original_valid else geom.buffer(0)
    if not fixed.is_valid:
        fixed = fixed.buffer(0)
    if fixed.geom_type == "GeometryCollection":
        polygons = [part for part in fixed.geoms if part.geom_type in ("Polygon", "MultiPolygon")]
        if not polygons:
            return None, False, "no_polygon_after_repair"
        fixed = unary_union(polygons)
    if fixed.geom_type not in ("Polygon", "MultiPolygon"):
        return None, not original_valid, "not_polygon"
    if fixed.is_empty or fixed.area <= 0:
        return None, not original_valid, "zero_area"
    return fixed, not original_valid, "repaired" if not original_valid else "valid"


def feature_collection(features: list[dict[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features}


def write_geojson(path: Path, features: list[dict[str, Any]]) -> None:
    write_text_lf(path, json.dumps(feature_collection(features), ensure_ascii=False, separators=(",", ":")) + "\n")


def write_text_lf(path: Path, text: str) -> None:
    """Write UTF-8 text with LF endings on every platform for stable SHA-256 fingerprints."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))


def read_geojson(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def overpass_query(query: str) -> tuple[dict[str, Any], dict[str, Any]]:
    cfg = sources_config()["osm"]
    last_error: Exception | None = None
    attempts = []
    for endpoint in cfg["overpass_endpoints"]:
        for retry in range(int(cfg["max_retries"])):
            started = time.time()
            try:
                response = requests.post(
                    endpoint,
                    data={"data": query},
                    headers={"User-Agent": "Wensan3D-P1/1.0 local geodata pipeline"},
                    timeout=int(cfg["timeout_s"]),
                )
                attempts.append({"endpoint": endpoint, "status": response.status_code, "seconds": round(time.time() - started, 2)})
                if response.status_code in (429, 502, 503, 504):
                    time.sleep(min(30.0, 2.0 ** (retry + 1)))
                    continue
                response.raise_for_status()
                payload = response.json()
                if not isinstance(payload.get("elements"), list):
                    raise RuntimeError("Overpass response has no elements list")
                return payload, {"query": query, "endpoint": endpoint, "attempts": attempts, "retrieved_at": utc_now()}
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                time.sleep(min(20.0, 1.5 ** (retry + 1)))
    raise RuntimeError(f"Overpass failed for query after retries: {last_error}")
