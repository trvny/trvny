import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pruneRetiredIssues } from "../../scripts/build-markdown.mjs";
import { ASTRO_MARKDOWN_ROUTES } from "../../functions/_shared/markdown.ts";

const site = new URL("../../site/", import.meta.url);

test("published Astro documents have one shell and clean Markdown counterparts", async () => {
  const issues = JSON.parse(await readFile(new URL("przeglad/index.json", site), "utf8"));
  for (const path of [...ASTRO_MARKDOWN_ROUTES, ...issues.map(({ id }) => "/przeglad/" + id + "/")]) {
    const html = await readFile(new URL(path.slice(1) + "index.html", site), "utf8");
    const md = await readFile(new URL(path.slice(1) + "index.md", site), "utf8");
    assert.equal([...html.matchAll(/id="trvny-nav-drawer"/g)].length, 1, path);
    assert.match(md, /^# .+/m, path);
    assert.doesNotMatch(md, /<script\b|trvny-nav-drawer|\/lab\/field-notes\//i, path);
  }
  const about = await readFile(new URL("about/index.md", site), "utf8");
  assert.match(about, /Privacy and data handling/);
  assert.match(about, /processes local documents and PDFs in the browser/);
  await assert.rejects(readFile(new URL("lab/field-notes/index.md", site)), { code: "ENOENT" });
});

test("published article catalog has readable Markdown derived from the published HTML", async () => {
  const posts = JSON.parse(await readFile(new URL("teksty/posts.json", site), "utf8"));
  for (const { slug } of posts) {
    const md = await readFile(new URL("teksty/" + slug + "/index.md", site), "utf8");
    assert.match(md, /^# .+/m, slug);
    assert.doesNotMatch(md, /<script\b|trvny-nav-drawer/i, slug);
  }
  const bilingual = await readFile(new URL("teksty/grass-mud-horse/index.md", site), "utf8");
  assert.match(bilingual, /The animal that shouldn't exist/u);
  assert.match(bilingual, /Zaczęło się od alpaki/u);
  const tokens = await readFile(new URL("teksty/token-worldcup/index.md", site), "utf8");
  assert.match(tokens, /Tokenowy Mundial AI/u);
  const html = await readFile(new URL("teksty/token-worldcup/index.html", site), "utf8");
  const embedded = /<script\b(?=[^>]*\bid=["']token-worldcup-data["'])[^>]*>([\s\S]*?)<\/script>/iu.exec(html);
  const rows = JSON.parse(embedded[1]);
  const keys = ["rank", "tokens", "claude_tokens", "deepseek_tokens", "kimi_tokens", "glm_tokens", "qwen_tokens",
    "minimax_tokens", "mistral_tokens", "cl100k_tokens", "harmony_tokens", "r50k_tokens"];
  assert.ok(rows.length > 1);
  for (const row of rows) {
    assert.ok(tokens.includes("| " + [row.name, row.lang, ...keys.map(key => row[key])].join(" | ") + " |"), row.name);
    assert.ok(tokens.includes(row.text), row.name);
  }
});

test("rebuild removes retired edition HTML and Markdown but retains other assets", async t => {
  const directory = await mkdtemp(join(tmpdir(), "hub-markdown-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = pathToFileURL(directory + "/");
  for (const id of ["2026-11-01", "2026-11-02", "assets"]) {
    const base = new URL("przeglad/" + id + "/", root);
    await mkdir(base, { recursive: true });
    for (const file of ["index.html", "index.md", "image.png"]) {
      await writeFile(new URL(file, base), "fixture");
    }
  }
  await pruneRetiredIssues(root, ["2026-11-02"]);
  for (const file of ["index.html", "index.md"]) {
    await assert.rejects(readFile(new URL("przeglad/2026-11-01/" + file, root)), { code: "ENOENT" });
    assert.equal(await readFile(new URL("przeglad/2026-11-02/" + file, root), "utf8"), "fixture");
    assert.equal(await readFile(new URL("przeglad/assets/" + file, root), "utf8"), "fixture");
  }
  assert.equal(await readFile(new URL("przeglad/2026-11-01/image.png", root), "utf8"), "fixture");
});
