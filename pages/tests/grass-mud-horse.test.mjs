import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { onRequest } from "../functions/_middleware.js";
import { pageSeoHead } from "../functions/_shared/page-seo.js";

const root = new URL("../site/", import.meta.url);
const origin = "https://bartek.lol";
const articlePath = "/teksty/grass-mud-horse/";
const oldPath = "/teksty/grass-mud-horse-pl/";

test("the Grass Mud Horse catalog and sitemap expose one bilingual publication", async () => {
  const posts = JSON.parse(await readFile(new URL("teksty/posts.json", root), "utf8"));
  const entries = posts.filter((post) => post.slug.includes("grass-mud-horse"));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].slug, "grass-mud-horse");
  const sitemap = await readFile(new URL("sitemap.xml", root), "utf8");
  assert.ok(sitemap.includes(`<loc>${origin}${articlePath}</loc>`));
  assert.ok(!sitemap.includes(`<loc>${origin}${oldPath}</loc>`));
  const trail = pageSeoHead(articlePath);
  assert.match(trail, /Alpaka, krab i Wielki Harmonizator/u);
  assert.doesNotMatch(trail, /grass-mud-horse-pl/u);
});

test("the native Astro HTML retains both complete narratives and language switching", async () => {
  const html = await readFile(new URL("../astro/dist/teksty/grass-mud-horse/index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("assets/grass-mud-horse.css", root), "utf8");
  assert.match(html, /<link rel="canonical" href="https:\/\/bartek\.lol\/teksty\/grass-mud-horse\/">/u);
  assert.match(html, /"inLanguage":\["en","pl"\]/u);
  assert.match(html, /id="lang-en"[^>]+checked/u);
  assert.match(html, /id="lang-pl"/u);
  assert.match(html, /data-version="en"/u);
  assert.match(html, /data-version="pl"/u);
  assert.match(html, /Wyhoduj alpakę/u);
  assert.match(html, /The animal that shouldn't exist/u);
  assert.match(html, /I kto powiedział, że językoznawstwo musi być nudne/u);
  assert.match(html, /The internet, against all odds/u);
  assert.match(css, /#lang-pl:checked ~ \.language-versions/u);
  assert.match(css, /#lang-en:checked ~ \.language-versions/u);
  for (const part of ["prologue", "crab", "swearing", "scripts", "epilogue", "sources"]) {
    assert.ok(html.includes(`id="en-${part}"`));
    assert.ok(html.includes(`id="pl-${part}"`));
    assert.ok(html.includes(`href="#en-${part}"`));
    assert.ok(html.includes(`href="#pl-${part}"`));
  }
});

test("old Polish URLs permanently redirect to the single article in Polish", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const legacyPath of [oldPath, oldPath.slice(0, -1), oldPath + "index.html"]) {
      const request = new Request(origin + legacyPath + "?utm_source=bookmark", { method });
      const response = await onRequest({ request, next: () => { throw new Error("legacy path reached static assets"); } });
      assert.equal(response.status, 301);
      assert.equal(response.headers.get("location"), origin + articlePath + "?utm_source=bookmark&lang=pl");
    }
  }
});

test("the article owns its shell; only explicit Polish requests need a language rewrite", async t => {
  const html = await readFile(new URL("../astro/dist/teksty/grass-mud-horse/index.html", import.meta.url), "utf8");
  const selectors = [];
  class LanguageRewriter {
    output = html;
    on(selector, handler) {
      selectors.push(selector);
      const target = selector === "html" ? /<html\b[^>]*>/ : new RegExp('<input[^>]*id="' + selector.slice(1) + '"[^>]*>');
      const tag = this.output.match(target)?.[0];
      assert.ok(tag, selector);
      let updated = tag;
      handler.element({
        setAttribute(name, value) {
          if (name === "lang") {
            assert.equal(value, "pl");
            updated = tag.replace('lang="en"', 'lang="pl"');
          } else {
            assert.equal(name, "checked");
            assert.equal(value, "");
            updated = tag.replace(/>$/, ' checked="">');
          }
        },
        removeAttribute(name) {
          assert.equal(name, "checked");
          updated = tag.replace(/\schecked(?:="")?/, "");
        },
      });
      this.output = this.output.replace(tag, updated);
      return this;
    }
    transform(response) {
      return new Response(this.output, response);
    }
  }
  const original = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = LanguageRewriter;
  t.after(() => { globalThis.HTMLRewriter = original; });
  for (const path of [articlePath, articlePath.slice(0, -1), articlePath + "index.html"]) {
    for (const query of ["", "?lang=en", "?lang=pl"]) {
      const response = await onRequest({
        request: new Request(`${origin}${path}${query}`),
        next: () => new Response(html, { headers: { "content-type": "text/html" } }),
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-language"), query === "?lang=pl" ? "pl" : "en");
      const body = await response.text();
      if (query === "?lang=pl") {
        assert.match(body, /<html lang="pl">/);
        assert.doesNotMatch(body, /id="lang-en"[^>]+checked/);
        assert.match(body, /id="lang-pl"[^>]+checked/);
      } else {
        assert.equal(body, html);
      }
    }
  }
  assert.deepEqual(selectors, Array.from({ length: 3 }, () => ["html", "#lang-en", "#lang-pl"]).flat());
  assert.equal(html.match(/id="trvny-nav-toggle"/g)?.length, 1);
  assert.equal(html.match(/rel="alternate" type="application\/atom\+xml"/g)?.length, 1);
});
