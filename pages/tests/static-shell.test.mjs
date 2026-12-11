import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { STATIC_PAGES, staticPaths, renderStaticShell, staticHeaders, writeStaticShell } from "../scripts/build-static-shell.mjs";

import { WORLD_CUP_TRANSLATIONS, createWorldcupTranslator } from "../scripts/worldcup-locales.mjs";
import { worldcupData, renderWorldcupPolish, renderWorldcupEnglish } from "../scripts/worldcup-seo.mjs";

const root = new URL("../", import.meta.url);
const stripShell = html => html.replace(/<!-- hub-shell:head:start -->[\s\S]*?<!-- hub-shell:head:end -->/, "")
  .replace(/<!-- hub-shell:body:start -->[\s\S]*?<!-- hub-shell:body:end -->/, "");
const source = async page => {
  const html = stripShell(await readFile(new URL(page.source ?? "site/" + page.file, root), "utf8"));
  return page.generatedFrom ? renderWorldcupEnglish(html) : html;
};

test("each real static HTML source receives one shared shell and preserves its content", async () => {
  for (const page of STATIC_PAGES) {
    const html = await source(page);
    const rendered = renderStaticShell(html, page);
    assert.equal(renderStaticShell(rendered, page), rendered, page.file);
    const icons = /<link\b[^>]*\brel=["'](?:shortcut )?icon["'][^>]*>/gi;
    const existing = html.match(icons) ?? [];
    assert.deepEqual(rendered.match(icons), existing.length ? existing : ['<link rel="icon" type="image/svg+xml" href="/favicon.svg">'], page.file);
    assert.equal(rendered.match(/id="trvny-nav-toggle"/g)?.length, 1, page.file);
    const navScripts = [...rendered.matchAll(/src="\/assets\/nav\.js(?:\?v=(\d+))?"/g)];
    const navStyles = [...rendered.matchAll(/href="\/assets\/nav\.css(?:\?v=(\d+))?"/g)];
    assert.equal(navScripts.length, 1, page.file);
    assert.equal(navStyles.length, 1, page.file);
    assert.ok(navScripts[0][1], page.file);
    assert.equal(navStyles[0][1], navScripts[0][1], page.file);
    assert.equal(rendered.match(/src="\/assets\/webmcp\.js\?v=\d+"/g)?.length, 1, page.file);
    const original = stripShell(rendered);
    assert.equal(original, page.page === "token-worldcup" ? renderWorldcupPolish(html) : html, page.file);
    if (page.page === "papagenerator" || page.page === "token-worldcup") {
      assert.ok(rendered.includes('rel="canonical" href="https://bartek.lol' + page.path + '"'));
    }
    if (page.path.startsWith("/teksty/token-worldcup/") && !page.noindex) {
      const shareUrls = [...rendered.matchAll(/<meta property="og:url" content="([^"]+)">/g)];
      assert.deepEqual(shareUrls.map(match => match[1]), ["https://bartek.lol" + page.path]);
    }
    if (page.noindex) {
      assert.match(rendered, /<meta name="robots" content="noindex,follow">/);
      assert.doesNotMatch(rendered, /rel="canonical"/);
    }
    assert.match(rendered, /"@type":"BreadcrumbList"/);
  }
});

test("build writes all documents and static headers; repeat build is stable", async t => {
  const path = await mkdtemp(join(tmpdir(), "hub-shell-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const dir = pathToFileURL(path + "/");
  await writeFile(new URL("_routes.json", dir), await readFile(new URL("site/_routes.json", root)));
  for (const page of STATIC_PAGES) {
    if (page.generatedFrom) continue;
    await mkdir(dirname(join(path, page.file)), { recursive: true });
    await writeFile(new URL(page.file, dir), await source(page));
  }
  await assert.rejects(readFile(new URL("teksty/token-worldcup/en/index.html", dir)), { code: "ENOENT" });
  await writeStaticShell(dir);
  assert.match(await readFile(new URL("teksty/token-worldcup/en/index.html", dir), "utf8"), /AI Token Worldcup/);
  await writeStaticShell(dir);
  const rows = worldcupData(await readFile(new URL("teksty/token-worldcup/index.html", dir), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(new URL("teksty/token-worldcup/dataset.json", dir), "utf8")), rows);
  const headers = await readFile(new URL("_headers", dir), "utf8");
  assert.equal(headers, staticHeaders());
  const blocks = new Map();
  let current;
  for (const line of headers.split("\n")) {
    if (line.startsWith("/")) {
      current = [];
      blocks.set(line, current);
    } else if (line.startsWith("  ")) current.push(line.trim());
  }
  for (const page of STATIC_PAGES) {
    assert.equal(await readFile(new URL(page.file, dir), "utf8"), renderStaticShell(await source(page), page));
    for (const alias of staticPaths(page)) {
      const block = blocks.get(alias);
      assert.ok(block, alias);
      assert.ok(block.includes("Content-Language: " + page.lang), alias);
      assert.equal(block.includes("X-Robots-Tag: noindex, follow"), Boolean(page.noindex), alias);
      assert.ok(block.includes("Link: " + (page.markdown ? "<" + page.markdown + '>; rel="alternate"; type="text/markdown", ' : "") + '</llms.txt>; rel="describedby", </.well-known/api-catalog>; rel="api-catalog"'), alias);
    }
  }
  assert.ok(headers.includes("/teksty/githubowa-kraina/index.md>; rel=\"alternate\""));
  assert.ok(headers.includes('</llms.txt>; rel="describedby"'));
  assert.ok(headers.includes("X-Robots-Tag: noindex, follow"));
  await writeFile(new URL("_headers", dir), "/manual\n  X-Example: keep\n");
  await assert.rejects(writeStaticShell(dir), /Refusing to overwrite/);
  assert.equal(await readFile(new URL("_headers", dir), "utf8"), "/manual\n  X-Example: keep\n");
});

test("worldcup exposes the same corpus in HTML, English report and Dataset schema", async () => {
  const raw = await readFile(new URL("token-worldcup/token-worldcup.html", root), "utf8");
  const rows = worldcupData(raw);
  const pl = renderWorldcupPolish(raw), en = renderWorldcupEnglish(raw);
  assert.equal(renderWorldcupPolish(pl), pl);
  for (const row of rows) {
    assert.ok(pl.includes('>' + row.name + '</td>'));
    assert.ok(en.includes('>' + row.name + '</th>'));
  }
  const hub = await readFile(new URL("astro/src/lib/home-schema.json", root), "utf8");
  const ld = /<script type="application\/ld\+json">([^<]+)<\/script>/;
  const creator = JSON.parse(hub)["@graph"].find(node => node["@type"] === "Person");
  for (const html of [pl, en]) {
    const graph = JSON.parse(html.match(ld)[1])["@graph"];
    assert.deepEqual(graph.find(node => node["@type"] === "Article").author, creator);
    assert.deepEqual(graph.find(node => node["@type"] === "Dataset").creator, creator);
    assert.match(html, /dataset\.json/);
  }
  assert.equal((pl.match(/<tbody id="tableBody">[\s\S]*?<\/tbody>/)[0].match(/<tr>/g) || []).length, rows.length);
  assert.equal((en.match(/<tbody>[\s\S]*?<\/tbody>/)[0].match(/<tr>/g) || []).length, rows.length);
  const url = "https://bartek.lol/teksty/token-worldcup/en/";
  assert.ok(en.includes('rel="canonical" href="' + url + '"'));
  assert.ok((await readFile(new URL("site/sitemap.xml", root), "utf8")).includes("<loc>" + url + "</loc>"));
});

test("worldcup locale controls preserve data and compile the existing renderer", async () => {
  const raw = await readFile(new URL("token-worldcup/token-worldcup.html", root), "utf8");
  const pl = renderWorldcupPolish(raw);
  assert.deepEqual(worldcupData(pl), worldcupData(raw));
  assert.equal((pl.match(/worldcup-i18n:start/g) || []).length, 1);
  assert.match(pl, /--worldcup-link:#075c73/);
  assert.match(pl, /--worldcup-link:#8bdaf0/);
  assert.match(pl, /addEventListener\("storage", syncLanguage\)/);
  assert.match(pl, /button.setAttribute\("aria-label", nativeNames\[locale\]\)/);
  const script = [...pl.matchAll(/<script>([\s\S]*?)<\/script>/gi)].find(match => match[1].includes("worldcup-i18n:start"));
  assert.ok(script);
  assert.doesNotThrow(() => new Function(script[1]));
  const translate = createWorldcupTranslator(WORLD_CUP_TRANSLATIONS);
  assert.equal(translate("GPT-5 · 27 języków", "en"), "GPT-5 · 27 languages");
  assert.equal(translate("  miejsce 2 (remis) ", "ru"), "  место 2 (ничья) ");
  assert.equal(translate("Pełna tabela", "zh"), "完整表格");
  assert.equal(translate("123 tok", "ru"), "123 ток.");
  assert.equal(translate("123 tok", "zh"), "123 Token");
  assert.equal(translate("Tekst referencyjny", "pl"), "Tekst referencyjny");
  assert.equal(translate("95 tokenów · +0% vs EN · indeks 100 · miejsce 2 · GPT-5", "en"), "95 tokens · +0% vs EN · index 100 · rank 2 · GPT-5");
  assert.ok(WORLD_CUP_TRANSLATIONS.every(row => row.length === 4 && row.every(Boolean)));
});
