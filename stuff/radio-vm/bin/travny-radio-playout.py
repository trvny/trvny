#!/usr/bin/env python3
"""TRAVNY Radio AutoDJ: shuffled MP3 passthrough via ezstream/libshout."""
from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import xml.etree.ElementTree as ET

HOME = Path(os.environ.get("RADIO_ROOT", "/srv/radio"))
MUSIC = HOME / "music"
STATE = Path(os.environ.get("RADIO_STATE_PATH", str(HOME / "rotation.json")))
CATALOG = HOME / "catalog.json"
RANDOM = random.SystemRandom()
ENGINE = "ezstream-mp3-direct"


def log(message: str) -> None:
    print(dt.datetime.now(dt.timezone.utc).isoformat(), message, file=sys.stderr, flush=True)


def tracks_in_library(music: Path = MUSIC) -> list[Path]:
    if not music.exists():
        return []
    return sorted(
        (p for p in music.iterdir()
         if p.is_file() and p.suffix.lower() == ".mp3" and p.stat().st_size > 100_000),
        key=lambda p: p.name.casefold(),
    )


def choose_cycle(tracks: list[Path], previous_last: Path | None,
                 previous_order: list[Path] | None) -> list[Path]:
    if len(tracks) < 2:
        return tracks[:]
    for _ in range(100):
        order = tracks[:]
        RANDOM.shuffle(order)
        if order[0] != previous_last and order != previous_order:
            return order
    order = tracks[:]
    RANDOM.shuffle(order)
    if order[0] == previous_last:
        i = next(i for i in range(1, len(order)) if order[i] != previous_last)
        order[0], order[i] = order[i], order[0]
    return order


def refresh_cycle(order: list[Path], done: int,
                  tracks: list[Path]) -> tuple[list[Path], int, int]:
    live = set(tracks)
    pending = [p for p in order[done:] if p in live]
    removed = len(order) - done - len(pending)
    added = [p for p in tracks if p not in order]
    RANDOM.shuffle(added)
    for track in added:
        pending.insert(RANDOM.randrange(len(pending) + 1), track)
    return order[:done] + pending, len(added), removed


def write_state(state: dict) -> None:
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(STATE)


