import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pageShellHead } from "../functions/_shared/page-shell.ts";
import { buildApiCatalog } from "../scripts/build-api-catalog.mjs";
import { staticHeaders } from "../scripts/build-static-shell.mjs";
import { catalogue } from "../functions/badge/[[path]].ts";
import { onRequest } from "../functions/_middleware.ts";

test("ARD manifest advertises real, well-formed public capability URLs", async () => {
  const catalog = JSON.parse(await readFile(new URL("../site/.well-known/ard.json", import.meta.url), "utf8"));
  assert.equal(catalog.specVersion, "0.9");
  assert.equal(catalog.host.identifier, "bartek.lol");
  assert.ok(catalog.entries.length >= 9);
  const ids = new Set();
  for (const entry of catalog.entries) {
    assert.match(entry.identifier, /^urn:air:bartek\.lol:/);
    assert.ok(!ids.has(entry.identifier), entry.identifier);
    ids.add(entry.identifier);
    assert.match(entry.type, /^[a-z]+\/[a-z0-9.+-]+$/);
    const url = new URL(entry.url);
    assert.equal(url.protocol, "https:");
    assert.ok(url.hostname.includes("."), entry.url);
    assert.ok(url.pathname.length > 1, entry.url);
    assert.ok(!("data" in entry), "one delivery method per entry");
    assert.ok(Array.isArray(entry.representativeQueries), entry.identifier);
    assert.ok(entry.representativeQueries.length >= 2, entry.identifier);
    assert.ok(entry.representativeQueries.every(q => typeof q === "string" && q.trim().length > 5));
  }
  assert.ok(catalog.entries.some(e => e.url === "https://bartek.lol/teksty/feed.xml" && e.type === "application/atom+xml"));
  assert.ok(catalog.entries.some(e => e.url === "https://tvpi.bartek.lol/playlist.m3u" && e.type === "application/x-mpegurl"));
  const build = await readFile(new URL("../build.sh", import.meta.url), "utf8");
  assert.match(build, /^cp site\/\.well-known\/ard\.json site\/\.well-known\/ai-catalog\.json$/m);
  const guide = await readFile(new URL("../site/llms.txt", import.meta.url), "utf8");
  assert.match(guide, /\.well-known\/ard\.json/);
  assert.match(pageShellHead("/", "home"), /rel="ard"[^>]+href="\/\.well-known\/ard\.json"/);
  const headers = staticHeaders();
  assert.match(headers, /\/teksty\/githubowa-kraina\/atlas\.json\n  Content-Type: application\/json; charset=utf-8\n  Access-Control-Allow-Origin: \*/);
  assert.match(headers, /\/\.well-known\/ard\.json\n  Content-Type: application\/ard\+json/);
  assert.match(headers, /\/\.well-known\/ai-catalog\.json\n  Content-Type: application\/ai-catalog\+json/);
});

