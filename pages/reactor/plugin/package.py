#!/usr/bin/env python3
"""Build private plugin ZIPs; one canonical skill, icon and MCP URL."""
import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
REACTOR = ROOT.parent


def build(output):
    manifest = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
    portable = json.loads((ROOT / "mcp.json").read_text(encoding="utf-8"))
    claude = json.loads((ROOT / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))
    assert manifest["name"] == claude["name"]
    assert manifest["version"] == claude["version"]
    assert len(manifest["extensions"]["com.openai"]["interface"]["shortDescription"]) <= 30
    skill = (REACTOR / "social/skills/imperial-editorial/SKILL.md").read_text(encoding="utf-8")
    icon_source = (REACTOR / "icons.mjs").read_text(encoding="utf-8")
    icon = re.search(r"export const ICON_SVG = " + chr(96) + r"(.+?)" + chr(96), icon_source, re.S).group(1)
    endpoint = portable["mcpServers"]["ibc"]["url"]
    shared = {
        "skills/imperial-editorial/SKILL.md": skill,
        "assets/icon.svg": icon + "\n",
    }
    output.mkdir(parents=True, exist_ok=True)
    for provider, files in (
        ("openai", {"plugin.json": manifest, "mcp.json": portable}),
        ("claude", {".claude-plugin/plugin.json": claude,
                    ".mcp.json": {"mcpServers": {"ibc": {"type": "http", "url": endpoint}}}}),
    ):
        target = output / f"ibc-{provider}.zip"
        with ZipFile(target, "w", ZIP_DEFLATED) as archive:
            for path, content in sorted({**shared, **files}.items()):
                archive.writestr(path, json.dumps(content, indent=2) + "\n" if isinstance(content, dict) else content)
        print(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    build(parser.parse_args().output)
