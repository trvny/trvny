import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

test('Hub serves Reactor directly from its existing R2 binding', async () => {
  const original = new URL('../../worker/dist/wrangler.json', import.meta.url);
  const local = new URL('./reactor-smoke.json', original);
  const config = JSON.parse(await readFile(original, 'utf8'));
  assert.ok(!config.services.some(binding => binding.binding === 'REACTOR_SERVICE'));
  config.services = [];
  await writeFile(local, JSON.stringify(config));
  const harness = createTestHarness({ workers: [{ configPath: fileURLToPath(local) }] });
  try {
    await harness.listen();
    const worker = harness.getWorker('bartek');
    const { FEED } = await worker.getEnv();
    const id = 'gh-123-1';
    const published_at = '2026-01-01T00:00:00.000Z';
    const post = { id, published_at, generated_at: published_at, url: 'https://shitpost-reactor.travny.workers.dev/posts/' + id, provider: 'test', model: 'test', schema_version: 2, content: { kind: 'text', text: 'Reactor smoke fixture <script>alert(1)</script>' } };
    await FEED.put('posts/' + id + '.json', JSON.stringify(post));
    await FEED.put('index.json', JSON.stringify([{ id, published_at }]), { customMetadata: { archive_index_version: '2' } });
    const root = 'https://bartek.lol/shitpost';
    for (const path of ['/', '/archive', '/posts/' + id]) {
      const result = await worker.fetch(root + path);
      assert.equal(result.status, 200);
      const html = await result.text();
      assert.match(html, /Reactor smoke fixture/);
      assert.match(html, /<!doctype html>/i);
      assert.match(html, /\.listing\s*\{/);
      assert.ok(html.includes('href="/shitpost/archive"'));
      assert.ok(html.includes('href="/shitpost/atom.xml"'));
      assert.ok(html.includes('href="/shitpost/llms.txt"'));
      assert.ok(html.includes('src="/shitpost/webmcp.js"'));
      assert.ok(!html.slice(html.indexOf('<body')).includes('<script>alert(1)</script>'));
      assert.ok(html.includes('rel="canonical" href="' + root + path + '"'));
    }
    const feed = await (await worker.fetch(root + '/feed.json')).json();
    assert.equal(feed.feed_url, root + '/feed.json');
    assert.equal(feed.items[0].id, post.url);
    assert.equal(feed.items[0].url, root + '/posts/' + id);
    assert.match(await (await worker.fetch(root + '/sitemap.xml')).text(), /<loc>https:\/\/bartek\.lol\/shitpost\/posts\/gh-123-1<\/loc>/u);
    assert.equal((await worker.fetch(root + '/api/publish', { method: 'POST' })).status, 401);
    assert.equal((await worker.fetch(root + '/api/submissions')).status, 401);
    const suggestion = await worker.fetch(root + '/api/submissions', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://bartek.lol' }, body: JSON.stringify({ language: 'en', text: 'Smoke proposal' }) });
    assert.equal(suggestion.status, 202);
    assert.equal((await suggestion.json()).published, false);
    const proposal = await worker.fetch(root + '/propose');
    assert.equal(proposal.status, 200);
    assert.match(await proposal.text(), /name="robots" content="noindex,follow"/);
    assert.equal((await worker.fetch(root + '/favicon.svg', { method: 'HEAD' })).status, 200);
    assert.equal((await worker.fetch(root + '/posts/gh-999-1')).status, 404);
    const catalog = await worker.fetch(root + '/.well-known/api-catalog');
    assert.equal(catalog.status, 200);
    assert.ok((await catalog.json()).linkset.some(item => item.anchor === root + '/api/submissions'));
    assert.equal((await worker.fetch(root + '/healthz')).status, 200);
    assert.equal((await worker.fetch(root + '/missing')).status, 404);
    const head = await worker.fetch(root + '/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  } finally {
    await harness.close();
    await unlink(local);
  }
});
