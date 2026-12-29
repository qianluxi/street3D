"""Download raw OpenStreetMap layers for the Wensan corridor."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from .common import METADATA_DIR, RAW_DIR, bounds_tuple, sha256_file, sources_config, utc_now, overpass_query


def build_query(selectors: list[str], bbox: tuple[float, float, float, float]) -> str:
    south, west, north, east = bbox
    clauses = "\n".join(f"  {selector}({south},{west},{north},{east});" for selector in selectors)
    return f"[out:json][timeout:180];\n(\n{clauses}\n);\nout body geom;"


def download_layer(layer: str, force: bool = False) -> dict[str, Any]:
    cfg = sources_config()["osm"]
    raw_dir = RAW_DIR / "osm"
    raw_dir.mkdir(parents=True, exist_ok=True)
    raw_path = raw_dir / f"{layer}.json"
    meta_path = raw_dir / f"{layer}.meta.json"
    query = build_query(cfg["layers"][layer], bounds_tuple())
    if raw_path.exists() and meta_path.exists() and not force:
        existing = json.loads(meta_path.read_text(encoding="utf-8"))
        if existing.get("sha256") == sha256_file(raw_path):
            return {"layer": layer, "cached": True, "sha256": existing["sha256"], "elements": existing.get("elements")}
    payload, metadata = overpass_query(query)
    raw_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    digest = sha256_file(raw_path)
    record = {
        **metadata,
        "layer": layer,
        "provider": cfg["provider"],
        "license": cfg["license"],
        "source_url": "https://www.openstreetmap.org/",
        "raw_file": str(raw_path.relative_to(RAW_DIR.parent.parent)).replace("\\", "/"),
        "sha256": digest,
        "elements": len(payload.get("elements", [])),
        "bytes": raw_path.stat().st_size,
    }
    meta_path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"layer": layer, "cached": False, "sha256": digest, "elements": record["elements"], "bytes": record["bytes"]}


def download_all(force: bool = False) -> list[dict[str, Any]]:
    cfg = sources_config()["osm"]
    results = []
    for layer in cfg["layers"]:
        results.append(download_layer(layer, force=force))
    manifest_path = METADATA_DIR / "osm_downloads.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps({"updated_at": utc_now(), "layers": results}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return results


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--layer", choices=["buildings", "roads", "green", "trees"])
    args = ap.parse_args()
    if args.layer:
        print(json.dumps(download_layer(args.layer, args.force), ensure_ascii=False, indent=2))
    else:
        print(json.dumps(download_all(args.force), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
