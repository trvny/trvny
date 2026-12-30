#!/usr/bin/env python3
"""Count Token Worldcup samples on models that have no offline tokenizer.

Reads the corpus from token-worldcup.qmd, sends each sample as a lone user
message to an OpenAI-compatible endpoint and records usage.prompt_tokens.
Fixed message framing is measured with one-character probes and subtracted.

    export ORCAROUTER_API_KEY=...
    python recount-api-tokens.py anthropic/claude-opus-5.6 openai/gpt-6.2-sol

Probes and samples can still land on backends with different framing; that is
why recount-open-tokenizers.py --check compares every entry with a column
derived independently. Results merge into api-token-counts.json, one entry per model. Other
OpenAI-compatible gateways: --base-url / --key-env.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.request

HERE = pathlib.Path(__file__).parent
QMD = HERE / "token-worldcup.qmd"
OUT = HERE / "api-token-counts.json"
PROBES = (".", "a", "7")  # one token each; they must agree on the framing
RETRY = {408, 409, 429, 500, 502, 503, 504, 529}

def load_samples() -> list[dict]:
    match = re.search(
        r'<script\b[^>]*\bid=["\']token-worldcup-data["\'][^>]*>(.*?)</script>',
        QMD.read_text(encoding="utf-8"),
        re.S,
    )
    if not match:
        raise SystemExit(f"{QMD.name}: token-worldcup-data block not found")
    return json.loads(match.group(1))


def corpus_hash(samples: list[dict]) -> str:
    joined = "\0".join(f"{s['name']}\0{s['text']}" for s in samples)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def post(url: str, key: str, body: dict) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": "token-worldcup/1",
        },
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            detail = exc.read()[:300].decode("utf-8", "replace")
            if exc.code not in RETRY or attempt == 4:
                raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt == 4:
                raise RuntimeError(str(exc)) from exc
        time.sleep(2 ** (attempt + 1))
    raise AssertionError("unreachable")


def measure(model: str, samples: list[dict], base_url: str, key: str) -> dict:
    sources: set[str] = set()
    retried: list[str] = []
    # Newer OpenAI models reject max_tokens.
    limit = "max_completion_tokens" if model.startswith("openai/") else "max_tokens"

    def count(text: str) -> int:
        usage = post(
            f"{base_url}/chat/completions",
            key,
            {"model": model, "messages": [{"role": "user", "content": text}], limit: 16},
        )["usage"]
        sources.add(usage.get("usage_source", ""))
        return usage["prompt_tokens"]

    def agreed(label: str, text: str) -> int:
        """Gateways rotate backends that can differ by a token or two: need 3 equal readings."""
        seen = [count(text), count(text), count(text)]
        while seen.count(seen[-1]) < 3:
            if len(seen) == 9:
                raise RuntimeError(f"unstable count for {label}: {seen}")
            seen.append(count(text))
        if len(set(seen)) > 1:
            retried.append(label)
        return seen[-1]

    probes = [agreed(p, p) for p in PROBES]
    if len(set(probes)) != 1:
        raise RuntimeError(f"framing probes disagree: {dict(zip(PROBES, probes))}")
    overhead = probes[0] - 1
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        counts = pool.map(lambda s: agreed(s["name"], s["text"]), samples)
        raw = {s["name"]: value for s, value in zip(samples, counts)}
    return {
        "framing_overhead": overhead,
        "usage_source": ",".join(sorted(filter(None, sources))),
        "measured": datetime.date.today().isoformat(),
        "transport": f"{base_url}/chat/completions usage.prompt_tokens",
        "retried": retried,
        "tokens": {name: value - overhead for name, value in raw.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("models", nargs="+")
    parser.add_argument("--base-url", default="https://api.orcarouter.ai/v1")
    parser.add_argument("--key-env", default="ORCAROUTER_API_KEY")
    parser.add_argument("--out", type=pathlib.Path, default=OUT)
    args = parser.parse_args()

    key = os.environ.get(args.key_env)
    if not key:
        raise SystemExit(f"set {args.key_env}")

    samples = load_samples()
    digest = corpus_hash(samples)
    payload = {"corpus_sha256": digest, "models": {}}
    if args.out.exists():
        previous = json.loads(args.out.read_text(encoding="utf-8"))
        if previous["corpus_sha256"] == digest:
            payload = previous

    failed = 0
    for model in args.models:
        try:
            payload["models"][model] = measure(model, samples, args.base_url, key)
        except (RuntimeError, KeyError, TypeError, ValueError, AttributeError) as exc:  # bad gateway reply
            failed += 1
            print(f"{model}: FAILED {exc}", file=sys.stderr)
            continue
        entry = payload["models"][model]
        print(f"{model}: framing {entry['framing_overhead']}, source {entry['usage_source'] or '?'}, "
              f"English {entry['tokens']['English']}, Polish {entry['tokens']['Polish']}")
        args.out.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
