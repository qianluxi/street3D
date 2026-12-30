import csv
import json
from collections import Counter
from pathlib import Path

import pytest

from pipeline import building_height_enrichment as enrichment
from pipeline.common import projection, read_geojson, sha256_file, write_geojson
from pipeline.versioning import current_aoi_status


def _wgs_rect(xmin: float, ymin: float, xmax: float, ymax: float) -> dict:
    proj = projection()
    ring = [
        proj.unproject_point(xmin, ymin),
        proj.unproject_point(xmax, ymin),
        proj.unproject_point(xmax, ymax),
        proj.unproject_point(xmin, ymax),
        proj.unproject_point(xmin, ymin),
    ]
    return {"type": "Polygon", "coordinates": [ring]}


def _osm_feature(feature_id: str, rect: tuple[float, float, float, float], **props) -> dict:
    return {
        "type": "Feature",
        "properties": {
            "feature_id": feature_id,
            "source_id": feature_id,
            "height_m": None,
            "display_height_m": 25.0,
            "height_source": "unknown",
            "data_quality": "C",
            "verification_status": "unverified",
            **props,
        },
        "geometry": _wgs_rect(*rect),
    }


def _cmab_feature(cmab_id: str, rect: tuple[float, float, float, float], height: float) -> dict:
    return {
        "type": "Feature",
        "properties": {
            "cmab_id": cmab_id,
            "height_m": height,
            "function": "Residence",
            "age": "2010",
            "source_provider": enrichment.CMAB_PROVIDER,
            "source_license": enrichment.CMAB_LICENSE,
        },
        "geometry": _wgs_rect(*rect),
    }


@pytest.fixture
def isolated_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    processed = tmp_path / "processed"
    reports = tmp_path / "reports"
    processed.mkdir()
    reports.mkdir()
    monkeypatch.setattr(enrichment, "PROCESSED_DIR", processed)
    monkeypatch.setattr(enrichment, "REPORTS_DIR", reports)
    monkeypatch.setattr(enrichment, "SUPPLEMENT_REGISTRY", tmp_path / "no_supplements.csv")
    monkeypatch.setattr(enrichment, "cmab_cache_status", lambda: {"ok": True, "reasons": []})
    monkeypatch.setattr(
        enrichment,
        "current_aoi_status",
        lambda: {
            "current_aoi_sha256": "test-aoi-sha256",
            "aoi_route_id": "route-test",
            "current_aoi_version_id": "aoi-test",
        },
    )
    return tmp_path


