import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { onRequest } from "../functions/_middleware.ts";

function source(name) {
  return readFile(new URL("../site/" + name, import.meta.url), "utf8");
}

test("Radio Bartek has one indexed canonical landing page and linked machine guide", async () => {
  const [html, md, sitemap, home] = await Promise.all([
    readFile(new URL("../astro/dist/radio/index.html", import.meta.url), "utf8"), source("radio/index.md"),
    source("sitemap.xml"), readFile(new URL("../astro/dist/index.html", import.meta.url), "utf8"),
  ]);
  assert.match(html, /rel="canonical" href="https:\/\/bartek\.lol\/radio\/"/);
  assert.match(html, /name="robots" content="index,follow/);
  assert.match(html, /rel="alternate" type="text\/markdown" href="\/radio\/index\.md"/);
  assert.match(sitemap, /<loc>https:\/\/bartek\.lol\/radio\/<\/loc>/);
  assert.match(home, /id="radio" class="panel radio"/);
  assert.match(home, /<h2 id="radio-heading"><a href="\/radio\/">Radio<\/a><\/h2>/);
  assert.match(home, /<a class="radio-art" data-radio-art href="https:\/\/radio\.bartek\.lol\/" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /<h1><img src="\/radio\/logo-primary\.webp" alt="Radio Bartek" width="937" height="495"><\/h1>/);
  assert.match(html, /<main>[\s\S]*?<section id="radio" class="panel radio"[\s\S]*?<\/main>/);
  assert.equal(html.match(/<audio\b/g)?.length, 1);
  assert.doesNotMatch(html, /data-radio-dock(?:\s|=|>)/);
  assert.match(html, /Original source · CBR\/VBR/);
  assert.match(html, /No live transcoding or normalization/);
  assert.doesNotMatch(html, /A continuous experimental music stream/);
  assert.match(home, /selected>Radio Bartek<\/option>/);
  assert.match(home, /data-logo="https:\/\/bartek\.lol\/radio\/logo\.png"/);
  assert.match(home, /data-radio-open href="https:\/\/radio\.bartek\.lol\/" target="_blank" rel="noopener noreferrer" aria-label="Open full player/);
  assert.doesNotMatch(home, /About Radio Bartek ↗/);
  assert.match(md, /https:\/\/bartek\.lol\/api\/radio-station\?station=travny/);
  const jsonLd = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/);
  assert.ok(jsonLd);
  const graph = JSON.parse(jsonLd[1])["@graph"];
  const service = graph.find(node => node["@type"] === "RadioBroadcastService");
  assert.equal(service["@id"], "https://bartek.lol/radio/#service");
  assert.equal(service.potentialAction.target, "https://radio.bartek.lol/radiobartek.mp3");
  assert.equal(service.isAccessibleForFree, true);
  assert.equal(service.name, "Radio Bartek");
  assert.equal(service.broadcastDisplayName, "Radio Bartek");
  assert.equal(service.logo, "https://bartek.lol/radio/logo.png");
  assert.equal(graph.find(node => node["@type"] === "WebPage").mainEntity["@id"], service["@id"]);
});

test("Radio Bartek branding resolves to assets that bypass the Worker router", async () => {
  const [html, manifestSource, routesSource] = await Promise.all([
    readFile(new URL("../astro/dist/radio/index.html", import.meta.url), "utf8"),
    source("radio/site.webmanifest"), source("_routes.json"),
  ]);
  assert.match(html, /<link rel="icon" href="\/radio\/favicon\.ico">/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/radio\/apple-touch-icon\.png">/);
  assert.match(html, /<link rel="manifest" href="\/radio\/site\.webmanifest">/);
  const socialImage = "https://bartek.lol/radio/og-radio-bartek.png";
  assert.ok(html.includes(`<meta property="og:image" content="${socialImage}">`));
  assert.ok(html.includes(`<meta name="twitter:image" content="${socialImage}">`));
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);

  const manifest = JSON.parse(manifestSource);
  assert.equal(manifest.id, "/radio/");
  assert.equal(manifest.scope, "/radio/");
  assert.equal(manifest.start_url, "/radio/");
  assert.deepEqual(manifest.icons.map(({ purpose, sizes }) => [purpose, sizes]), [
    ["any", "192x192"], ["maskable", "192x192"], ["any", "512x512"], ["maskable", "512x512"],
  ]);
  const assets = new Set([
    ...Array.from(html.matchAll(/(?:href|src)="(\/radio\/[^"\s]+\.(?:png|webp|ico|webmanifest))"/g), match => match[1]),
    ...manifest.icons.map(icon => icon.src),
    new URL(socialImage).pathname,
    "/radio/logo.png",
  ]);
  const { exclude } = JSON.parse(routesSource);
  for (const asset of assets) {
    assert.ok(exclude.includes(asset), asset);
    const bytes = await readFile(new URL(`../site${asset}`, import.meta.url));
    assert.ok(bytes.length > 0, asset);
  }
  assert.ok(!exclude.includes("/radio/*"));
});

test("Radio Bartek discovery links to the existing public metadata API without a new backend", async () => {
  const [short, long, md] = await Promise.all([
    source("llms.txt"), source("llms-full.txt"), source("radio/index.md"),
  ]);
  for (const content of [short, long, md]) {
    assert.ok(content.includes("https://bartek.lol/api/radio-station?station=travny"));
    assert.ok(content.includes("get_travny_radio_now"));
  }
  assert.ok(!md.includes("POST /api/"));
});

test("radio HTML aliases retain their static shell and Markdown discovery headers", async () => {
  const html = await readFile(new URL("../astro/dist/radio/index.html", import.meta.url), "utf8");
  const headers = {
    "content-type": "text/html",
    "content-language": "en",
    link: '</radio/index.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"',
  };
  for (const path of ["/radio", "/radio/", "/radio/index.html"]) {
    const response = await onRequest({
      request: new Request(`https://bartek.lol${path}`),
      next: () => new Response(html, { headers }),
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), html);
    assert.equal(response.headers.get("content-language"), "en");
    assert.equal(response.headers.get("link"), headers.link);
    assert.match(response.headers.get("vary"), /Accept/i);
  }
});