def read_state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def next_track() -> int:
    songs = tracks_in_library()
    if not songs:
        log("EMPTY_LIBRARY: no MP3 to play")
        return 1
    state = read_state()
    if state.get("engine") != ENGINE:
        state = {}
    cycle = int(state.get("cycle", 0))
    order = [MUSIC / name for name in state.get("order", [])]
    done = max(0, min(int(state.get("current_index", 0)), len(order)))
    if order:
        order, added, removed = refresh_cycle(order, done, songs)
        if added or removed:
            log(f"LIBRARY_CHANGED added={added} removed={removed}")
    if not order or done >= len(order):
        previous_last = MUSIC / state["current_file"] if state.get("current_file") else None
        order = choose_cycle(songs, previous_last, order)
        done = 0
        cycle += 1
        log(f"CYCLE_START={cycle} TRACKS={len(order)}")
    song = order[done]
    state = {
        "engine": ENGINE,
        "cycle": cycle,
        "started_at": state.get("started_at") if done else dt.datetime.now(dt.timezone.utc).isoformat(),
        "library_size": len(songs),
        "order": [path.name for path in order],
        "current_index": done + 1,
        "current_file": song.name,
        "track_started_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    write_state(state)
    print(song, flush=True)
    log(f"PLAY={cycle}:{done + 1}/{len(order)} {song.name}")
    return 0


def metadata() -> int:
    state = read_state()
    name = state.get("current_file", "")
    entry = {}
    try:
        tracks = json.loads(CATALOG.read_text(encoding="utf-8")).get("tracks", [])
        entry = next((track for track in tracks if track.get("file") == name), {})
    except (OSError, ValueError):
        pass
    artist = str(entry.get("artist") or "").strip()
    title = str(entry.get("title") or Path(name).stem).strip()
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    if arg == "artist":
        result = artist
    elif arg == "title":
        result = title
    elif arg:
        result = ""
    else:
        result = " - ".join(x for x in (artist, title) if x)
    print(" ".join(result.replace("\n", " ").split()), flush=True)
    return 0


def config_tree(password: str, mount: str) -> ET.Element:
    root = ET.Element("ezstream")
    servers = ET.SubElement(root, "servers")
    server = ET.SubElement(servers, "server")
    for key, value in {
        "name": "default", "protocol": "HTTP", "hostname": "127.0.0.1",
        "port": "8000", "user": "source", "password": password, "tls": "None",
        "reconnect_attempts": "0",
    }.items():
        ET.SubElement(server, key).text = value
    streams = ET.SubElement(root, "streams")
    stream = ET.SubElement(streams, "stream")
    for key, value in {
        "name": "default", "server": "default", "intake": "default",
        "mountpoint": mount, "format": "MP3", "public": "0",
        "stream_name": "TRAVNY Radio",
        "stream_description": "Original MP3 passthrough AutoDJ",
    }.items():
        ET.SubElement(stream, key).text = value
    intakes = ET.SubElement(root, "intakes")
    intake = ET.SubElement(intakes, "intake")
    for key, value in {
        "name": "default", "type": "program",
        "filename": "/usr/local/bin/travny-radio-next", "stream_once": "0",
    }.items():
        ET.SubElement(intake, key).text = value
    meta = ET.SubElement(root, "metadata")
    ET.SubElement(meta, "program").text = "/usr/local/bin/travny-radio-metadata"
    ET.SubElement(meta, "format_str").text = "@s@"
    ET.SubElement(meta, "normalize_strings").text = "1"
    return root


def run_stream() -> int:
    password = os.environ["RADIO_SOURCE_PASSWORD"]
    mount = os.environ.get("RADIO_MOUNT", "/radio.mp3")
    if not mount.startswith("/") or not mount.endswith(".mp3"):
        raise ValueError("Invalid radio mount")
    directory = Path(os.environ.get("RADIO_RUNTIME_DIR", str(HOME / ".ezstream")))
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory.chmod(0o700)
    config = directory / "ezstream.xml"
    fd = os.open(config, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(ET.tostring(config_tree(password, mount), encoding="utf-8",
                                     xml_declaration=True))
        log(f"STREAM_START mount={mount} backend=ezstream codec_copy=true")
        return subprocess.call(["/usr/bin/ezstream", "-c", str(config)], stdin=subprocess.DEVNULL)
    finally:
        config.unlink(missing_ok=True)


def self_test() -> int:
    paths = [Path(f"track-{i}.mp3") for i in range(15)]
    old_last = None
    old_order = None
    for _ in range(40):
        order = choose_cycle(paths, old_last, old_order)
        assert len(order) == len(paths) and set(order) == set(paths)
        assert old_last is None or order[0] != old_last
        old_last, old_order = order[-1], order
    live = [paths[0], paths[2], paths[4], Path("new.mp3")]
    new_order, added, removed = refresh_cycle(paths[:5], 1, live)
    assert (added, removed) == (1, 2)
    assert new_order[0] == paths[0]
    assert set(new_order[1:]) == set(live) - {paths[0]}
    assert refresh_cycle(new_order, 1, live) == (new_order, 0, 0)
    xml = ET.tostring(config_tree("a&b<c", "/test.mp3"))
    assert b"a&amp;b&lt;c" in xml
    assert b"ezstream" in xml
    print("SELF_TEST_OK cycles=40 dynamic_queue=true xml_escaping=true passthrough=true")
    return 0


if __name__ == "__main__":
    command = Path(sys.argv[0]).name
    if "--self-test" in sys.argv:
        sys.exit(self_test())
    if command == "travny-radio-next" or "--next" in sys.argv:
        sys.exit(next_track())
    if command == "travny-radio-metadata" or "--metadata" in sys.argv:
        sys.exit(metadata())
    sys.exit(run_stream())
