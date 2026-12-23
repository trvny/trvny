import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { pageSeoHead } from "../functions/_shared/page-seo.ts";
import { onRequest } from "../functions/_middleware.ts";
import { STATIC_PAGES, renderStaticShell } from "../scripts/build-static-shell.mjs";

function crumbs(path) {
  const html = pageSeoHead(path);
  const tag = '<script type="application/ld+json">';
  const begin = html.indexOf(tag);
  if (begin === -1) return null;
  const from = begin + tag.length;
  return JSON.parse(html.slice(from, html.indexOf("</script>", from)));
}

function parseUserAgents(block) {
  return block
    .map(line => /^\s*user-agent:\s*(.*?)\s*$/i.exec(line)?.[1]?.trim().toLowerCase())
    .filter(Boolean);
}

test("Astro Lab canonical URLs and discovery routes agree", async () => {
  const sitemap = await readFile(new URL("../site/sitemap.xml", import.meta.url), "utf8");
  const guides = [
    await readFile(new URL("../site/llms.txt", import.meta.url), "utf8"),
    await readFile(new URL("../site/llms-full.txt", import.meta.url), "utf8"),
  ];
  const lab = await readFile(new URL("../astro/dist/lab/index.html", import.meta.url), "utf8");
  const labUrl = "https://bartek.lol/lab/";
  assert.ok(lab.includes(`<link rel="canonical" href="${labUrl}"`), "canonical missing: /lab/");
  assert.ok(lab.includes(`<meta property="og:url" content="${labUrl}"`), "OG URL missing: /lab/");
  assert.match(lab, /<html lang="en">/);
  assert.match(lab, /<meta name="robots" content="index,follow"/);
  assert.ok(sitemap.includes(`<loc>${labUrl}</loc>`), "sitemap missing: /lab/");
  assert.ok(guides[1].split(/\r?\n/).some(line => line.trimEnd().endsWith(labUrl)), "full LLM guide missing: /lab/");

  // Field notes: working notebook, linked from the lab but not indexed or advertised.
  const notesUrl = "https://bartek.lol/lab/field-notes/";
  const notes = await readFile(new URL("../astro/dist/lab/field-notes/index.html", import.meta.url), "utf8");
  assert.match(notes, /<meta name="robots" content="noindex,follow"/);
  assert.ok(!notes.includes('rel="canonical"'), "noindex page must not declare a canonical");
  assert.ok(!sitemap.includes(notesUrl), "noindex page listed in sitemap");
  for (const guide of guides) assert.ok(!guide.includes(notesUrl), "noindex page listed in LLM guide");
  assert.ok(lab.includes('href="/lab/field-notes/"'), "lab must still link the notes");
});

test("breadcrumb trails reflect the public page hierarchy", () => {
  const schema = crumbs("/teksty/grass-mud-horse/");
  assert.equal(schema["@type"], "BreadcrumbList");
  assert.deepEqual(schema.itemListElement.map(({ position, name, item }) => [position, name, item]), [
    [1, "TRAVNY", "https://bartek.lol/"],
    [2, "Teksty", "https://bartek.lol/teksty/"],
    [3, "Alpaka, krab i Wielki Harmonizator", "https://bartek.lol/teksty/grass-mud-horse/"],
  ]);
});

test("canonicalized route aliases share one trail", () => {
  assert.deepEqual(crumbs("/teksty/token-worldcup/"), crumbs("/teksty/token-worldcup/token-worldcup.html"));
  assert.deepEqual(crumbs("/teksty/grass-mud-horse/index.html"), crumbs("/teksty/grass-mud-horse"));
  assert.equal(pageSeoHead("/teksty/grass-mud-horse-pl/"), "");
  assert.equal(pageSeoHead("/"), "");
  assert.equal(pageSeoHead("/does-not-exist"), "");
});

