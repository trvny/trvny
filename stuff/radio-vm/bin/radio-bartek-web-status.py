#!/usr/bin/env python3
"""Publish now-playing JSON, cover thumbnails and ICY title + cover from radio state."""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import time
import urllib.parse
import urllib.request

ROOT = Path("/srv/radio")
STATE = ROOT / "rotation.json"
CATALOG = ROOT / "catalog.json"
SYNC_STATE = ROOT / "sync-state.json"
COVERS = ROOT / "artwork"
PUBLIC = Path("/var/www/radio-bartek")
OUT = PUBLIC / "api" / "now.json"
PUBLIC_COVERS = PUBLIC / "artwork"
ICECAST = "http://127.0.0.1:8000"
MOUNT = os.environ.get("RADIO_MOUNT", "/radiobartek.mp3")
PUBLIC_URL = os.environ.get("RADIO_PUBLIC_URL", "").rstrip("/")
PASSWORD = os.environ.get("RADIO_SOURCE_PASSWORD", "")
ICY_CHECK_SECONDS = 15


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
        if source.is_file() and (not dest.is_file() or dest.stat().st_mtime_ns < source.stat().st_mtime_ns):
            partial = dest.with_name(dest.name + ".tmp")
            shutil.copyfile(source, partial)
            partial.chmod(0o644)
            partial.replace(dest)
            copied += 1
    return copied


def render(rotation: dict, catalog: list[dict], safe_to_delete: list[str] | None = None) -> dict:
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
        "safeToDelete": safe_to_delete or [],
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }


def icy_fields(song: dict) -> tuple[str, str]:
    title = " - ".join(x for x in (song.get("artist"), song.get("title")) if x)
    # "';" would end the ICY StreamTitle field early.
    title = " ".join(title.split()).replace("';", "\u2019;")
    # Icecast drops the whole update above 4080 bytes; leave room for StreamUrl.
    title = title.encode("utf-8")[:1000].decode("utf-8", "ignore")
    cover = PUBLIC_URL + (song.get("cover") or "/logo.png") if PUBLIC_URL else ""
    return title, cover


def push_icy(song: dict) -> None:
    title, cover = icy_fields(song)
    fields = {"mode": "updinfo", "mount": MOUNT, "charset": "UTF-8", "song": title}
    if cover:
        fields["url"] = cover
    request = urllib.request.Request(ICECAST + "/admin/metadata?" + urllib.parse.urlencode(fields))
    token = base64.b64encode(f"source:{PASSWORD}".encode()).decode()
    request.add_header("Authorization", "Basic " + token)
    with urllib.request.urlopen(request, timeout=5):
        pass


def icy_title() -> str:
    with urllib.request.urlopen(ICECAST + "/status-json.xsl", timeout=5) as response:
        source = json.load(response)["icestats"].get("source") or []
    for item in source if isinstance(source, list) else [source]:
        if str(item.get("listenurl", "")).endswith(MOUNT):
            return str(item.get("title") or "")
    return ""


def publish() -> dict:
    rotation = load(STATE)
    catalog = load(CATALOG).get("tracks") or []
    mirrored = mirror_covers(catalog)
    output = render(rotation, catalog, load(SYNC_STATE).get("safe_to_delete"))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(output, ensure_ascii=False), encoding="utf-8")
    tmp.chmod(0o644)
    tmp.replace(OUT)
    if mirrored:
        print(f"MIRRORED_COVERS={mirrored}", flush=True)
    print(f"NOW_PLAYING={output['song']['title'] if output['song'] else 'unknown'} CATALOG={len(catalog)}", flush=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if args.once:
        publish()
    else:
        last = None
        song = None
        pending = False
        checked = 0.0
        while True:
            try:
                stamp = tuple(path.stat().st_mtime_ns if path.exists() else None
                              for path in (STATE, CATALOG, SYNC_STATE))
                if stamp != last:
                    song = publish()["song"]
                    last = stamp
                    pending = True
                # Icecast forgets the title when it or the source restarts.
                now = time.monotonic()
                if song and not pending and now - checked >= ICY_CHECK_SECONDS:
                    checked = now
                    pending = icy_title() != icy_fields(song)[0]
                if song and pending:
                    push_icy(song)
                    pending = False
                    checked = now
            except Exception as exc:
                print(f"PUBLISH_ERROR={type(exc).__name__} {exc}", flush=True)
            time.sleep(1)
