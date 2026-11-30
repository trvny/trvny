import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ASTRO_MARKDOWN_ROUTES } from "../../functions/_shared/markdown.js";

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
  const about = await readFile(new URL("lab/about/index.md", site), "utf8");
  assert.match(about, /Privacy and data handling/);
  assert.match(about, /processes local documents and PDFs in the browser/);
  await assert.rejects(readFile(new URL("lab/field-notes/index.md", site)), { code: "ENOENT" });
});
