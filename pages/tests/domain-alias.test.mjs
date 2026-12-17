import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../functions/_middleware.js";

test("custom domain aliases redirect to the durable hub", async () => {
  for (const origin of ["https://travny.pages.dev", "http://travny.pages.dev", "https://www.bartek.lol"]) {
    for (const [path, target] of [
      ["/", "https://bartek.lol/"],
      ["/index.html", "https://bartek.lol/index.html"],
      ["/robots.txt", "https://bartek.lol/robots.txt"],
      ["/sitemap.xml", "https://bartek.lol/sitemap.xml"],
      ["/tv/?channel=tvp1", "https://bartek.lol/tv/?channel=tvp1"],
      ["/llms.txt", "https://bartek.lol/llms.txt"],
      ["/api/radio-station?station=travny", "https://bartek.lol/api/radio-station?station=travny"],
      ["/api/radio-now", "https://bartek.lol/api/radio-now"],
      ["//example.com/path", "https://bartek.lol//example.com/path"],
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const result = await onRequest({
          request: new Request(origin + path, { method }),
          next: () => { throw new Error("alias must not read hub assets"); },
        });
        assert.equal(result.status, 301);
        assert.equal(result.headers.get("location"), target);
      }
    }
  }
});

test("canonical hub and preview sitemaps stay outside alias routing", async () => {
  for (const host of ["bartek.lol", "preview.travny.pages.dev"]) {
    const result = await onRequest({
      request: new Request(`https://${host}/sitemap.xml`),
      next: async () => new Response("hub sitemap", { headers: { "content-type": "application/xml" } }),
    });
    assert.equal(await result.text(), "hub sitemap");
    assert.equal(result.headers.get("x-robots-tag"), host.startsWith("preview.") ? "noindex, follow" : null);
  }
});

test("retired Feedseek short links stay missing on the hub", async () => {
  for (const path of ["/feeds", "/feeds/reader/", "/f/example.xml"]) {
    const original = new Response("Not found", { status: 404 });
    const result = await onRequest({
      request: new Request("https://bartek.lol" + path),
      next: async () => original,
    });
    assert.equal(result, original);
  }
});
