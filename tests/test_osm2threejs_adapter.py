import json
from pathlib import Path

from pipeline.common import PROCESSED_DIR
from pipeline.osm2threejs_adapter import prepare_osm2threejs_input, run_osm2threejs_experiment


def _feature(feature_id: str, height: float | None, display: float = 25.0) -> dict:
    return {
        "type": "Feature",
        "properties": {
            "feature_id": feature_id,
            "building_type": "apartments",
            "height_m": height,
            "display_height_m": display,
            "height_source": "CMAB" if height is not None else "unknown",
            "height_confidence": "B" if height is not None else None,
            "roof_shape": "gabled" if height is not None else None,
        },
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[120.1, 30.27], [120.1001, 30.27], [120.1001, 30.2701], [120.1, 30.2701], [120.1, 30.27]]],
        },
    }


def test_adapter_excludes_unknown_heights_by_default():
    payload, meta = prepare_osm2threejs_input({"type": "FeatureCollection", "features": [_feature("known", 12.5), _feature("unknown", None)]})
    assert len(payload["features"]) == 1
    props = payload["features"][0]["properties"]
    assert props["height"] == "12.50"
    assert props["roof:shape"] == "gabled"
    assert props["wensan:height_is_real"] is True
    assert props["wensan:height_status"] == "cmab_ml_estimated"
    assert meta["known_height_features_included"] == 1
    assert meta["unknown_height_features_excluded"] == 1
    assert meta["excluded_unknown_feature_ids"] == ["unknown"]


def test_adapter_unknown_preview_is_explicitly_non_authoritative():
    payload, meta = prepare_osm2threejs_input(
        {"type": "FeatureCollection", "features": [_feature("unknown", None, display=25.0)]},
        include_unknown_preview=True,
    )
    props = payload["features"][0]["properties"]
    assert props["height"] == "25.00"
    assert props["wensan:height_is_real"] is False
    assert props["wensan:height_status"] == "visualization_only_preview_not_real"
    assert meta["unknown_preview_proxies_included"] == 1


def test_current_osm2threejs_conversion_preserves_known_heights(tmp_path: Path):
    if not (PROCESSED_DIR / "buildings_enriched.geojson").exists():
        return
    report = run_osm2threejs_experiment(tmp_path)
    assert report["status"] == "ok", json.dumps(report["conversion"], ensure_ascii=False)
    assert report["library"]["installed_version"] == "0.13.0"
    assert report["library"]["license"] == "MIT"
    assert report["input"]["source_features"] == 105
    assert report["input"]["known_height_features_included"] == 46
    assert report["input"]["unknown_height_features_excluded"] == 59
    assert report["input"]["unknown_preview_proxies_included"] == 0
    assert report["conversion"]["height_mismatches"] == []
    assert report["conversion"]["unexpected_buildings_without_wensan_feature_id"] == 0
    assert report["conversion"]["unique_source_features"] == 46
    assert report["conversion"]["height_parts_matched_exactly"] == report["conversion"]["building_parts"]
    assert Path(tmp_path / "osm2threejs_buildings.glb").read_bytes()[:4] == b"glTF"
    assert "osm2threejs" in Path(tmp_path / "osm2threejs_preview.html").read_text(encoding="utf-8").lower()
