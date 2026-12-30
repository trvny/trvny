#!/usr/bin/env python3
"""Recount Token Worldcup samples with official open-weight tokenizers.

Each tokenizer is downloaded from the vendor's repository at a pinned revision
and verified by SHA-256. Nothing from those repositories is executed.

--check also verifies api-token-counts.json: every model measured through the
API must still match the column the report attributes it to.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.request

CACHE = pathlib.Path(os.environ.get("TOKENIZER_CACHE") or pathlib.Path.home() / ".cache" / "token-worldcup")
HERE = pathlib.Path(__file__).parent
QMD = HERE / "token-worldcup.qmd"
SNAPSHOT = HERE / "api-token-counts.json"
ANCHOR = "English"
FIELDS = ("tokens", "rank", "tied", "index", "overhead")

# Split pattern of moonshotai/Kimi-K3 tokenization_kimi.py (tiktoken format).
KIMI_PATTERN = "|".join([
    r"""[\p{Han}]+""",
    r"""[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]*[\p{Ll}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]+(?i:'s|'t|'re|'ve|'m|'ll|'d)?""",
    r"""[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]+[\p{Ll}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]*(?i:'s|'t|'re|'ve|'m|'ll|'d)?""",
    r"""\p{N}{1,3}""",
    r""" ?[^\s\p{L}\p{N}]+[\r\n]*""",
    r"""\s*[\r\n]+""",
    r"""\s+(?!\S)""",
    r"""\s+""",
])

# column prefix -> (repository, revision, file, sha256)
TOKENIZERS = {
    "deepseek": ("deepseek-ai/DeepSeek-V4.1-Flash-1214", "1589ebaad349c28fa53ee02584ff0b48c1728522",
                 "tokenizer.json", "c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b"),
    "kimi": ("moonshotai/Kimi-K3", "0352df43ab9ad7b90c37b473adbcdda2d4a7a66b",
             "tiktoken.model", "b6c497a7469b33ced9c38afb1ad6e47f03f5e5dc05f15930799210ec050c5103"),
    "glm": ("zai-org/GLM-5.4", "e123c583d8cea643b7fec941d9b4b925a4ca4c2b",
            "tokenizer.json", "19e773648cb4e65de8660ea6365e10acca112d42a854923df93db4a6f333a82d"),
    "qwen": ("Qwen/Qwen4-35B-A3B", "c93e56b88723044caa5fb44d752795e41f7a0cc8",
             "tokenizer-compat/tokenizer.json", "acfb8b5f1aefe5b6705cb33f4bd82e0525efcd6c26658f26a15397696983262e"),
    "minimax": ("MiniMaxAI/MiniMax-M3.1-Flash", "ce7f4df87d2e05262f5775f373dac4772f134041",
                "tokenizer.json", "bb1f1626cf01448f1e3b6036d0a061ffc66c91d9046aada14ea23a5441b5ad6e"),
    "mistral": ("mistralai/Mistral-Large-4-1T-A52B", "6c0166e17ab8a3d504ff1553804abec9fb0993dc",
                "tokenizer.json", "23a444357919e98375ac640bdd08723430ba5965da96c5f920ee2bad2390dc3e"),
}

# API model id prefix -> column prefix ("" = the o200k_base columns)
API_COLUMNS = {
    "openai/": "",
    "anthropic/": "claude_",
    "deepseek/": "deepseek_",
    "kimi/": "kimi_",
    "z-ai/": "glm_",
    "qwen/": "qwen_",
    "minimax/": "minimax_",
}


# API models the report names: each must stay in the snapshot.
REQUIRED_MODELS = (
    "anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6",
    "openai/gpt-6.2-sol", "openai/gpt-6.2-astra", "openai/gpt-6.3-astra",
    "deepseek/deepseek-v4.1-flash-1214", "kimi/kimi-k3", "kimi/kimi-k3.2-flash",
    "qwen/qwen4-max", "z-ai/glm-5.4",
)


def load_samples() -> tuple[str, re.Match[str], list[dict]]:
    source = QMD.read_text(encoding="utf-8")
    match = re.search(
        r'(<script\b[^>]*\bid=["\']token-worldcup-data["\'][^>]*>)(.*?)(</script>)',
        source,
        re.S,
    )
    if not match:
        raise SystemExit(f"{QMD.name}: token-worldcup-data block not found")
    samples = json.loads(match.group(2))
    if not samples or not any(row.get("name") == ANCHOR for row in samples):
        raise SystemExit(f"{QMD.name}: missing corpus or {ANCHOR!r} anchor")
    return source, match, samples


