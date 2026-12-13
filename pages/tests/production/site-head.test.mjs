import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { attribute, canonicalSearchPath, collectSearchPages } from '../../scripts/build-search.mjs';
const site = new URL('../../site/', import.meta.url);

test('published sitemap pages have canonical metadata, icons and shared local fonts', async () => {
  const sitemap = await readFile(new URL('sitemap.xml', site), 'utf8');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]));
  const pages = (await collectSearchPages(fileURLToPath(site)))
    .map(({ path }) => path).filter(path => !/^\/przeglad\/.+/.test(path));
  assert.deepEqual(urls.map(url => url.pathname), pages);
  for (const url of urls) {
    assert.equal(url.origin, 'https://bartek.lol');
    const path = url.pathname;
    const file = path.endsWith('/') ? `${path.slice(1)}index.html` : `${path.slice(1)}.html`;
    const html = await readFile(new URL(file, site), 'utf8');
    assert.equal(canonicalSearchPath(html, file), path);
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, path);
    const tags = [...head.matchAll(/<(?:meta|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(match => match[0]);
    assert.equal([...head.matchAll(/<title>[^<]+<\/title>/gi)].length, 1, path);
    const meta = name => tags.filter(tag => attribute(tag, 'name')?.toLowerCase() === name);
    const description = meta('description');
    assert.equal(description.length, 1, path);
    assert.ok(attribute(description[0], 'content')?.trim(), path);
    assert.ok(meta('robots').length <= 1, path);
    const icons = tags.filter(tag => attribute(tag, 'rel')?.toLowerCase().split(/\s+/).includes('icon'));
    assert.ok(icons.length, path);
    for (const icon of icons) {
      const href = attribute(icon, 'href');
      assert.ok(href, path);
      if (href.startsWith('data:')) continue;
      const asset = new URL(href, url);
      assert.equal(asset.origin, url.origin, path);
      assert.ok((await readFile(new URL(asset.pathname.slice(1), site))).length, href);
    }
    const nav = tags.filter(tag => /^\/assets\/nav\.css\?v=\d+$/.test(attribute(tag, 'href') || ''));
    assert.equal(nav.length, 1, path);
    assert.equal(attribute(nav[0], 'rel'), 'stylesheet', path);
    assert.doesNotMatch(head, /fonts\.(?:googleapis|gstatic)\.com/, path);
  }
});

test('Hub footer offers canonical Google Favorites without external script', async () => {
  const html = await readFile(new URL('index.html', site), 'utf8');
  const link = '<a class="google-favorites" href="https://www.google.com/preferences/favorites?q=bartek.lol"';
  assert.ok(html.includes(link));
  assert.equal(html.split(link).length, 2);
  assert.match(html, /<footer>[\s\S]*Add to favorites on Google[\s\S]*<\/footer>/);
  assert.doesNotMatch(html, /news\.google\.com\/swg\//);
});
