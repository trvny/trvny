#!/usr/bin/env python3
"""Mirror public Drive MP3s into Radio Bartek. Drive is authoritative."""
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
MIN_REMOTE = 200


def key_for(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def music_files() -> dict[str, list[Path]]:
    result = defaultdict(list)
    for path in MUSIC.iterdir():
        if path.is_file() and path.suffix.casefold() == ".mp3":
            result[key_for(path.name)].append(path)
    return dict(result)


def list_drive() -> tuple[dict[str, dict], int]:
    files = gdown.download_folder(
        url=FOLDER, quiet=True, use_cookies=False, skip_download=True,
    )
    if not files:
        raise RuntimeError("Drive listing unavailable or empty; no changes made")
    groups: dict[str, dict] = {}
    count = 0
    for item in files:
        name = Path(str(item.path).replace("\\", "/")).name
        if not name or name.startswith(".") or Path(name).suffix.casefold() != ".mp3":
            continue
        if len(name.encode("utf-8")) > 240 or "\x00" in name:
            print(f"SKIP_UNSAFE_NAME {name!r}", flush=True)
            continue
        count += 1
        key = key_for(name)
        entry = groups.setdefault(key, {"name": name, "ids": []})
        entry["ids"].append(str(item.id))
        if (name.casefold(), name) < (entry["name"].casefold(), entry["name"]):
            entry["name"] = name
    if len(groups) < MIN_REMOTE:
        raise RuntimeError(f"Drive listing suspiciously small: {len(groups)} unique MP3s")
    for entry in groups.values():
        entry["ids"] = sorted(set(entry["ids"]))
    return groups, count


def read_state() -> dict:
    if not STATE.is_file():
        return {"version": 1, "files": {}, "remote_count": 0}
    result = json.loads(STATE.read_text(encoding="utf-8"))
    if result.get("version") != 1:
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
        if not output.exists():
            output.write_bytes(cover.data)
        item["artwork"] = "artwork/" + name
        break
    return item


def rebuild_catalog() -> tuple[int, int]:
    ART.mkdir(parents=True, exist_ok=True)
    catalog = []
    for paths in sorted(music_files().values(), key=lambda group: group[0].name.casefold()):
        for path in paths:
            try:
                catalog.append(tags_for(path))
            except Exception as error:
                print(f"METADATA_FAILED {path.name}: {error}", flush=True)
    atomic_json(INDEX, {"tracks": catalog})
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


def quarantine(paths: list[Path], folder: Path, dry_run: bool) -> int:
    if not paths:
        return 0
    if not dry_run:
        folder.mkdir(parents=True, exist_ok=True)
    for path in paths:
        dest = folder / path.name
        count = 1
        while not dry_run and dest.exists():
            dest = folder / f"{path.stem}.{count}{path.suffix}"
            count += 1
        print(f"REMOVE_FROM_ROTATION {path.name}", flush=True)
        if not dry_run:
            path.rename(dest)
    return len(paths)


def purge_old_quarantine() -> None:
    if not QUARANTINE.is_dir():
        return
    cutoff = datetime.now(timezone.utc) - timedelta(days=14)
    for folder in QUARANTINE.iterdir():
        if folder.is_dir() and datetime.fromtimestamp(folder.stat().st_mtime, timezone.utc) < cutoff:
            shutil.rmtree(folder)
            print(f"PURGED_QUARANTINE {folder.name}", flush=True)


def sync(limit: int, dry_run: bool, allow_large_prune: bool) -> int:
    remote, total_drive = list_drive()
    before = music_files()
    state = read_state()
    previous_count = state.get("remote_count", 0)
    if previous_count and len(remote) < previous_count * .8:
        raise RuntimeError(f"Drive listing shrank suspiciously: {previous_count} -> {len(remote)}")
    old_files = state.get("files", {})
    live_names = {path.name for paths in before.values() for path in paths}
    missing = sorted(
        key for key in set(remote) - set(before)
        if not (
            old_files.get(key, {}).get("duplicate_of") in live_names
            and old_files.get(key, {}).get("id") in remote[key]["ids"]
        )
    )
    removals = [path for key, paths in before.items() if key not in remote for path in paths]
    extra_local = [
        path for key, paths in before.items() if key in remote and len(paths) > 1
        for path in sorted(paths, key=lambda p: p.name)[1:]
    ]
    updates = []
    for key in set(remote) & set(before):
        prior = old_files.get(key, {}).get("id")
        if prior and prior not in remote[key]["ids"]:
            updates.append(key)
    if removals or extra_local:
        check, check_count = list_drive()
        if set(check) != set(remote) or check_count != total_drive:
            raise RuntimeError("Drive listings disagree; no removals made")
    if len(removals) > max(20, len(before) // 5) and not allow_large_prune:
        raise RuntimeError(f"Prune safety stop: {len(removals)} files would be removed")
    downloads = missing + sorted(updates)
    print(json.dumps({
        "drive_total_mp3": total_drive,
        "drive_unique": len(remote),
        "drive_duplicate_names": total_drive - len(remote),
        "local_before": sum(map(len, before.values())),
        "to_add": len(missing),
        "to_refresh": len(updates),
        "to_remove": len(removals) + len(extra_local),
        "limit": limit,
        "dry_run": dry_run,
        "sample_add": [remote[k]["name"] for k in missing[:12]],
        "sample_remove": [p.name for p in (removals + extra_local)[:12]],
    }, ensure_ascii=False), flush=True)
    if dry_run:
        return 0

    MUSIC.mkdir(parents=True, exist_ok=True)
    ART.mkdir(parents=True, exist_ok=True)
    fresh_state = {"version": 1, "files": {}, "remote_count": len(remote)}
    for key, entry in remote.items():
        ids = entry["ids"]
        chosen = old_files.get(key, {}).get("id")
        if chosen not in ids:
            chosen = ids[0]
        if key in before and key not in updates:
            fresh_state["files"][key] = {"id": chosen, "name": entry["name"]}
        elif key not in missing and old_files.get(key, {}).get("duplicate_of"):
            fresh_state["files"][key] = old_files[key]
    added = failed = ignored_duplicates = 0
    cache = {}
    for key in downloads:
        if added >= limit:
            break
        if shutil.disk_usage(MUSIC).free < MIN_FREE:
            print("STOP_LOW_DISK: preserving 2 GiB free", flush=True)
            break
        entry = remote[key]
        existing_paths = before.get(key, [])
        name = existing_paths[0].name if existing_paths else entry["name"]
        dest = MUSIC / name
        part = MUSIC / (name + ".incomplete")
        preferred = old_files.get(key, {}).get("id")
        ids = entry["ids"]
        candidates = ([preferred] if preferred in ids else []) + [i for i in ids if i != preferred]
        success = False
        for file_id in candidates:
            try:
                fetch(file_id, part)
                duplicate = content_duplicate(part, before, cache)
                if duplicate and not existing_paths:
                    part.unlink(missing_ok=True)
                    fresh_state["files"][key] = {"id": file_id, "name": entry["name"], "duplicate_of": duplicate}
                    ignored_duplicates += 1
                    print(f"SKIP_IDENTICAL_CONTENT {name} = {duplicate}", flush=True)
                    success = True
                    break
                if existing_paths:
                    quarantine(existing_paths, QUARANTINE / datetime.now().strftime("%Y%m%d-%H%M%S"), False)
                part.replace(dest)
                before[key] = [dest]
                fresh_state["files"][key] = {"id": file_id, "name": entry["name"]}
                added += 1
                success = True
                print(f"SYNCED {added}/{limit} {name} ({dest.stat().st_size // 1024} KiB)", flush=True)
                break
            except Exception as error:
                part.unlink(missing_ok=True)
                print(f"DOWNLOAD_ATTEMPT_FAILED {name} {file_id}: {error}", flush=True)
        if not success:
            failed += 1
            print(f"FAILED {name}", flush=True)
            if failed >= 5:
                print("STOP_AFTER_FIVE_FAILURES", flush=True)
                break
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    gone = quarantine(removals + extra_local, QUARANTINE / stamp, False)
    if added or gone or not INDEX.exists():
        total, covers = rebuild_catalog()
    else:
        tracks = json.loads(INDEX.read_text(encoding="utf-8")).get("tracks", [])
        total, covers = len(tracks), sum(bool(track.get("artwork")) for track in tracks)
    # Keep previous ID when a changed file could not be fetched.
    for key in set(remote) & set(before):
        if key not in fresh_state["files"] and key in old_files:
            fresh_state["files"][key] = old_files[key]
    atomic_json(STATE, fresh_state)
    purge_old_quarantine()
    print(f"FINISHED added={added} failed={failed} skipped_same_content={ignored_duplicates} removed={gone} catalog={total} artwork={covers}", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=40)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--allow-large-prune", action="store_true")
    parser.add_argument("--reindex-only", action="store_true")
    args = parser.parse_args()
    if args.reindex_only:
        total, covers = rebuild_catalog()
        print(f"REINDEXED catalog={total} artwork={covers}", flush=True)
    else:
        sys.exit(sync(max(1, min(200, args.limit)), args.dry_run, args.allow_large_prune))
