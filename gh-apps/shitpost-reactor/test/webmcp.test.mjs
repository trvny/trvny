import assert from 'node:assert/strict';
import { test } from 'vitest';
import { runInNewContext } from 'node:vm';
import worker from './worker-fixture.mjs';

test('Reactor exposes a read-only WebMCP tool with bounded public feed access', async () => {
  const script = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/webmcp.js'), {});
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  const page = await worker.fetch(new Request('https://shitpost.bartek.lol/propose'), { FEED: { get: () => null } });
  const html = await page.text();
  assert.match(html, /<script src="\/webmcp.js" defer><\/script>/);
  assert.match(html, /<meta name="robots" content="noindex,follow">/);
  const tools = [];
  const window = new EventTarget();
  const sandbox = { window, AbortController, console,
    document: { modelContext: { registerTool: (tool, options) => tools.push({ tool, options }) } },
    fetch: async (path) => {
      assert.equal(path, '/feed.json');
      return Response.json({ items: Array.from({ length: 7 }, () => ({ title: 'satire', summary: 'x'.repeat(300), url: 'https://example.test/post' })) });
    },
  };
  runInNewContext(await script.text(), sandbox);
  assert.equal(tools.length, 2);
  const { tool, options } = tools[0];
  const proposal = tools[1].tool;
  assert.equal(proposal.name, 'propose_reactor_post');
  assert.equal(proposal.annotations.readOnlyHint, false);
  assert.equal(proposal.annotations.consequentialHint, true);
  assert.equal((await proposal.execute({ language: 'pl', text: '' })).ok, false);
  assert.equal(tool.name, 'read_reactor_posts');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal((await tool.execute({ limit: 6 })).ok, false);
  assert.equal((await tool.execute({ limit: 5 })).items.length, 5);
  const result = await tool.execute({ limit: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].summary.length, 240);
  const cached = new Event('pagehide');
  cached.persisted = true;
  window.dispatchEvent(cached);
  assert.equal(options.signal.aborted, false);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(options.signal.aborted, true);
});

test('the Hub reader registers only the read tool and uses its mounted feed', async () => {
  const script = await worker.fetch(new Request('https://bartek.lol/shitpost/webmcp.js'), {});
  const tools = [];
  runInNewContext(await script.text(), {
    window: new EventTarget(), AbortController, console,
    document: { modelContext: { registerTool: tool => tools.push(tool) } },
    fetch: async path => {
      assert.equal(path, '/shitpost/feed.json');
      return Response.json({ items: [] });
    },
  });
  assert.deepEqual(tools.map(tool => tool.name), ['read_reactor_posts']);
  assert.equal((await tools[0].execute()).ok, true);
});
