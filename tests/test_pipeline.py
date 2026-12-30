import json
import hashlib
import math
import shutil
from pathlib import Path

from shapely.geometry import LineString, Point, Polygon, shape

from pipeline.building_height_enrichment import cmab_cache_status
from pipeline.common import (
    LocalProjection,
    PROCESSED_DIR,
    area_config,
    building_height_properties,
    clean_polygon_geometry,
    go_geometry,
    parse_length,
    projection,
    read_geojson,
)
from pipeline.process_data import estimate_road_visual_width, validate_route_geometry
from pipeline.versioning import aoi_identity, current_aoi_status, route_identity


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
    assert validate_route_geometry(json.loads(route_path.read_text(encoding="utf-8"))["features"][0])["valid"] is True


def test_route_geometry_validation_rejects_wrong_endpoint_and_length():
    cfg = area_config()["area"]
    bad = {
        "type": "Feature",
        "properties": {"route_length_m": 302.5},
        "geometry": {"type": "LineString", "coordinates": [[120.10717, 30.27849], [120.11000, 30.27849]]},
    }
    result = validate_route_geometry(bad, cfg)
    assert result["valid"] is False
    assert "route_end_outside_snap_tolerance" in result["errors"]
    assert "recorded_route_length_mismatch" in result["errors"]


def test_road_visual_width_estimator_never_overwrites_measured_width():
    explicit = estimate_road_visual_width({"highway": "residential"}, 7.2, 2)
    assert explicit == (7.2, "explicit_osm_width", "osm_tag")
    lane_based = estimate_road_visual_width({"highway": "secondary"}, None, 3)
    assert lane_based == (10.5, "lanes_x_3.5m", "estimated_rendering_only")
    assert estimate_road_visual_width({"highway": "residential"}, None, None)[0] == 6.0
    assert estimate_road_visual_width({"highway": "service"}, None, None)[0] == 4.0
    assert estimate_road_visual_width({"highway": "cycleway"}, None, None)[0] == 3.0
    assert estimate_road_visual_width({"highway": "footway"}, None, None)[0] == 2.0


def test_version_fingerprints_are_stable_and_geometry_sensitive():
    route = {
        "type": "Feature",
        "properties": {"name": "文三西路", "created_at": "first", "route_status": "approved"},
        "geometry": {"type": "LineString", "coordinates": [[120.107, 30.278], [120.104, 30.278]]},
    }
    route2 = json.loads(json.dumps(route))
    route2["properties"]["created_at"] = "second"
    assert route_identity(route) == route_identity(route2)
    route2["geometry"]["coordinates"][1] = [120.1039, 30.278]
    assert route_identity(route)["route_sha256"] != route_identity(route2)["route_sha256"]
    aoi = {
        "type": "Feature",
        "properties": {"corridor_half_width_m": 180, "endpoint_extension_m": 60, "route_length_m": 302.5, "created_at": "x"},
        "geometry": {"type": "Polygon", "coordinates": [[[120.10, 30.27], [120.11, 30.27], [120.11, 30.28], [120.10, 30.27]]]},
    }
    aoi2 = json.loads(json.dumps(aoi))
    aoi2["properties"]["versioned_at"] = "y"
    assert aoi_identity(aoi) == aoi_identity(aoi2)
    aoi2["properties"]["corridor_half_width_m"] = 200
    assert aoi_identity(aoi)["aoi_sha256"] != aoi_identity(aoi2)["aoi_sha256"]


