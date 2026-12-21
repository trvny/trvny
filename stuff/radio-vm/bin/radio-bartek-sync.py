#!/usr/bin/env python3
"""Import new MP3s from a public Drive folder into Radio Bartek.

The folder is an inbox: files get uploaded, imported and then deleted from Drive, so nothing
is ever removed from the library because it is missing there.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import unicodedata

import gdown
from mutagen.id3 import APIC
from mutagen.mp3 import MP3

FOLDER = "https://drive.google.com/drive/folders/CHANGE_ME"
HOME = Path("/srv/radio")
MUSIC = HOME / "music"
ART = HOME / "artwork"
INDEX = HOME / "catalog.json"
STATE = HOME / "sync-state.json"
QUARANTINE = HOME / "quarantine"
MIN_FREE = 2 * 1024 ** 3


def key_for(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def music_files() -> dict[str, list[Path]]:
    result = defaultdict(list)
    for path in MUSIC.iterdir():
        if path.is_file() and path.suffix.casefold() == ".mp3":
            result[key_for(path.name)].append(path)
    return dict(result)


def list_drive() -> list[tuple[str, str]]:
    """(Drive file id, file name) for every MP3 currently in the inbox."""
    files = gdown.download_folder(
        url=FOLDER, quiet=True, use_cookies=False, skip_download=True,
    )
    if files is None:
        raise RuntimeError("Drive listing unavailable; no changes made")
    result = []
    for item in files:
        name = Path(str(item.path).replace("\\", "/")).name
        if not name or name.startswith(".") or Path(name).suffix.casefold() != ".mp3":
            continue
        if len(name.encode("utf-8")) > 240 or "\x00" in name or "\n" in name:
            print(f"SKIP_UNSAFE_NAME {name!r}", flush=True)
            continue
        result.append((str(item.id), name))
    return sorted(result, key=lambda entry: (entry[1].casefold(), entry[0]))


def read_state() -> dict:
    if not STATE.is_file():
        return {"version": 2, "imported": {}}
    result = json.loads(STATE.read_text(encoding="utf-8"))
    if result.get("version") == 1:
        # Mirror-era state: everything it tracked is already in the library.
        imported = {entry["id"]: entry["name"] for entry in result.get("files", {}).values()}
        return {"version": 2, "imported": imported}
    if result.get("version") != 2:
        raise RuntimeError("Unexpected sync state version")
    return result


def atomic_json(path: Path, data: dict) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def tags_for(path: Path) -> dict:
    track = MP3(path)
    tags = track.tags or {}

    def text(tag: str) -> str:
        frame = tags.get(tag)
        return str(frame.text[0]) if frame is not None and frame.text else ""

    item = {
        "file": path.name,
        "title": text("TIT2") or path.stem,
        "artist": text("TPE1"),
        "album": text("TALB"),
        "duration": round(float(track.info.length), 2),
        "artwork": None,
    }
    covers = sorted(
        (frame for frame in tags.values() if isinstance(frame, APIC)),
        key=lambda frame: frame.type != 3,
    )
    for cover in covers:
        if not cover.data or len(cover.data) > 6_000_000:
            continue
        if cover.data.startswith(bytes.fromhex("ffd8ff")):
            ext = ".jpg"
        elif cover.data.startswith(bytes.fromhex("89504e470d0a1a0a")):
            ext = ".png"
        else:
            continue
        name = hashlib.sha256(path.name.encode()).hexdigest()[:20] + ext
        output = ART / name
        if not output.exists() or output.read_bytes() != cover.data:
            output.write_bytes(cover.data)
        item["artwork"] = "artwork/" + name
        break
    return item


def rebuild_catalog() -> tuple[int, int]:
    ART.mkdir(parents=True, exist_ok=True)
    catalog = []
    failed = []
    for paths in sorted(music_files().values(), key=lambda group: group[0].name.casefold()):
        for path in paths:
            try:
                catalog.append(tags_for(path))
            except Exception as error:
                failed.append(path.name)
                print(f"METADATA_FAILED {path.name}: {error}", flush=True)
    atomic_json(INDEX, {"tracks": catalog, "failed": failed})
    return len(catalog), sum(bool(track["artwork"]) for track in catalog)


def valid_mp3(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size < 100_000:
        return False
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "stream=codec_name",
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True, timeout=35,
    )
    return result.returncode == 0 and result.stdout.strip() == "mp3"


def fetch(file_id: str, target: Path) -> None:
    if not 10 <= len(file_id) <= 100 or not all(c.isalnum() or c in "_-" for c in file_id):
        raise ValueError("Invalid Drive file ID")
    urls = [
        f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t",
        f"https://drive.google.com/uc?export=download&id={file_id}",
    ]
    errors = []
    for url in urls:
        target.unlink(missing_ok=True)
        result = subprocess.run(
            ["curl", "-6", "--location", "--fail", "--silent", "--show-error",
             "--retry", "2", "--retry-delay", "2", "--connect-timeout", "20",
             "--max-time", "300", "--max-filesize", "500000000",
             "--output", str(target), url],
            capture_output=True, text=True, timeout=330,
        )
        if result.returncode == 0 and valid_mp3(target):
            return
        errors.append(f"curl={result.returncode} {result.stderr.strip()[-100:]}")
    target.unlink(missing_ok=True)
    raise RuntimeError("; ".join(errors))


def digest(path: Path) -> str:
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            sha.update(block)
    return sha.hexdigest()


def content_duplicate(candidate: Path, existing: dict[str, list[Path]], cache: dict) -> str | None:
    size = candidate.stat().st_size
    matches = [
        path for paths in existing.values()
        for path in paths if path.stat().st_size == size
    ]
    if not matches:
        return None
    wanted = digest(candidate)
    for path in matches:
        if path not in cache:
            cache[path] = digest(path)
        if cache[path] == wanted:
            return path.name
    return None


def quarantine(paths: list[Path], folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for path in paths:
        dest = folder / path.name
        count = 1
        while dest.exists():
            dest = folder / f"{path.stem}.{count}{path.suffix}"
            count += 1
        print(f"REPLACED {path.name}", flush=True)
        path.rename(dest)


def purge_old_quarantine() -> None:
    if not QUARANTINE.is_dir():
        return
    cutoff = datetime.now(timezone.utc) - timedelta(days=14)
    for folder in QUARANTINE.iterdir():
        if folder.is_dir() and datetime.fromtimestamp(folder.stat().st_mtime, timezone.utc) < cutoff:
            shutil.rmtree(folder)
            print(f"PURGED_QUARANTINE {folder.name}", flush=True)


def catalog_is_stale() -> bool:
    try:
        catalog = json.loads(INDEX.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return True
    listed = {track.get("file") for track in catalog.get("tracks", [])}
    listed.update(catalog.get("failed", []))
    return listed != {path.name for paths in music_files().values() for path in paths}


def sync(limit: int, dry_run: bool) -> int:
    inbox = list_drive()
    state = read_state()
    imported = state["imported"]
    # Drive id -> library file that already held the same content.
    backed_by = state.setdefault("duplicates", {})
    pending = [(file_id, name) for file_id, name in inbox if file_id not in imported]
    print(json.dumps({
        "inbox": len(inbox),
        "new": len(pending),
        "library": sum(map(len, music_files().values())),
        "limit": limit,
        "dry_run": dry_run,
        "sample_new": [name for _, name in pending[:12]],
    }, ensure_ascii=False), flush=True)
    if dry_run:
        return 0

    MUSIC.mkdir(parents=True, exist_ok=True)
    ART.mkdir(parents=True, exist_ok=True)
    before = music_files()
    added = duplicates = failed = 0
    cache: dict = {}
    low_disk = False
    for file_id, name in pending:
        if added >= limit:
            break
        if shutil.disk_usage(MUSIC).free < MIN_FREE:
            print("STOP_LOW_DISK: preserving 2 GiB free; keep the rest in Drive", flush=True)
            low_disk = True
            break
        key = key_for(name)
        existing = before.get(key, [])
        dest = existing[0] if existing else MUSIC / name
        part = MUSIC / (name + ".incomplete")
        try:
            fetch(file_id, part)
            duplicate = content_duplicate(part, before, cache)
            # A same-named track with other content is still replaced, even if the upload
            # also matches some third file.
            if duplicate and (not existing or key_for(duplicate) == key):
                part.unlink()
                duplicates += 1
                print(f"SKIP_IDENTICAL_CONTENT {name} = {duplicate}", flush=True)
                # Same-name entries are superseded by a later replacement, not restored.
                if key_for(duplicate) != key:
                    backed_by[file_id] = duplicate
            else:
                if existing:
                    quarantine(existing, QUARANTINE / datetime.now().strftime("%Y%m%d-%H%M%S"))
                    # Skipped duplicates of the replaced content are wanted again.
                    for other in [i for i, held in backed_by.items() if held == dest.name]:
                        del backed_by[other]
                        imported.pop(other, None)
                part.replace(dest)
                before[key] = [dest]
                cache.pop(dest, None)
                added += 1
                # Survives an interrupted run, unlike comparing file names.
                state["catalog_dirty"] = True
                print(f"SYNCED {added}/{limit} {dest.name} ({dest.stat().st_size // 1024} KiB)", flush=True)
        except Exception as error:
            part.unlink(missing_ok=True)
            failed += 1
            print(f"FAILED {name} {file_id}: {error}", flush=True)
            if failed >= 5:
                print("STOP_AFTER_FIVE_FAILURES", flush=True)
                break
        else:
            # Outside the try: a failed state write is not a failed download.
            imported[file_id] = name
            atomic_json(STATE, state)
    # Drive allows two files with one name: list a name only once all of them are imported.
    waiting = {name for file_id, name in inbox if file_id not in imported}
    state["safe_to_delete"] = sorted({name for _, name in inbox} - waiting, key=str.casefold)
    atomic_json(STATE, state)
    if state.get("catalog_dirty") or catalog_is_stale():
        total, covers = rebuild_catalog()
        state["catalog_dirty"] = False
        atomic_json(STATE, state)
        print(f"CATALOG={total} artwork={covers}", flush=True)
    purge_old_quarantine()
    print(f"FINISHED added={added} failed={failed} skipped_same_content={duplicates}", flush=True)
    return 1 if failed or low_disk else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=40)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--reindex-only", action="store_true")
    args = parser.parse_args()
    if args.reindex_only:
        total, covers = rebuild_catalog()
        print(f"REINDEXED catalog={total} artwork={covers}", flush=True)
    else:
        sys.exit(sync(max(1, min(200, args.limit)), args.dry_run))
