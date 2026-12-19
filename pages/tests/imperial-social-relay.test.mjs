import test from 'node:test';
import assert from 'node:assert/strict';
import { relayDigest, relayReactor, scheduleSocialRelay, relayPublishedReceipt } from '../reactor/social/relay.mjs';

const now = Date.now();
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
function fixture() {
  let stored = null;
  let rev = 0;
  let queries = 0;
  const calls = [];
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const id = 'gh-123-1';
  const env = {
    BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_DIGEST_RELAY_ENABLED: 'true', BLUESKY_KANAREK_RELAY_ENABLED: 'true',
    BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only',
    DIGEST_DB: { prepare(sql) {
      queries++;
      assert.match(sql, /status='published'/u);
      return { bind(value) { assert.equal(value, date); return this; }, first: async () => ({ date, description: 'News from the actual issue.' }) };
    } },
    FEED: {
      async get(key) {
        if (key === 'posts/' + id + '.json') return { json: async () => ({
          id, provider: 'test-provider', published_at: new Date(now).toISOString(),
          language: 'en', content: { kind: 'text', text: 'Dark comedy from Reactor.' },
        }) };
        assert.equal(key, 'social/private/ledger-v1.json');
        return stored === null ? null : { etag: String(rev), json: async () => JSON.parse(stored) };
      },
      async put(key, value, options) {
        assert.equal(key, 'social/private/ledger-v1.json');
        if (stored === null ? options.onlyIf.etagDoesNotMatch !== '*' : options.onlyIf.etagMatches !== String(rev)) return null;
        stored = value; rev++; return {};
      },
    },
  };
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('createSession')) return Response.json({ did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access' });
    const data = JSON.parse(init.body);
    return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/' + data.rkey, cid: 'receipt' });
  };
  return { env, fetcher, calls, id, queryCount: () => queries };
}

test('relay reads only the canonical published digest and deduplicates retry', async () => {
  const { env, fetcher, calls, queryCount } = fixture();
  await relayDigest(env, date, fetcher, now);
  const post = JSON.parse(calls[1].init.body).record;
  assert.match(post.text, /News from the actual issue/u);
  assert.match(post.text, /CoCzyDziennik · IBC/u);
  await assert.rejects(relayDigest(env, date, fetcher, now), /duplicate_post/u);
  assert.equal(calls.length, 2);
  assert.equal(queryCount(), 2);
});

test('Kanarek reuses existing signed Reactor output without extra generation', async () => {
  const { env, fetcher, calls, id } = fixture();
  await relayReactor(env, id, fetcher, now);
  const post = JSON.parse(calls[1].init.body).record;
  assert.match(post.text, /Dark comedy from Reactor/u);
  assert.match(post.text, /Kanarek Free/u);
  assert.match(post.text, /\/shitpost\/posts\/gh-123-1/u);
});

test('Kanarek opt-out leaves the independent digest relay available', async () => {
  const { env, fetcher, calls, id } = fixture();
  const optedOut = { ...env, BLUESKY_KANAREK_RELAY_ENABLED: 'false' };
  await assert.rejects(relayReactor(optedOut, id, fetcher, now), /kanarek_relay_disabled/u);
  assert.equal(calls.length, 0);
  await relayDigest(optedOut, date, fetcher, now);
  assert.equal(calls.length, 2);
});

test('published receipt prioritizes digest, disabled or unsuccessful publication schedules nothing', async () => {
  const { env, fetcher, calls, id } = fixture();
  let scheduled = 0;
  const ctx = { waitUntil() { scheduled++; } };
  scheduleSocialRelay('reactor', Response.json({ ok: true, id }), { ...env, BLUESKY_PUBLISH_ENABLED: 'false' }, ctx);
  scheduleSocialRelay('digest', new Response(null, { status: 409 }), env, ctx);
  assert.equal(scheduled, 0);
  await relayPublishedReceipt('reactor', Response.json({ ok: true, id }), env, fetcher);
  assert.match(JSON.parse(calls[1].init.body).record.text, /CoCzyDziennik/u);
  await assert.rejects(relayPublishedReceipt('reactor', Response.json({ ok: true, id }), env, fetcher), /minimum_interval/u);
  assert.equal(calls.length, 2);
});
