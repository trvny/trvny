import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { canonicalSearchPath } from '../../scripts/build-search.mjs';

const site = new URL('../../site/', import.meta.url);

function attribute(tag, name) {
  const match = [...tag.matchAll(/\s+([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
    .find(parts => parts[1].toLowerCase() === name);
  return match?.slice(2).find(value => value !== undefined);
}

test('published sitemap pages have canonical metadata, icons and shared local fonts', async () => {
  const sitemap = await readFile(new URL('sitemap.xml', site), 'utf8');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]));
  assert.ok(urls.length);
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