def test_current_outputs_have_consistent_aoi_trees_roads_and_cmab_cache_when_present():
    if not (PROCESSED_DIR / "aoi.geojson").exists():
        return
    status = current_aoi_status()
    assert status["official_valid"] is True, status["reasons"]
    cache = cmab_cache_status()
    assert cache["ok"] is True, cache["reasons"]
    assert cache["aoi_sha256"] == status["current_aoi_sha256"]
    proj = projection()
    aoi_local = go_geometry(shape(read_geojson(PROCESSED_DIR / "aoi.geojson")["features"][0]["geometry"]), proj)
    for feature in read_geojson(PROCESSED_DIR / "tree_rows.geojson")["features"]:
        local = go_geometry(shape(feature["geometry"]), proj)
        assert local.intersects(aoi_local)
        assert local.difference(aoi_local.buffer(0.01)).length < 0.05
    for feature in read_geojson(PROCESSED_DIR / "roads.geojson")["features"]:
        props = feature["properties"]
        if props["width_is_estimated"]:
            assert props["width_m"] is None
            assert props["visual_width_m"] > 0
            assert props["width_source"] == "estimated_rendering_only"


def test_build_aoi_archives_old_official_aoi_when_route_is_not_approved(tmp_path, monkeypatch):
    import pipeline.run_pipeline as run_pipeline_module

    processed = tmp_path / "processed"
    processed.mkdir()
    data_dir = tmp_path / "data"
    route = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"feature_id": "route_test", "route_status": "needs_manual_review"},
                "geometry": {"type": "LineString", "coordinates": [[120.107, 30.278], [120.104, 30.278]]},
            }
        ],
    }
    (processed / "route_centerline.geojson").write_text(json.dumps(route), encoding="utf-8")
    old_aoi = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"feature_id": "old"}, "geometry": {"type": "Polygon", "coordinates": []}}]}
    (processed / "aoi.geojson").write_text(json.dumps(old_aoi), encoding="utf-8")
    monkeypatch.setattr(run_pipeline_module, "PROCESSED_DIR", processed)
    monkeypatch.setattr(run_pipeline_module, "DATA_DIR", data_dir)
    monkeypatch.setattr(
        run_pipeline_module,
        "current_aoi_status",
        lambda: {"official_aoi_version_id": "aoi-old", "official_aoi_sha256": "old-sha"},
    )
    result = run_pipeline_module.build_aoi()
    assert result["status"] == "blocked"
    assert not (processed / "aoi.geojson").exists()
    archived = data_dir / "history" / "aoi" / "aoi-old" / "aoi.geojson"
    assert archived.exists()
    assert (data_dir / "history" / "aoi" / "index.json").exists()


def test_cmab_cache_fingerprint_detects_aoi_change(tmp_path, monkeypatch):
    import pipeline.building_height_enrichment as enrichment_module

    processed = tmp_path / "processed"
    metadata = tmp_path / "metadata"
    processed.mkdir()
    metadata.mkdir()
    subset = processed / "cmab_hangzhou_aoi.geojson"
    subset.write_text('{"type":"FeatureCollection","features":[]}\n', encoding="utf-8")
    subset_hash = hashlib.sha256(subset.read_bytes()).hexdigest()
    source = {
        "dataset_version": "V5",
        "aoi_sha256": "aoi-v1",
        "aoi_route_id": "route-v1",
        "filtered_geojson_sha256": subset_hash,
    }
    (metadata / "cmab_source.json").write_text(json.dumps(source), encoding="utf-8")
    monkeypatch.setattr(enrichment_module, "PROCESSED_DIR", processed)
    monkeypatch.setattr(enrichment_module, "METADATA_DIR", metadata)
    monkeypatch.setattr(
        enrichment_module,
        "current_aoi_status",
        lambda: {"official_valid": True, "current_aoi_sha256": "aoi-v1", "aoi_route_id": "route-v1", "current_aoi_version_id": "aoi-1"},
    )
    assert enrichment_module.cmab_cache_status()["ok"] is True
    monkeypatch.setattr(
        enrichment_module,
        "current_aoi_status",
        lambda: {"official_valid": True, "current_aoi_sha256": "aoi-v2", "aoi_route_id": "route-v2", "current_aoi_version_id": "aoi-2"},
    )
    changed = enrichment_module.cmab_cache_status()
    assert changed["ok"] is False
    assert "aoi_sha256_mismatch" in changed["reasons"]
    assert "aoi_route_id_mismatch" in changed["reasons"]


