import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSite } from '../../worker/site.js';

const site = createSite(() => Response.json({ items: [] }));

const root = new URL('../../site/', import.meta.url);
const ctx = { waitUntil() {}, passThroughOnException() {} };

function env() {
  return {
    ASSETS: { async fetch(input) {
      const assetRequest = new Request(input);
      const path = new URL(assetRequest.url).pathname;
      if (path === '/' || path === '/index.html') {
        const html = await readFile(new URL('index.html', root), 'utf8');
        return new Response(assetRequest.method === 'HEAD' ? null : html, { headers: { 'content-type': 'text/html' } });
      }
      if (!['/teksty/posts.json', '/przeglad/index.json', '/przeglad/openapi.json', '/index.md'].includes(path)) {
        return new Response('not found', { status: 404 });
      }
      const contents = await readFile(new URL(path.slice(1), root), 'utf8');
      return new Response(assetRequest.method === 'HEAD' ? null : contents);
    } },
    TVPI_SERVICE: { fetch: () => new Response(null, { status: 503 }) },
    WEATHER_SERVICE: { fetch: () => Response.json({ state: 'test' }) },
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

test('editorial routes require IBC credentials at the canonical Worker entry', async () => {
  for (const path of ['/shitpost/api/posts/gh-123-1', '/api/przeglad/issues/2026-12-01']) {
    assert.equal((await request(path)).status, 401);
    assert.equal((await request(path, {}, 'https://bartek.travny.workers.dev')).status, 403);
    assert.equal((await request(path + '/preview', { method: 'POST' })).status, 401);
  }
  const spec = await request('/przeglad/openapi.json');
  assert.equal(spec.status, 200);
  assert.ok((await spec.json()).paths['/api/przeglad/issues/{date}'].patch);
});

test('compiled router retains Atom, Markdown, legacy redirects and missing paths', async () => {
  const atom = await request('/teksty/feed.xml');
  assert.equal(atom.status, 200);
  assert.match(atom.headers.get('content-type'), /application\/atom\+xml/);
  assert.match(await atom.text(), /<id>https:\/\/bartek\.lol\/teksty\/<\/id>/);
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

test('compiled router serves the Astro home through one combined rewrite', async t => {
  const passes = [];
  class RecordingRewriter {
    selectors = [];
    on(selector) {
      this.selectors.push(selector);
      return this;
    }
    transform(response) {
      passes.push(this.selectors);
      return response;
    }
  }
  const original = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = RecordingRewriter;
  t.after(() => { globalThis.HTMLRewriter = original; });
  for (const path of ['/', '/index.html']) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-language'), 'pl');
    assert.match(await response.text(), /id="featureRail"/);
  }
  assert.equal(passes.length, 2);
  for (const selectors of passes) {
    for (const required of ['.fastext', '#wxtemp']) assert.ok(selectors.includes(required), required);
    for (const id of ['#tvchips', '#tvbig', '#tvcount']) assert.ok(!selectors.includes(id));
  }
});