test("effort matrix is noindex with a distinct breadcrumb", async () => {
  const url = "https://bartek.lol/teksty/token-worldcup/effort-matrix";
  const tags = pageSeoHead("/teksty/token-worldcup/effort-matrix");
  assert.equal(tags, pageSeoHead("/teksty/token-worldcup/effort-matrix.html"));
  assert.ok(tags.includes('<meta name="robots" content="noindex,follow">'));
  assert.ok(!tags.includes('rel="canonical"'), "noindex page must not declare a canonical");
  const schema = crumbs("/teksty/token-worldcup/effort-matrix");
  assert.equal(schema.itemListElement.length, 4);
  assert.equal(schema.itemListElement.at(-1).item, url);
  assert.ok(!pageSeoHead("/teksty/token-worldcup/").includes("noindex"));
  const sitemap = await readFile(new URL("../site/sitemap.xml", import.meta.url), "utf8");
  assert.ok(!sitemap.includes("effort-matrix"), "noindex page listed in sitemap");
  for (const name of ["llms.txt", "llms-full.txt"]) {
    const guide = await readFile(new URL(`../site/${name}`, import.meta.url), "utf8");
    assert.ok(!guide.includes("effort-matrix"), `noindex page listed in ${name}`);
  }
  assert.deepEqual(crumbs("/teksty/githubowa-kraina/universe"), crumbs("/teksty/githubowa-kraina/universe.html"));
});

test("robots normalize user-agent tokens with case and spacing variations", () => {
  const variants = ["User-agent: GPTBot", "  user-agent:  gPtBoT  ", "USER-AGENT:\tGPTBot"];
  assert.deepEqual(parseUserAgents(variants), ["gptbot", "gptbot", "gptbot"]);
  assert.deepEqual(parseUserAgents(["  User-agent: *  ", "Allow: /"]), ["*"]);
});

test("robots explicitly allow mainstream search and Mistral agents", async () => {
  const robots = await readFile(new URL("../site/robots.txt", import.meta.url), "utf8");
  const groups = robots.split(/\r?\n\s*\r?\n/).map(block => block.split(/\r?\n/));
  const crawlers = [
    "GPTBot",
    "Claude-Agent",
    "Claude-Web",
    "Google-Agent",
    "Googlebot-Mobile",
    "APIs-Google",
    "QwantBot",
    "SeznamBot",
    "MojeekBot",
    "SeekportBot",
    "search.marginalia.nu",
    "PerplexityBot",
    "Perplexity-User",
    "KimiBot",
    "Kimi-SearchBot",
    "Kimi-User",
    "Meta-WebIndexer",
    "Meta-ExternalFetcher",
    "Meta-ExternalAgent",
    "Meta-ExternalAds",
    "facebookexternalhit",
    "HatchFeed",
    "Googlebot",
    "Googlebot-News",
    "Googlebot-Image",
    "Googlebot-Video",
    "GoogleOther",
    "GoogleOther-Image",
    "GoogleOther-Video",
    "Google-InspectionTool",
    "DuckDuckBot",
    "YandexBot",
    "YandexFavicons",
    "CCBot",
    "SemanticScholarBot",
    "MistralAI-Index",
    "MistralAI-Training",
    "MistralAI-User",
  ];
  for (const crawler of crawlers) {
    const matches = groups.filter(group => parseUserAgents(group).includes(crawler.toLowerCase()));
    assert.equal(matches.length, 1, `crawler group missing or duplicated: ${crawler}`);
    assert.ok(matches[0].includes("Allow: /"), `crawler not allowed: ${crawler}`);
    assert.ok(!matches[0].some(line => /^\s*disallow:/i.test(line)), `crawler disallowed: ${crawler}`);
    assert.ok(matches[0].includes("Content-Signal: ai-train=yes, search=yes, ai-input=yes"));
  }
  const declared = groups.flatMap(group => parseUserAgents(group));
  assert.equal(declared.length, new Set(declared).size, "duplicate user-agent tokens");
  const wildcard = groups.filter(group => parseUserAgents(group).includes("*"));
  assert.equal(wildcard.length, 1, "wildcard group missing or duplicated");
  assert.ok(wildcard[0].includes("Allow: /"));
  assert.ok(!wildcard[0].some(line => /^\s*disallow:/i.test(line)));
  assert.ok(wildcard[0].includes("Content-Signal: ai-train=yes, search=yes, ai-input=yes"));
  assert.deepEqual(robots.match(/^Sitemap:.*$/gm), [
    "Sitemap: https://bartek.lol/sitemap.xml",
    "Sitemap: https://bartek.lol/shitpost/sitemap.xml",
  ]);
});


