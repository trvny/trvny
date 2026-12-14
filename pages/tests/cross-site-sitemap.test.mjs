import test from "node:test";
import assert from "node:assert/strict";
import { crossSiteSitemap } from "../functions/_shared/cross-site-sitemap.js";
import { onRequest } from "../functions/_middleware.js";

test("retired service maps redirect to their own canonical sitemap", async () => {
  for (const host of ["trfny.com", "www.trfny.com", "bartek.lol", "travny.pages.dev", "bartek.travny.workers.dev"]) {
    for (const [service, canonical] of [
      ["feedseek", "rss"], ["codebench", "codebench"], ["docbench", "docbench"],
      ["streambench", "streambench"], ["weather", "weather"],
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const result = await onRequest({
          request: new Request(`https://${host}/sitemaps/${service}.xml?q=1`, { method }),
          next: () => { throw new Error("Unexpected middleware fallback"); },
        });
        assert.equal(result.status, 301);
        assert.equal(result.headers.get("location"), `https://${canonical}.bartek.lol/sitemap.xml?q=1`);
      }
    }
  }
});

test("retired hub maps redirect directly to the canonical sitemap", async () => {
  for (const host of ["bartek.lol", "travny.pages.dev", "trfny.com", "www.trfny.com"]) {
    const base = `https://${host}`;
    for (const path of [
      "/sitemap-index.xml", "/sitemap-cross-site.xml", "/przeglad/sitemap.xml",
      "/sitemap.txt", "/sitemap.json", "/sitemap-atom.xml", "/sitemap-rss.xml",
      "/sitemaps/travny.xml", "/sitemaps/digests.xml",
    ]) {
      const result = await onRequest({
        request: new Request(base + path + "?test=1"),
        next: () => { throw new Error("Unexpected middleware fallback"); },
      });
      assert.equal(result.status, 301);
      assert.equal(result.headers.get("location"), "https://bartek.lol/sitemap.xml?test=1");
    }
  }
});

test("former Reactor sitemap alias points to the mounted archive sitemap", async () => {
  const request = new Request("https://bartek.travny.workers.dev/sitemaps/shitpost.xml?q=1", { method: "HEAD" });
  const result = await crossSiteSitemap({ request }, new URL(request.url));
  assert.equal(result.status, 301);
  assert.equal(result.headers.get("location"), "https://bartek.lol/shitpost/sitemap.xml?q=1");
});

test("Pages alias sitemap redirects to canonical XML for GET and HEAD", async () => {
  for (const method of ["GET", "HEAD"]) {
    const result = await onRequest({
      request: new Request("https://travny.pages.dev/sitemap.xml?test=1", { method }),
      next: () => { throw new Error("Unexpected middleware fallback"); },
    });
    assert.equal(result.status, 301);
    assert.equal(result.headers.get("location"), "https://bartek.lol/sitemap.xml?test=1");
  }
  const url = new URL("https://bartek.lol/sitemap.xml");
  assert.equal(await crossSiteSitemap({ request: new Request(url) }, url), null);
});


test("free Worker sitemap aliases stay on the serving host", async () => {
  const origin = "https://bartek.travny.workers.dev";
  for (const method of ["GET", "HEAD"]) {
    const result = await onRequest({
      request: new Request(`${origin}/sitemap-index.xml?q=1`, { method }),
      next: () => { throw new Error("Unexpected middleware fallback"); },
    });
    assert.equal(result.status, 301);
    assert.equal(result.headers.get("location"), `${origin}/sitemap.xml?q=1`);
    const sitemap = await onRequest({
      request: new Request(`${origin}/sitemap.xml`, { method }),
      next: () => Promise.resolve(new Response(method === "HEAD" ? null : "<urlset/>", {
        headers: { "content-type": "application/xml" },
      })),
    });
    assert.equal(sitemap.status, 200);
    assert.equal(sitemap.headers.get("location"), null);
  }
});
