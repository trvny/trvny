import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const decode = (text) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ({
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
})[entity]);

test('Astro pages publish breadcrumb trails matching their canonical paths', async () => {
  const dist = new URL('../astro/dist/', import.meta.url);
  const issues = (await readdir(new URL('przeglad/', dist), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => `przeglad/${entry.name}/`);
  for (const path of ['lab/', 'about/', 'lab/field-notes/', 'przeglad/', ...issues]) {
    const html = await readFile(new URL(`${path}index.html`, dist), 'utf8');
    const match = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
    assert.ok(match, `${path}: missing structured data`);
    const data = JSON.parse(match[1]);
    assert.equal(data['@type'], 'BreadcrumbList');
    const crumbs = data.itemListElement;
    assert.deepEqual(crumbs.map((item) => item.position), crumbs.map((_, i) => i + 1));
    assert.equal(crumbs[0].item, 'https://bartek.lol/');
    assert.equal(crumbs.at(-1).item, `https://bartek.lol/${path}`);
    if (issues.includes(path)) {
      const metadata = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)]
        .map((script) => JSON.parse(script[1]));
      const article = metadata.find((entity) => entity['@type'] === 'Article');
      assert.equal(article.url, crumbs.at(-1).item);
      assert.equal(article.headline, crumbs.at(-1).name);
      assert.ok(article.author.name && article.publisher.name && article.image, `${path}: incomplete Article`);
      assert.equal(article.datePublished, html.match(/<time datetime="([^"]+)"/)[1]);
    }
    const nav = html.match(/<nav class="crumb"[^>]*>(.*?)<\/nav>/)?.[1];
    assert.ok(nav, `${path}: missing visible breadcrumb`);
    const visible = [...nav.matchAll(/<(a|span)\b([^>]*)>([^<]*)<\/(?:a|span)>/g)];
    assert.equal(visible.length, crumbs.length);
    for (const [index, [, tag, attributes, text]] of visible.entries()) {
      assert.equal(decode(text), crumbs[index].name);
      if (index === visible.length - 1) {
        assert.equal(tag, 'span');
        assert.match(attributes, /aria-current="page"/);
      } else {
        assert.equal(tag, 'a');
        const href = attributes.match(/href="([^"]+)"/)?.[1];
        assert.ok(href);
        assert.equal(new URL(decode(href), 'https://bartek.lol').href, crumbs[index].item);
      }
    }
  }
});