test("the old Lab privacy URL still links directly to the policy", async () => {
  const response = await onRequest({
    request: new Request("https://bartek.lol/lab/privacy/?from=tool"),
    next: () => { throw new Error("privacy alias must redirect"); },
  });
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://bartek.lol/about/?from=tool#privacy");
});

test("retired About routes redirect to canonical equivalents", async () => {
  for (const [path, target] of [["/lab/about", "/about/"], ["/lab/about/", "/about/"], ["/lab/about/index.html", "/about/"], ["/lab/about/index.md", "/about/index.md"]]) {
    const response = await onRequest({
      request: new Request("https://bartek.lol" + path + "?from=old"),
      next: () => { throw new Error("About alias must redirect"); },
    });
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), "https://bartek.lol" + target + "?from=old");
  }
});

test("hub catalog matches visible shortcuts and creator identity", async () => {
  const html = await readFile(new URL("../astro/dist/index.html", import.meta.url), "utf8");
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])["@graph"];
  const site = graph.find(node => node["@type"] === "WebSite");
  const list = graph.find(node => node["@type"] === "ItemList");
  const nav = html.match(/<nav class="fastext"[^>]*>([\s\S]*?)<\/nav>/)[1];
  const tiles = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>[^<]*<small>([^<]+)<\/small><\/a>/g)];
  const links = tiles.map(match => new URL(match[1], site.url).href);
  assert.ok(links.length > 0, "home shortcuts are empty");
  assert.ok(!links.includes(site.url + "papagenerator/"));
  const badgePage = STATIC_PAGES.find(page => page.path === "/badges/");
  const badgeSource = await readFile(new URL("../" + badgePage.source, import.meta.url), "utf8");
  const rendered = renderStaticShell(badgeSource, badgePage);
  const menuLinks = [...rendered.matchAll(/<a class="trvny-nav-link" href="([^"]+)"/g)].map(match => match[1]);
  assert.equal(menuLinks.at(-1), "/about/");
  assert.ok(menuLinks.includes("/papagenerator/"));
  assert.equal(site.mainEntity["@id"], list["@id"]);
  const creator = graph.find(node => node["@type"] === "Person" && node["@id"] === site.creator["@id"]);
  const footer = html.match(/<footer>([\s\S]*?)<\/footer>/)[1];
  const bylineMarkup = /<!--[\s\S]*?-->|<span id="creator" lang="en">([^<]+)<a href="([^"]+)" rel="author">GitHub<\/a>\s*<\/span>/g;
  const [, byline, profile] = [...footer.matchAll(bylineMarkup)].find(match => match[1]);
  assert.equal(creator.name, "Bartek");
  assert.equal(creator.url, site.url + "about/");
  assert.deepEqual(creator.alternateName, ["TRAVNY", "trvny", "travny"]);
  assert.deepEqual(site.alternateName, ["trvny", "travny"]);
  assert.deepEqual(creator.sameAs, ["https://github.com/trvny"]);
  assert.equal(byline.trim(), `${creator.name} · ${creator.description}`);
  assert.equal(profile, creator.sameAs[0]);
  assert.deepEqual(list.itemListElement.map(entry => entry.item.url), links);
  assert.deepEqual(list.itemListElement.map(entry => entry.position), links.map((_, i) => i + 1));
  for (const [i, { item }] of list.itemListElement.entries()) {
    assert.equal(item.creator["@id"], site.creator["@id"]);
    assert.equal(item.description, tiles[i][2], item.name);
  }
});