test("Pages Functions returns real discovery content types, CORS and HEAD", async () => {
  for (const [path, mediaType] of [
    ["/.well-known/api-catalog", 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'],
    ["/.well-known/ard.json", "application/ard+json"],
    ["/openapi.json", "application/json"],
    ["/przeglad/openapi.json", "application/json"],
    ["/przeglad/magazine.schema.json", "application/schema+json"],
    ["/przeglad/llms.txt", "text/plain"],
    ["/.well-known/ai-catalog.json", "application/ai-catalog+json"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await onRequest({
        request: new Request("https://bartek.lol" + path, { method }),
        next: async () => Response.json({ catalog: true }),
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), mediaType + "; charset=utf-8");
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      if (path === "/.well-known/api-catalog") {
        assert.equal(response.headers.get("link"), '</.well-known/api-catalog>; rel="api-catalog"');
        assert.equal(response.headers.get("x-robots-tag"), "noindex, follow");
      }
      assert.equal(await response.text(), method === "HEAD" ? "" : '{"catalog":true}');
    }
  }
});

test("RFC 9727 catalog projects public ARD APIs and delegates service catalogs", async () => {
  const ard = JSON.parse(await readFile(new URL("../site/.well-known/ard.json", import.meta.url), "utf8"));
  const spec = JSON.parse(await readFile(new URL("../astro/public/przeglad/openapi.json", import.meta.url), "utf8"));
  const { linkset } = buildApiCatalog(ard, spec);
  const root = linkset[0];
  assert.equal(root.anchor, "https://bartek.lol/.well-known/api-catalog");
  assert.deepEqual(root["api-catalog"].map(e => e.href), [
    "https://rss.bartek.lol/.well-known/api-catalog",
    "https://bartek.lol/shitpost/.well-known/api-catalog",
    "https://streambench.bartek.lol/.well-known/api-catalog",
    ...["weather", "tvpi", "feeds", "kanarek", "status", "spacemolt"].map(host => "https://" + host + ".bartek.lol/.well-known/api-catalog"),
  ]);
  assert.equal(new Set(root.item.map(e => e.href)).size, root.item.length);
  assert.ok(root.item.some(e => e.href === "https://bartek.lol/api/przeglad/submissions"));
  assert.ok(root.item.every(e => !/moderation|inbox|openapi\.json/.test(e.href)));
  assert.equal(linkset.find(e => e.anchor.endsWith("/api/przeglad/submissions"))["service-desc"][0].href, "https://bartek.lol/przeglad/openapi.json");
  assert.ok(staticHeaders().includes('  Link: </.well-known/api-catalog>; rel="api-catalog"'));
  assert.ok(pageShellHead("/", "home").includes('rel="api-catalog"'));
});

async function file(name) {
  return JSON.parse(await readFile(new URL(name, import.meta.url), "utf8"));
}

test("remote cards and API descriptions point at service owners", async () => {
  const ard = await file("../site/.well-known/ard.json");
  const hub = await file("../site/openapi.json");
  const { linkset } = buildApiCatalog(ard, await file("../astro/public/przeglad/openapi.json"));
  const cards = ard.entries.filter(e => e.type === "application/mcp-server-card+json");
  assert.deepEqual(cards.map(e => new URL(e.url).hostname), ["rss.bartek.lol", "status.bartek.lol", "spacemolt.bartek.lol"]);
  for (const service of linkset.slice(1)) {
    const target = new URL(service.anchor);
    const spec = new URL(service["service-desc"][0].href);
    assert.equal(spec.origin, target.origin);
    if (spec.href === "https://bartek.lol/openapi.json") assert.ok(hub.paths[target.pathname]?.get);
  }
  assert.equal(hub.openapi, "3.1.0");
  assert.deepEqual(hub.security, [{}]);
  const { properties } = hub.paths["/badge/index.json"].get.responses[200].content["application/json"].schema;
  const badges = catalogue();
  for (const key of ["badges", "palette"]) assert.ok(badges[key].length <= properties[key].maxItems);
  assert.ok(Object.keys(hub.paths).every(path => !/admin|__hub|inbox/.test(path)));
});

test("the third-party agent script stays off pages with secrets or local-only data", () => {
  for (const path of ["/", "/teksty/", "/lab/"]) {
    assert.match(pageShellHead(path), /<script src="https:\/\/cdn\.nekuda\.ai[^>]+ async><\/script>/);
  }
  const free = ["/przeglad", "/przeglad/inbox/", "/przeglad/2026-12-31/", "/przeglad%2Finbox", "//przeglad/inbox",
    "/Przeglad/inbox", "/papagenerator/", "/lab/tokenizer/", "/lab/tokenizer"];
  for (const path of free) assert.doesNotMatch(pageShellHead(path), /nekuda/, path);
  assert.doesNotMatch(pageShellHead("/x", "papagenerator"), /nekuda/);
  // Private-input pages skip the client router, so Astro loads them as a fresh document.
  const source = name => readFileSync(new URL(`../astro/src/${name}`, import.meta.url), "utf8");
  assert.match(source("pages/przeglad/inbox.astro"), /<DigestLayout [^>]*freshDocument/);
  assert.match(source("pages/lab/tokenizer.astro"), /<LabLayout [^>]*freshDocument/);
  for (const layout of ["DigestLayout", "LabLayout"]) {
    assert.match(source(`layouts/${layout}.astro`), /\{freshDocument \? null : <RadioRouter \/>\}/);
  }
});
