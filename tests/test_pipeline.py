import json
import math
from pathlib import Path

from shapely.geometry import Polygon

from pipeline.common import LocalProjection, area_config, building_height_properties, clean_polygon_geometry, parse_length


def test_projection_roundtrip_and_three_axis():
    proj = LocalProjection(120.085, 30.275)
    lon, lat = 120.104, 30.278
    east, north = proj.project_point(lon, lat)
    back_lon, back_lat = proj.unproject_point(east, north)
    assert abs(back_lon - lon) < 1e-8
    assert abs(back_lat - lat) < 1e-8
    x, y, z = proj.three(lon, lat)
    assert x == east and y == 0 and z == -north
    assert math.isfinite(x) and math.isfinite(z)
    # Rough metre-scale sanity: 0.01 deg longitude at this latitude is about 960 m.
    east2, _ = proj.project_point(lon + 0.01, lat)
    assert 900 < east2 - east < 1050


def test_length_and_height_priority():
    assert parse_length("12 m") == 12.0
    assert parse_length("18.5m") == 18.5
    explicit = building_height_properties({"height": "24m", "building:levels": "7"})
    assert explicit["height_source"] == "source_height"
    assert explicit["height_is_estimated"] is False
    assert explicit["height_m"] == 24
    estimated = building_height_properties({"building:levels": "6"})
    assert estimated["height_source"] == "estimated_from_floors"
    assert estimated["height_is_estimated"] is True
    assert estimated["height_m"] == 18
    unknown = building_height_properties({})
    assert unknown["height_m"] is None
    assert unknown["display_height_m"] == 25
    assert unknown["height_source"] == "unknown"


def test_polygon_repair_and_empty_rejection():
    bowtie = Polygon([(120, 30), (120.001, 30.001), (120.001, 30), (120, 30.001)])
    fixed, repaired, status = clean_polygon_geometry(bowtie)
    assert fixed is not None and repaired is True and status == "repaired"
    assert fixed.is_valid
    empty, repaired2, status2 = clean_polygon_geometry(Polygon())
    assert empty is None and repaired2 is False and status2 == "empty"


def test_geojson_schema_when_outputs_exist():
    root = Path(__file__).resolve().parents[1] / "data" / "processed"
    buildings = root / "buildings.geojson"
    if not buildings.exists():
        return
    doc = json.loads(buildings.read_text(encoding="utf-8"))
    assert doc["type"] == "FeatureCollection"
    ids = set()
    for feature in doc["features"]:
        props = feature["properties"]
        assert props["feature_id"] not in ids
        ids.add(props["feature_id"])
        assert props["source_provider"] == "OpenStreetMap"
        assert props["source_license"] == "ODbL-1.0"
        if props["height_source"] == "unknown":
            assert props["height_m"] is None
            assert "height_m" in props
        coords = feature["geometry"]["coordinates"]
        def check_lonlat(value):
            if isinstance(value, list) and value and isinstance(value[0], (int, float)):
                assert -180 <= value[0] <= 180
                assert -90 <= value[1] <= 90
            else:
                for item in value:
                    check_lonlat(item)
        check_lonlat(coords)


def test_current_route_is_short_fuliyuan_to_dangui_when_outputs_exist():
    root = Path(__file__).resolve().parents[1]
    route_path = root / "data" / "processed" / "route_centerline.geojson"
    if not route_path.exists():
        return
    props = json.loads(route_path.read_text(encoding="utf-8"))["features"][0]["properties"]
    cfg = area_config()["area"]
    assert props["route_status"] == "approved"
    assert props["start_name"] == cfg["start"]["name"] == "富丽苑"
    assert props["end_name"] == cfg["end"]["name"] == "丹桂公寓"
    assert 250 <= props["route_length_m"] <= 350
    assert props["start_snap_distance_m"] <= 1
    assert props["end_snap_distance_m"] <= 1
