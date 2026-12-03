import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import site from '../../worker/site.js';

const root = new URL('../../site/', import.meta.url);
const ctx = { waitUntil() {}, passThroughOnException() {} };

function env() {
  return {
    ASSETS: { async fetch(input) {
      const request = new Request(input);
      const path = new URL(request.url).pathname;
      if (!['/teksty/posts.json', '/przeglad/index.json', '/index.md'].includes(path)) {
        return new Response('not found', { status: 404 });
      }
      const contents = await readFile(new URL(path.slice(1), root), 'utf8');
      return new Response(request.method === 'HEAD' ? null : contents);
    } },
    WEATHER_SERVICE: { fetch: () => Response.json({ state: 'test' }) },
    REACTOR_SERVICE: { fetch: () => Response.json({ items: [] }) },
  };
}

function request(path, options = {}, origin = 'https://bartek.lol') {
  return site.fetch(new Request(origin + path, options), env(), ctx);
}

test('compiled Pages router delegates APIs in-process', async () => {
  const weather = await request('/weather');
  assert.equal(weather.status, 200);
  assert.equal(weather.headers.get('x-travny-backend'), 'worker');
  assert.deepEqual(await weather.json(), { state: 'test' });
  const head = await request('/weather', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await request('/weather', { method: 'POST' })).status, 405);
  const badge = await request('/badge/index.json');
  assert.equal(badge.status, 200);
  assert.equal(badge.headers.get('x-travny-backend'), 'worker');
  assert.ok((await badge.json()).badges.length);
  const station = await request('/api/radio-station?station=invalid');
  assert.equal(station.status, 400);
});

test('compiled router retains Atom, Markdown, legacy redirects and missing paths', async () => {
  const atom = await request('/teksty/feed.xml');
  assert.equal(atom.status, 200);
  assert.match(atom.headers.get('content-type'), /application\/atom\+xml/);
  assert.match(await atom.text(), /<id>https:\/\/trfny\.com\/teksty\/<\/id>/);
  const markdown = await request('/', { headers: { accept: 'text/markdown' } });
  assert.equal(markdown.status, 200);
  assert.match(markdown.headers.get('content-type'), /text\/markdown/);
  assert.match(markdown.headers.get('vary'), /Accept/i);
  for (const origin of ['https://bartek.lol', 'https://bartek.travny.workers.dev']) {
    const canonical = '<https://bartek.lol/>; rel="canonical"';
    const direct = await request('/index.md', { method: 'HEAD' }, origin);
    const negotiated = await request('/', { headers: { accept: 'text/markdown' } }, origin);
    assert.equal(direct.status, 200);
    assert.equal(await direct.text(), '');
    assert.ok(direct.headers.get('link')?.includes(canonical));
    assert.ok(negotiated.headers.get('link')?.includes(canonical));
  }
  const redirect = await request('/sitemap.xml?q=1', {}, 'https://travny.pages.dev');
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), 'https://bartek.lol/sitemap.xml?q=1');
  const favicon = await request('/favicon.ico');
  assert.equal(favicon.status, 302);
  assert.equal(favicon.headers.get('location'), 'https://bartek.lol/assets/icon-96.png');
  assert.equal((await request('/missing-test-route')).status, 404);
});