def fetch(url: str) -> bytes:
    """Anonymous Hugging Face downloads hit 429 on shared CI addresses: wait and retry."""
    request = urllib.request.Request(url, headers={"User-Agent": "token-worldcup/1"})
    for delay in (15, 45, 90, 180, None):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            if delay is None or exc.code not in (429, 500, 502, 503, 504):
                raise
            asked = exc.headers.get("Retry-After", "")
            delay = min(max(delay, int(asked)), 300) if asked.isdigit() else delay
            print(f"HTTP {exc.code}, retrying in {delay}s: {url}", file=sys.stderr)
            time.sleep(delay)


def download(repo: str, revision: str, name: str, sha256: str) -> bytes:
    """Return the verified file, cached by its checksum."""
    cached = CACHE / sha256
    if cached.exists():
        raw = cached.read_bytes()
        if hashlib.sha256(raw).hexdigest() == sha256:
            return raw
    raw = fetch(f"https://huggingface.co/{repo}/resolve/{revision}/{name}")
    digest = hashlib.sha256(raw).hexdigest()
    if digest != sha256:
        raise SystemExit(f"{repo}/{name}: SHA-256 {digest}, expected {sha256}")
    CACHE.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(raw)
    return raw


def counter(prefix: str):
    repo, revision, name, sha256 = TOKENIZERS[prefix]
    raw = download(repo, revision, name, sha256)
    try:
        if name.endswith(".json"):
            from tokenizers import Tokenizer

            tok = Tokenizer.from_str(raw.decode("utf-8")).compile()
            return lambda text: len(tok.encode(text, add_special_tokens=False).ids)
        import tiktoken
    except ImportError as exc:
        raise SystemExit("pip install -r requirements.txt") from exc
    ranks = {base64.b64decode(token): int(rank)
             for token, rank in (line.split() for line in raw.splitlines() if line)}
    enc = tiktoken.Encoding(prefix, pat_str=KIMI_PATTERN, mergeable_ranks=ranks, special_tokens={})
    return lambda text: len(enc.encode_ordinary(text))


def stats(counts: dict[str, int]) -> dict[str, dict]:
    """Competition ranking and EN=100 index, as in the other recount scripts."""
    english = counts[ANCHOR]
    values = list(counts.values())
    ordered = sorted(values)
    return {
        name: {
            "tokens": value,
            "rank": ordered.index(value) + 1,
            "tied": values.count(value) > 1,
            "index": round(value / english * 100),
            "overhead": round(value / english * 100) - 100,
        }
        for name, value in counts.items()
    }


def annotate(samples: list[dict]) -> list[dict]:
    rebuilt = [dict(row) for row in samples]
    for prefix in TOKENIZERS:
        count = counter(prefix)
        columns = stats({row["name"]: count(row["text"]) for row in samples})
        for row in rebuilt:
            for field in FIELDS:
                row[f"{prefix}_{field}"] = columns[row["name"]][field]
    return rebuilt


def api_mismatches(samples: list[dict]) -> list[str]:
    snapshot = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    joined = "\0".join(f"{s['name']}\0{s['text']}" for s in samples)
    if snapshot["corpus_sha256"] != hashlib.sha256(joined.encode("utf-8")).hexdigest():
        return [f"{SNAPSHOT.name} was measured on another corpus: rerun recount-api-tokens.py"]
    problems = [f"{m}: named in the report, missing from {SNAPSHOT.name}"
                for m in REQUIRED_MODELS if m not in snapshot["models"]]
    for model, entry in snapshot["models"].items():
        prefix = next((c for p, c in API_COLUMNS.items() if model.startswith(p)), None)
        if prefix is None:
            problems.append(f"{model}: no column in API_COLUMNS")
            continue
        differ = [s["name"] for s in samples if entry["tokens"][s["name"]] != s.get(f"{prefix}tokens")]
        if differ:
            problems.append(f"{model}: differs from {prefix or 'o200k '}tokens for {', '.join(differ)}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="fail if committed counts are stale")
    args = parser.parse_args()

    source, match, samples = load_samples()
    rebuilt = annotate(samples)

    if args.check:
        stale = [
            key
            for prefix in TOKENIZERS
            for key in (f"{prefix}_{field}" for field in FIELDS)
            if any(before.get(key) != after[key] for before, after in zip(samples, rebuilt))
        ]
        problems = api_mismatches(samples)
        if stale:
            problems.append("stale columns: " + ", ".join(stale))
        if problems:
            print("\n".join(problems))
            return 1
        print(f"{len(TOKENIZERS)} open tokenizers and the API snapshot match {len(samples)} samples.")
        return 0

    payload = json.dumps(rebuilt, ensure_ascii=False, separators=(",", ":"))
    QMD.write_text(source[: match.start(2)] + payload + source[match.end(2):], encoding="utf-8", newline="\n")
    print(f"Recounted {len(samples)} samples with {len(TOKENIZERS)} tokenizers.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