def test_validate_rejects_enriched_with_stale_fingerprint(tmp_path, monkeypatch):
    import pipeline.validate as validate_module

    processed = tmp_path / "processed"
    metadata = tmp_path / "metadata"
    reports = tmp_path / "reports"
    web_data = tmp_path / "web" / "data"
    raw = tmp_path / "raw"
    config = tmp_path / "config"
    for directory in (processed, metadata, reports, web_data, raw, config, tmp_path / "data" / "review"):
        directory.mkdir(parents=True, exist_ok=True)
    real_root = Path(__file__).resolve().parents[1]
    shutil.copy2(real_root / "config" / "render.yaml", config / "render.yaml")
    feature_base = {
        "type": "Feature",
        "properties": {
            "feature_id": "test_building",
            "source_provider": "OpenStreetMap",
            "height_source": "unknown",
            "height_m": None,
            "display_height_m": 25.0,
            "data_quality": "C",
            "area_m2": 100.0,
        },
        "geometry": {"type": "Polygon", "coordinates": [[[120.104, 30.278], [120.1041, 30.278], [120.1041, 30.2781], [120.104, 30.278]]]},
    }
    enriched_feature = json.loads(json.dumps(feature_base))
    enriched_feature["properties"].update({"height_source": "CMAB", "height_m": 12.0, "display_height_m": 12.0, "data_quality": "B"})
    for path, features in [
        (processed / "buildings.geojson", [feature_base]),
        (processed / "buildings_enriched.geojson", [enriched_feature]),
        (processed / "cmab_hangzhou_aoi.geojson", []),
        (processed / "roads.geojson", []),
        (processed / "green_areas.geojson", []),
        (processed / "trees.geojson", []),
        (processed / "tree_rows.geojson", []),
        (processed / "aoi_draft.geojson", []),
        (processed / "aoi.geojson", []),
    ]:
        path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    (processed / "route_centerline.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"route_status": "approved", "route_length_m": 302.5}, "geometry": {"type": "LineString", "coordinates": [[120.107, 30.278], [120.104, 30.278]]}}]}),
        encoding="utf-8",
    )
    (metadata / "processing_stats.json").write_text(json.dumps({"buildings": {"repaired": 0, "issues": [], "rejected_invalid": 0}}), encoding="utf-8")
    (reports / "building_comparison.json").write_text(json.dumps({"status": "ok", "possible_duplicate_count": 0}), encoding="utf-8")
    (reports / "building_height_enrichment.json").write_text(
        json.dumps(
            {
                "generated_at": "2026-01-01T00:00:00+00:00",
                "enrichment_status": "success",
                "base_buildings_sha256": "deliberately-stale",
                "cmab_subset_sha256": "stale",
                "cmab_source_sha256": "stale",
                "aoi_sha256": "aoi-test",
                "enriched_sha256": "stale",
                "enriched_feature_count": 1,
                "counts": {"auto_accepted": 1, "manual_review": 0, "conflicts": 0},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(validate_module, "PROCESSED_DIR", processed)
    monkeypatch.setattr(validate_module, "METADATA_DIR", metadata)
    monkeypatch.setattr(validate_module, "REPORTS_DIR", reports)
    monkeypatch.setattr(validate_module, "WEB_DATA_DIR", web_data)
    monkeypatch.setattr(validate_module, "RAW_DIR", raw)
    monkeypatch.setattr(validate_module, "CONFIG_DIR", config)
    monkeypatch.setattr(validate_module, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(validate_module, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(
        validate_module,
        "current_aoi_status",
        lambda: {
            "official_valid": True,
            "reasons": [],
            "current_aoi_sha256": "aoi-test",
            "route_sha256": "route-test",
            "aoi_route_id": "route-test",
            "current_aoi_version_id": "aoi-test",
        },
    )
    report = validate_module.validate()
    assert report["buildings_layer"] == "buildings"
    assert "base_buildings_sha256_mismatch" in report["enriched_data"]["rejection_reasons"]
    assert any("版本指纹校验" in issue for issue in report["issues"])
    assert report["height"]["cmab_ml_estimated"] == 0
