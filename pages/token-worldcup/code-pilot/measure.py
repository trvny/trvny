#!/usr/bin/env python3
"""Token cost of the same program in 14 languages, per tokenizer.

    pip install -r ../requirements.txt
    ORCAROUTER_API_KEY=... python measure.py      # Claude via API, rest offline

Writes results.json and RESULTS.md. Without the key the Claude column is kept
from the previous results.json if the sources have not changed.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import pathlib

HERE = pathlib.Path(__file__).parent
CLAUDE = "anthropic/claude-opus-5.6"
SOURCES = {
    "python": "python/main.py",
    "javascript": "javascript/main.js",
    "typescript": "typescript/main.ts",
    "ruby": "ruby/main.rb",
    "php": "php/main.php",
    "perl": "perl/main.pl",
    "powershell": "powershell/main.ps1",
    "go": "go/main.go",
    "rust": "rust/main.rs",
    "java": "java/Main.java",
    "kotlin": "kotlin/Main.kt",
    "csharp": "csharp/Program.cs",
    "c": "c/main.c",
    "cpp": "cpp/main.cpp",
}


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE.parent / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> None:
    import tiktoken

    open_tok = load("recount-open-tokenizers")
    api = load("recount-api-tokens")
    texts = {lang: (HERE / path).read_text(encoding="utf-8") for lang, path in SOURCES.items()}
    digest = hashlib.sha256("\0".join(texts.values()).encode("utf-8")).hexdigest()

    o200k = tiktoken.get_encoding("o200k_base")
    columns = {"o200k": {lang: len(o200k.encode_ordinary(t)) for lang, t in texts.items()}}

    previous = HERE / "results.json"
    key = os.environ.get("ORCAROUTER_API_KEY")
    if key:
        samples = [{"name": lang, "text": t} for lang, t in texts.items()]
        columns["claude"] = api.measure(CLAUDE, samples, "https://api.orcarouter.ai/v1", key)["tokens"]
    elif previous.exists():
        old = json.loads(previous.read_text(encoding="utf-8"))
        if old["sources_sha256"] == digest and "claude" in old["tokens"]:
            columns["claude"] = old["tokens"]["claude"]

    for prefix in open_tok.TOKENIZERS:
        count = open_tok.counter(prefix)
        columns[prefix] = {lang: count(t) for lang, t in texts.items()}

    size = {lang: len(t.encode("utf-8")) for lang, t in texts.items()}
    previous.write_text(
        json.dumps({"sources_sha256": digest, "bytes": size, "tokens": columns}, indent=1) + "\n",
        encoding="utf-8", newline="\n",
    )

    base = "python"
    order = sorted(texts, key=lambda lang: sum(c[lang] / c[base] for c in columns.values()))
    lines = [
        "# Results",
        "",
        "Tokens of one source file, index Python = 100 per tokenizer, raw count in brackets.",
        "",
        "| language | bytes | " + " | ".join(columns) + " |",
        "| --- | ---: | " + " | ".join("---:" for _ in columns) + " |",
    ]
    for lang in order:
        cells = [f"{round(c[lang] / c[base] * 100)} ({c[lang]})" for c in columns.values()]
        lines.append(f"| {lang} | {size[lang]} | " + " | ".join(cells) + " |")
    (HERE / "RESULTS.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
