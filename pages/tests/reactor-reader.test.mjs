import test from 'node:test';
import assert from 'node:assert/strict';
import { reactorReader } from '../worker/reactor-reader.ts';

const primary = 'https://bartek.lol';
const free = 'https://bartek.travny.workers.dev';

test('the Hub Reader forwards only a clean read request to the fixed Reactor binding', async () => {
  for (const host of [primary, free]) {
    const env = { REACTOR_SERVICE: {
      fetch(request) {
        assert.equal(request.url, primary + '/shitpost/archive?cursor=gh-123-1');
        assert.equal(request.method, 'HEAD');
        assert.equal(request.redirect, 'manual');
        assert.deepEqual([...request.headers], []);
        return new Response(null, { headers: {
          'x-reactor-reader': '1',
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=300',
          'set-cookie': 'upstream=1',
        } });
      },
    } };
    const result = await reactorReader(new Request(host + '/shitpost/archive?cursor=gh-123-1&url=https://evil.test', {
      method: 'HEAD', headers: { authorization: 'Bearer hub', cookie: 'hub=1' },
    }), env);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('set-cookie'), null);
    assert.equal(result.headers.get('x-reactor-reader'), null);
    assert.match(result.headers.get('content-security-policy'), /frame-ancestors 'none'/u);
    assert.equal(await result.text(), '');
  }
});

test('unsupported routes and writes never reach the binding', async () => {
  const env = { REACTOR_SERVICE: { fetch() { assert.fail('Unexpected binding invocation'); } } };
  for (const path of ['/shitpost/api/submissions', '/shitpost/api/publish', '/shitpost/%2Farchive', '/shitpost/.well-known/api-catalog']) {
    assert.equal((await reactorReader(new Request(primary + path), env)).status, 404);
    assert.equal((await reactorReader(new Request(primary + path, { method: 'POST' }), env)).status, 405);
  }
  assert.equal(await reactorReader(new Request(primary + '/api/submissions'), env), null);
  for (const [source, location] of [
    [free + '/shitpost?x=1', free + '/shitpost/?x=1'],
    ['http://bartek.lol/shitpost', primary + '/shitpost/'],
    ['http://bartek.lol/shitpost/archive?cursor=gh-123-1', primary + '/shitpost/archive?cursor=gh-123-1'],
  ]) {
    const redirect = await reactorReader(new Request(source), env);
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), location);
  }
});

test('an absent, stale or redirecting Reactor binding fails closed with a bounded diagnostic', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const env of [
    {},
    { REACTOR_SERVICE: { fetch: () => { throw new Error('offline'); } } },
    { REACTOR_SERVICE: { fetch: () => new Response('stale') } },
    { REACTOR_SERVICE: { fetch: () => new Response(null, {
      status: 302, headers: { 'x-reactor-reader': '1', location: 'https://evil.test/' },
    }) } },
  ]) {
    const result = await reactorReader(new Request(primary + '/shitpost/'), env);
    assert.equal(result.status, 503);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('location'), null);
  }
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [
    ['reactor_reader_unavailable', 'binding_missing'],
    ['reactor_reader_unavailable', 'binding_error'],
    ['reactor_reader_unavailable', 'invalid_response'],
    ['reactor_reader_unavailable', 'invalid_response'],
  ]);
});

test('a stalled Reactor binding is aborted and returns an uncached 503', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  let signal;
  const result = reactorReader(new Request(primary + '/shitpost/'), {
    REACTOR_SERVICE: {
      fetch(request) {
        signal = request.signal;
        return new Promise(() => {});
      },
    },
  });
  t.mock.timers.tick(5_000);
  assert.equal((await result).status, 503);
  assert.equal((await result).headers.get('cache-control'), 'no-store');
  assert.equal(signal.aborted, true);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [['reactor_reader_unavailable', 'timeout']]);
});

test('public feeds are readable cross-origin without forwarding credentials', async () => {
  const env = { REACTOR_SERVICE: {
    fetch: () => new Response('{}', { headers: {
      'x-reactor-reader': '1',
      'content-type': 'application/feed+json',
    } }),
  } };
  const feed = await reactorReader(new Request(primary + '/shitpost/feed.json'), env);
  assert.equal(feed.headers.get('access-control-allow-origin'), '*');
  assert.equal(feed.headers.get('access-control-allow-credentials'), null);
  const page = await reactorReader(new Request(primary + '/shitpost/'), env);
  assert.equal(page.headers.get('access-control-allow-origin'), null);
});
