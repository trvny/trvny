#!/usr/bin/env python3
"""Publish safe now-playing JSON and ID3 cover thumbnails from radio state."""
from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path
import shutil
import time

ROOT = Path("/srv/radio")
STATE = ROOT / "rotation.json"
CATALOG = ROOT / "catalog.json"
COVERS = ROOT / "artwork"
PUBLIC = Path("/var/www/travny-radio")
OUT = PUBLIC / "api" / "now.json"
PUBLIC_COVERS = PUBLIC / "artwork"


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def mirror_covers(tracks: list[dict]) -> int:
    copied = 0
    PUBLIC_COVERS.mkdir(parents=True, exist_ok=True)
    for item in tracks:
        cover = item.get("artwork")
        if not isinstance(cover, str):
            continue
        name = Path(cover).name
        if name != cover.split("/")[-1] or not name.endswith((".jpg", ".png")):
            continue
        source = COVERS / name
        dest = PUBLIC_COVERS / name
        if source.is_file() and not dest.is_file():
            shutil.copyfile(source, dest)
            dest.chmod(0o644)
            copied += 1
    return copied


def render(rotation: dict, catalog: list[dict]) -> dict:
    entries = {entry.get("file"): entry for entry in catalog}
    current = rotation.get("current_file")
    meta = entries.get(current, {})
    order = rotation.get("order") or []
    index = int(rotation.get("current_index") or 0)
    next_files = order[index:index + 3] if index > 0 else []
    def info(name: str | None) -> dict | None:
        if not name:
            return None
        data = entries.get(name, {})
        return {
            "title": data.get("title") or Path(name).stem,
            "artist": data.get("artist") or "",
            "album": data.get("album") or "",
            "cover": "/" + data["artwork"] if data.get("artwork") else None,
            "duration": data.get("duration"),
        }

    song = info(current)
    if song:
        song["startedAt"] = rotation.get("track_started_at")
    return {
        "live": song is not None,
        "song": song,
        "next": [info(name) for name in next_files],
        "cycle": int(rotation.get("cycle") or 0),
        "position": index,
        "cycleSize": len(order),
        "librarySize": len(catalog),
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }


def publish() -> None:
    rotation = load(STATE)
    catalog = load(CATALOG).get("tracks") or []
    mirrored = mirror_covers(catalog)
    output = render(rotation, catalog)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(output, ensure_ascii=False), encoding="utf-8")
    tmp.chmod(0o644)
    tmp.replace(OUT)
    if mirrored:
        print(f"MIRRORED_COVERS={mirrored}", flush=True)
    print(f"NOW_PLAYING={output['song']['title'] if output['song'] else 'unknown'} CATALOG={len(catalog)}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if args.once:
        publish()
    else:
        last = (None, None)
        while True:
            try:
                stamp = (STATE.stat().st_mtime_ns if STATE.exists() else None,
                         CATALOG.stat().st_mtime_ns if CATALOG.exists() else None)
                if stamp != last:
                    publish()
                    last = stamp
            except Exception as exc:
                print(f"PUBLISH_ERROR={type(exc).__name__} {exc}", flush=True)
            time.sleep(3)
