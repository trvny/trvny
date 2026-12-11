import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createTestHarness } from 'wrangler';
import { PUBLIC_ORIGIN, LEGACY_ORIGIN, HUB_ORIGIN, HUB_REACTOR_PATH } from '../urls.mjs';

test('compiled Reactor preserves routing, bindings and server-rendered pages', async () => {
  const configPath = './dist/server/wrangler.json';
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(config.name, 'shitpost-reactor');
  assert.deepEqual(config.r2_buckets, [{ binding: 'FEED', bucket_name: 'shitpost-reactor' }]);
  assert.equal(config.kv_namespaces.length, 0);
  assert.ok(!('images' in config));
  const server = createTestHarness({ workers: [{ configPath }] });
  try {
    await server.listen();
    const worker = server.getWorker(config.name);
    const { FEED } = await worker.getEnv();
    const id = 'gh-123-1';
    const published_at = '2026-01-01T00:00:00.000Z';
    const post = {
      id, published_at, generated_at: published_at,
      url: `${LEGACY_ORIGIN}/posts/${id}`,
      provider: 'test', model: 'test', schema_version: 2,
      content: { kind: 'text', text: 'Smoke <script>alert(1)</script>' },
    };
    await FEED.put(`posts/${id}.json`, JSON.stringify(post));
    await FEED.put('index.json', JSON.stringify([{ id, published_at }]), {
      customMetadata: { archive_index_version: '2' },
    });
    const reader = HUB_ORIGIN + HUB_REACTOR_PATH;
    for (const path of ['/', '/archive', `/posts/${id}`]) {
      const response = await worker.fetch(reader + path);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      const html = await response.text();
      assert.match(html, /<!doctype html>/i);
      assert.match(html, /\.listing\s*\{/);
      assert.match(html, /Smoke/);
      const body = html.slice(html.indexOf('<body'));
      assert.ok(!body.includes('<script>alert(1)</script>'));
      assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      const head = await worker.fetch(reader + path, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
    }
    for (const [path, canonical] of [['/', '/'], ['/archive', '/archive'], ['/posts/' + id, '/posts/' + id]]) {
      const result = await worker.fetch(reader + path);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('x-reactor-reader'), '1');
      const html = await result.text();
      assert.ok(html.includes('<link rel="canonical" href="' + reader + canonical + '">'));
      assert.ok(html.includes('href="/shitpost/archive"'));
      assert.ok(html.includes('href="/shitpost/atom.xml"'));
      assert.ok(html.includes('href="/shitpost/llms.txt"'));
      assert.ok(html.includes('src="/shitpost/webmcp.js"'));
      if (path === '/archive') {
        assert.ok(html.includes('"@type":"BreadcrumbList"'));
        assert.ok(html.includes('"@id":"' + reader + '/#website"'));
        assert.ok(html.includes('"item":"' + reader + '/archive"'));
      }
      if (path !== '/posts/' + id) assert.ok(html.includes('href="/shitpost/posts/' + id + '"'));
    }
    const guide = await worker.fetch(reader + '/llms.txt');
    assert.equal(guide.headers.get('x-reactor-reader'), '1');
    assert.match(await guide.text(), /^# Reactor/m);
    const readerFeed = await (await worker.fetch(reader + '/feed.json')).json();
    assert.equal(readerFeed.items[0].id, post.url);
    assert.equal(readerFeed.items[0].url, reader + '/posts/' + id);
    assert.equal(readerFeed.feed_url, reader + '/feed.json');
    assert.match(await (await worker.fetch(reader + '/sitemap.xml')).text(), /<loc>https:\/\/bartek\.lol\/shitpost\/posts\/gh-123-1<\/loc>/u);
    const icon = await worker.fetch(reader + '/favicon.svg', { method: 'HEAD' });
    assert.equal(icon.status, 200);
    assert.equal(await icon.text(), '');
    assert.equal((await worker.fetch(reader + '/api/submissions')).status, 404);
    assert.equal((await worker.fetch(reader + '/api/publish', { method: 'POST' })).status, 405);

    const feed = await worker.fetch(`${PUBLIC_ORIGIN}/feed.json`);
    assert.equal(feed.status, 200);
    const compatible = await feed.json();
    assert.equal(compatible.items[0].id, post.url);
    assert.equal(compatible.items[0].url, reader + '/posts/' + id);
    assert.equal(compatible.feed_url, PUBLIC_ORIGIN + '/feed.json');
    const proposal = await worker.fetch(PUBLIC_ORIGIN + '/propose');
    assert.equal(proposal.status, 200);
    assert.match(await proposal.text(), /name="robots" content="noindex,follow"/);
    const redirect = await worker.fetch(`${LEGACY_ORIGIN}/archive?x=1`, { redirect: 'manual' });
    assert.equal(redirect.headers.get('location'), reader + '/archive?x=1');
    assert.equal((await worker.fetch(reader + '/posts/gh-999-1')).status, 404);
    assert.equal((await worker.fetch(`${PUBLIC_ORIGIN}/api/publish`, { method: 'POST' })).status, 401);
  } finally {
    await server.close();
  }
});
