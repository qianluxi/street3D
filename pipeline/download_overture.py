"""Download Overture Maps building footprints for comparison with OSM."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

from .common import RAW_DIR, bbox_tuple, sha256_file, sources_config, utc_now


def command_for(exe: str, args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run([exe, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)


def overture_executable() -> str:
    candidate = Path(sys.executable).with_name("overturemaps.exe")
    return str(candidate if candidate.exists() else Path(sys.executable).with_name("overturemaps"))


def download(force: bool = False) -> dict:
    exe = overture_executable()
    raw_dir = RAW_DIR / "overture"
    raw_dir.mkdir(parents=True, exist_ok=True)
    output = raw_dir / "buildings.geojson"
    meta_path = raw_dir / "buildings.meta.json"
    cfg = sources_config()["overture"]
    if output.exists() and meta_path.exists() and not force:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("sha256") == sha256_file(output):
            return {**meta, "cached": True}
    latest = command_for(exe, ["releases", "latest"])
    release = latest.stdout.strip().splitlines()[-1] if latest.returncode == 0 and latest.stdout.strip() else cfg.get("release", "latest")
    bbox = ",".join(str(v) for v in bbox_tuple())
    args = [
        "download",
        f"--bbox={bbox}",
        "-f",
        "geojson",
        "-t",
        cfg["type"],
        "-r",
        release if release != "latest" else "latest",
        "-o",
        str(output),
        "--connect_timeout",
        "60",
        "--request_timeout",
        "300",
    ]
    result = command_for(exe, args)
    record = {
        "provider": cfg["provider"],
        "license": cfg["license"],
        "dataset": "buildings",
        "release": release,
        "bbox": bbox,
        "retrieved_at": utc_now(),
        "command": [exe, *args],
        "returncode": result.returncode,
        "stdout_tail": result.stdout[-2000:],
        "stderr_tail": result.stderr[-2000:],
        "raw_file": str(output.relative_to(RAW_DIR.parent.parent)).replace("\\", "/"),
    }
    if result.returncode != 0 or not output.exists():
        meta_path.write_text(json.dumps({**record, "status": "failed"}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        raise RuntimeError(f"Overture download failed ({result.returncode}): {result.stderr[-1000:]}")
    record.update({"status": "ok", "bytes": output.stat().st_size, "sha256": sha256_file(output)})
    meta_path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return record


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    try:
        print(json.dumps(download(args.force), ensure_ascii=False, indent=2))
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"status": "failed", "error": str(exc)}, ensure_ascii=False, indent=2))
        raise SystemExit(1)


if __name__ == "__main__":
    main()
