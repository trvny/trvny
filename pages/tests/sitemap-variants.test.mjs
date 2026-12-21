import test from "node:test";
import assert from "node:assert/strict";
import { pruneDigestEntries } from "../scripts/sitemap-variants.mjs";

test("rebuilding keeps digest rows with lastmod and drops foreign hosts", () => {
  const archive = "  <url><loc>https://bartek.lol/przeglad/</loc></url>\r\n";
  const stale = "  <url><loc>https://bartek.lol/przeglad/2026-11-23/</loc><lastmod>2026-11-23</lastmod></url>\r\n";
  const alias = "  <url>\r\n    <loc>https://travny.pages.dev/przeglad/2026-11-23/</loc>\r\n  </url>\r\n";
  const retained = "  <url><loc>https://bartek.lol/teksty/?a=1&amp;b=2</loc><lastmod>2026-11-01</lastmod></url>\r\n";
  const foreign = "  <url><loc>https://codebench.bartek.lol/</loc></url>\r\n";
  const expected = "<urlset>\r\n" + stale + archive + retained + "</urlset>\r\n";
  const original = "<urlset>\r\n" + stale + archive + alias + foreign + retained + "</urlset>\r\n";
  assert.equal(pruneDigestEntries(original), expected);
  assert.equal(pruneDigestEntries(expected), expected);
});

test("tracked hub sitemap contains canonical host URLs only", async () => {
  const { readFile } = await import("node:fs/promises");
  const xml = await readFile(new URL("../site/sitemap.xml", import.meta.url), "utf8");
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url));
  assert.ok(urls.length > 0);
  assert.ok(urls.every(url => url.origin === "https://bartek.lol"));
});
