import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createTestHarness } from 'wrangler';
import { PUBLIC_ORIGIN, LEGACY_ORIGIN } from '../urls.mjs';

test('compiled Reactor preserves routing, bindings and server-rendered pages', async () => {
  const configPath = './dist/server/wrangler.json';
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(config.name, 'shitpost-reactor');
  assert.deepEqual(config.r2_buckets, [{ binding: 'FEED', bucket_name: 'shitpost-reactor' }]);
  assert.equal(config.kv_namespaces.length, 0);
  assert.equal(config.images, undefined);
  const server = createTestHarness({ workers: [{ configPath }] });
  try {
    await server.listen();
    const worker = server.getWorker(config.name);
    const { FEED } = await worker.getEnv();
    const id = 'gh-123-1';
    const published_at = '2026-01-01T00:00:00.000Z';
    const post = {
      id, published_at, generated_at: published_at,
      url: LEGACY_ORIGIN + '/posts/' + id,
      provider: 'test', model: 'test', schema_version: 2,
      content: { kind: 'text', text: 'Smoke <script>alert(1)</script>' },
    };
    await FEED.put('posts/' + id + '.json', JSON.stringify(post));
    await FEED.put('index.json', JSON.stringify([{ id, published_at }]), {
      customMetadata: { archive_index_version: '2' },
    });
    for (const path of ['/', '/archive', '/posts/' + id]) {
      const response = await worker.fetch(PUBLIC_ORIGIN + path);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      const html = await response.text();
      assert.match(html, /<!doctype html>/i);
      assert.match(html, /\.listing\s*\{/);
      assert.match(html, /Smoke/);
      const body = html.slice(html.indexOf('<body'));
      assert.ok(!body.includes('<script>alert(1)</script>'));
      assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      const head = await worker.fetch(PUBLIC_ORIGIN + path, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
    }
    const feed = await worker.fetch(PUBLIC_ORIGIN + '/feed.json');
    assert.equal(feed.status, 200);
    assert.equal((await feed.json()).items[0].id, post.url);
    const redirect = await worker.fetch(LEGACY_ORIGIN + '/archive?x=1', { redirect: 'manual' });
    assert.equal(redirect.headers.get('location'), PUBLIC_ORIGIN + '/archive?x=1');
    assert.equal((await worker.fetch(PUBLIC_ORIGIN + '/posts/gh-999-1')).status, 404);
    assert.equal((await worker.fetch(PUBLIC_ORIGIN + '/api/publish', { method: 'POST' })).status, 401);
  } finally {
    await server.close();
  }
});