def test_enrichment_provenance_one_to_one_and_priority(isolated_workspace: Path):
    processed = isolated_workspace / "processed"
    reports = isolated_workspace / "reports"
    osm_features = [
        _osm_feature("osm_auto", (0, 0, 10, 10)),
        # Two OSM footprints compete for one CMAB footprint: only one may be assigned.
        _osm_feature("osm_conflict_winner", (30, 0, 40, 10)),
        _osm_feature("osm_conflict_loser", (30, 0, 40, 10)),
        _osm_feature("osm_review", (60, 0, 70, 10)),
        _osm_feature(
            "osm_explicit",
            (90, 0, 100, 10),
            height_m=30.0,
            display_height_m=30.0,
            height_source="source_height",
            data_quality="A",
        ),
        _osm_feature(
            "osm_floors",
            (120, 0, 130, 10),
            height_m=18.0,
            display_height_m=18.0,
            height_source="estimated_from_floors",
            height_is_estimated=True,
            data_quality="B",
        ),
        _osm_feature(
            "osm_repaired",
            (150, 0, 160, 10),
            data_quality="D",
            geometry_repaired=True,
        ),
    ]
    cmab_features = [
        _cmab_feature("cmab_auto", (0, 0, 10, 10), 18.5),
        _cmab_feature("cmab_conflict", (30, 0, 40, 10), 20.0),
        # Shifted by 3 m: IoU 7/13 = 0.538, eligible only for manual review.
        _cmab_feature("cmab_review", (63, 0, 73, 10), 22.5),
        _cmab_feature("cmab_explicit", (90, 0, 100, 10), 25.0),
        _cmab_feature("cmab_floors", (120, 0, 130, 10), 12.0),
        _cmab_feature("cmab_repaired", (150, 0, 160, 10), 16.0),
    ]
    osm_path = processed / "buildings.geojson"
    cmab_path = processed / "cmab_hangzhou_aoi.geojson"
    write_geojson(osm_path, osm_features)
    write_geojson(cmab_path, cmab_features)
    original_osm = osm_path.read_bytes()
    original_cmab = cmab_path.read_bytes()

    report = enrichment.enrich_heights(shift=(0.0, 0.0))

    assert report["counts"] == {
        "osm_buildings": 7,
        "cmab_aoi_features": 6,
        "candidate_pairs": 7,
        "auto_accepted": 5,
        "manual_review": 1,
        "unmatched_osm": 1,
        "identity_reviewed_supplemental_footprints_added": 0,
        "enriched_output_buildings": 7,
        "conflicts": 1,
        "auto_conflicts": 1,
        "review_conflicts": 0,
        "review_candidates_blocked_by_auto_assignment": 0,
    }
    assert report["coverage"] == {"auto_ratio": 0.7143, "auto_plus_review_ratio": 0.8571}
    assert report["assigned_height_summary_m"] == {"min": 12.0, "max": 25.0, "mean": 18.3, "median": 18.5}

    # Enrichment is an additive output; the P1 base and raw CMAB subset stay byte-identical.
    assert osm_path.read_bytes() == original_osm
    assert cmab_path.read_bytes() == original_cmab
    enriched = {
        feature["properties"]["feature_id"]: feature
        for feature in read_geojson(processed / "buildings_enriched.geojson")["features"]
    }

    auto = enriched["osm_auto"]["properties"]
    assert auto["height_m"] == 18.5
    assert auto["display_height_m"] == 18.5
    assert auto["height_source"] == "CMAB"
    assert auto["height_method"] == "ml_estimated"
    assert auto["height_is_estimated"] is True
    assert auto["height_confidence"] == "B"
    assert auto["height_reference_year"] == 2025
    assert auto["height_source_id"] == "cmab_auto"
    assert auto["height_license"] == "CC-BY-4.0"
    assert auto["verification_status"] == "unverified"
    assert auto["match_iou"] == pytest.approx(1.0, abs=1e-6)
    assert auto["match_centre_distance_m"] == pytest.approx(0.0, abs=1e-6)
    assert auto["match_area_ratio"] == pytest.approx(1.0, abs=1e-6)
    assert auto["cmab_height_applied"] is True
    assert auto["height_provenance"]["doi"] == enrichment.CMAB_DOI
    assert auto["height_provenance"]["previous"]["height_source"] == "unknown"

    explicit = enriched["osm_explicit"]["properties"]
    assert explicit["height_m"] == 30.0
    assert explicit["height_source"] == "source_height"
    assert explicit["cmab_match_status"] == "auto_accept"
    assert explicit["cmab_height_applied"] is False
    assert explicit["data_quality"] == "A"

    floors = enriched["osm_floors"]["properties"]
    assert floors["height_m"] == 12.0
    assert floors["height_source"] == "CMAB"
    assert floors["height_provenance"]["previous"]["height_source"] == "estimated_from_floors"

    repaired = enriched["osm_repaired"]["properties"]
    assert repaired["height_m"] == 16.0
    assert repaired["height_source"] == "CMAB"
    assert repaired["height_confidence"] == "B"
    assert repaired["data_quality"] == "D"  # Geometry repair flag is preserved.

    review = enriched["osm_review"]["properties"]
    assert review["cmab_match_status"] == "manual_review"
    assert review["height_m"] is None
    assert review["height_source"] == "unknown"
    assert review["cmab_review_candidate"]["cmab_id"] == "cmab_review"
    assert review["cmab_review_candidate"]["height_m"] == 22.5
    assert review["cmab_review_candidate"]["iou"] == pytest.approx(7 / 13, abs=1e-4)

    loser = enriched["osm_conflict_loser"]["properties"]
    assert loser["height_m"] is None
    assert loser["cmab_match_status"] == "unmatched"
    assert report["conflicts"][0]["osm_id"] == "osm_conflict_loser"

    with (reports / "building_height_matches.csv").open(encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert Counter(row["match_status"] for row in rows) == {
        "auto_accept": 5,
        "manual_review": 1,
        "conflict_or_blocked": 1,
    }
    assert sum(row["assigned"] == "True" for row in rows) == 5
    assert sum(row["review"] == "True" for row in rows) == 1


def test_grid_search_returns_signed_translation_and_preserves_inputs():
    proj = projection()
    from shapely.geometry import shape

    osm = shape(_wgs_rect(100, 100, 110, 110))
    raw_cmab = shape(_wgs_rect(100, 108, 110, 118))
    # Project the same way enrich_heights does before calling the grid search.
    from pipeline.common import go_geometry

    dx, dy, summary = enrichment._grid_search_shift([go_geometry(osm, proj)], [go_geometry(raw_cmab, proj)])
    assert (dx, dy) == (0.0, -8.0)  # Raw CMAB is 8 m north; matching must translate it south.
    assert summary["chosen"] == {"dx_m": 0.0, "dy_m": -8.0}
    assert summary["best_auto"] == 1
    assert summary["grid_step_m"] == 1.0


def test_current_enriched_dataset_schema_when_present():
    root = Path(__file__).resolve().parents[1]
    processed = root / "data" / "processed"
    base_path = processed / "buildings.geojson"
    enriched_path = processed / "buildings_enriched.geojson"
    if not enriched_path.exists():
        return
    base = read_geojson(base_path)["features"]
    enriched = read_geojson(enriched_path)["features"]
    base_by_id = {f["properties"]["feature_id"]: f["properties"] for f in base}
    enriched_by_id = {f["properties"]["feature_id"]: f for f in enriched}
    assert set(base_by_id).issubset(enriched_by_id)
    for feature_id, original in base_by_id.items():
        assert enriched_by_id[feature_id]["geometry"] == next(
            f["geometry"] for f in base if f["properties"]["feature_id"] == feature_id
        )

    supplemental = [
        feature for feature_id, feature in enriched_by_id.items() if feature_id not in base_by_id
    ]
    for feature in supplemental:
        props = feature["properties"]
        assert props["is_supplemental"] is True
        assert props["height_source"] == "CMAB"
        assert props["geometry_source"].startswith("CMAB")
        assert props["height_license"] == "CC-BY-4.0"
        assert props["reference_review"]["baidu_geometry_or_height_extracted"] is False
        if props["geometry_is_approximate"]:
            assert props["verification_status"] == "label_reviewed_geometry_approximate"
            assert props["height_confidence"] == "C"
            assert props["height_method"] == "ml_estimated_fragment_composite_area_weighted"
            assert props["data_quality"] == "D"
            assert props["height_provenance"]["composite"]["method"] == "convex_hull + area_weighted_height"
        else:
            assert props["verification_status"] == "label_reviewed_geometry_unverified"
            assert props["height_confidence"] == "B"

    cmab_count = 0
    for feature in enriched:
        props = feature["properties"]
        is_supplemental = props.get("is_supplemental") is True
        original = None if is_supplemental else base_by_id[props["feature_id"]]
        if original is not None:
            assert original.get("height_source") != "CMAB"
        if props["height_source"] == "CMAB":
            cmab_count += 1
            if not props.get("geometry_is_approximate"):
                assert props["height_method"] == "ml_estimated"
            assert props["height_is_estimated"] is True
            assert props["height_license"] == "CC-BY-4.0"
            assert props["display_height_m"] == props["height_m"]
            if not is_supplemental:
                assert props["height_confidence"] == "B"
                assert props["verification_status"] == "unverified"
                assert props["cmab_match_status"] == "auto_accept"
                assert props["match_iou"] >= 0.65
                assert props["match_centre_distance_m"] <= 5.0
        else:
            # Only accepted CMAB matches may replace a height; review candidates never do.
            assert not is_supplemental
            assert props["height_m"] == original["height_m"]
            assert props["height_source"] == original["height_source"]

    report = json.loads((root / "reports" / "building_height_enrichment.json").read_text(encoding="utf-8"))
    assert report["counts"]["osm_buildings"] == len(base)
    assert report["counts"]["identity_reviewed_supplemental_footprints_added"] == len(supplemental)
    assert report["counts"]["auto_accepted"] + len(supplemental) == cmab_count
    assert report["counts"]["enriched_output_buildings"] == len(enriched)
    assert report["counts"]["auto_conflicts"] == 0
    assert report["license"] == "CC-BY-4.0"
    assert report["enrichment_status"] == "success"
    assert report["base_buildings_sha256"] == sha256_file(base_path)
    assert report["cmab_subset_sha256"] == sha256_file(processed / "cmab_hangzhou_aoi.geojson")
    assert report["enriched_sha256"] == sha256_file(enriched_path)
    aoi_status = current_aoi_status()
    assert aoi_status["official_valid"] is True
    assert report["aoi_sha256"] == aoi_status["current_aoi_sha256"]
    assert report["aoi_route_id"] == aoi_status["aoi_route_id"]
    assert report["enriched_feature_count"] == len(enriched)
    if supplemental:
        assert {f["properties"]["name"] for f in supplemental} == {
            "金都新城23幢",
            "金都新城25幢",
            "金都新城27幢",
            "金都新城29幢",
            "金都新城30幢",
            "金都新城31幢",
        }
