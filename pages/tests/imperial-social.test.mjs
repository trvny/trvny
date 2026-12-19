import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePost, prepareDigestMirror, quotaError } from '../reactor/social/policy.mjs';
import { publishRecord, recordKey } from '../reactor/social/bluesky.mjs';
import { reservePost, confirmPost, socialHistory, publishPost, reconcilePost } from '../reactor/social/ledger.mjs';
import { prepareImage, imageDigest } from '../reactor/social/media.mjs';
import { readFile } from 'node:fs/promises';

const now = Date.parse('2026-12-13T12:00:00Z');
const draft = { lane: 'poetry', text: 'Żółć 🌌', language: 'pl' };

test('signed post, grapheme limits, sources and UTF-8 facets', () => {
  const source = 'https://example.com/news';
  const post = preparePost('muse', { ...draft, lane: 'commentary', source });
  assert.equal(post.text, draft.text + '\n\n' + source + '\n\n🤖 Muse · IBC');
  const facet = post.facets[0];
  const bytes = new TextEncoder().encode(post.text);
  assert.equal(new TextDecoder().decode(bytes.slice(facet.index.byteStart, facet.index.byteEnd)), source);
  assert.throws(() => preparePost('muse', { ...draft, lane: 'empire' }), /source_required/u);
  assert.throws(() => preparePost('muse', { ...draft, text: 'x'.repeat(300) }), /post_too_long/u);
  assert.throws(() => preparePost('unknown', draft), /unknown_author/u);
  assert.throws(() => preparePost('muse', { ...draft, source: 'http://example.com' }), /invalid_source/u);
});

test('global quota, dedup and pending reservation fail closed', () => {
  const post = preparePost('muse', draft);
  const entry = { body: 'other', author: 'mistral', createdAtMs: now - 1000, state: 'published' };
  assert.equal(quotaError([entry], post, now), 'minimum_interval');
  assert.equal(quotaError([{ ...entry, state: 'reserved' }], post, now), 'publication_pending_reconciliation');
  assert.equal(quotaError([{ ...entry, body: post.body }], post, now), 'duplicate_post');
  const earlier = { ...entry, createdAtMs: now - 5 * 3600000 };
  assert.equal(quotaError([{ ...earlier, author: 'muse' }], post, now), 'author_daily_limit');
  assert.equal(quotaError([earlier, earlier, earlier], post, now), 'daily_limit');
  assert.equal(quotaError([earlier], post, now), null);
});

test('TID syntax and chronological order', () => {
  assert.match(recordKey(now, 0), /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/u);
  assert.ok(recordKey(now, 1023) < recordKey(now + 1, 0));
  assert.throws(() => recordKey(now, 1024), /invalid_record_key/u);
});

test('publisher uses fixed login, validates account, creates a single signed record', async () => {
  const post = preparePost('muse', draft);
  const rkey = recordKey(now, 7);
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const env = { BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'test.bsky.social', BLUESKY_APP_PASSWORD: 'test-only' };
  const reservation = { post, rkey, createdAtMs: now };
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url, init });
    assert.equal(init.redirect, 'error');
    return Response.json(calls.length === 1 ? {
      did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access',
      didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://morel.us-east.host.bsky.network' }] },
    } : { uri: 'at://' + did + '/app.bsky.feed.post/' + rkey, cid: 'mock-cid' });
  };
  await assert.rejects(publishRecord({}, reservation, mock), /publication_disabled/u);
  assert.equal(calls.length, 0);
  const receipt = await publishRecord(env, reservation, mock);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://bsky.social/xrpc/com.atproto.server.createSession');
  assert.equal(calls[1].url, 'https://morel.us-east.host.bsky.network/xrpc/com.atproto.repo.createRecord');
  const write = JSON.parse(calls[1].init.body);
  assert.equal(write.rkey, rkey);
  assert.equal(write.record.text, post.text);
  assert.equal(receipt.url, 'https://bsky.app/profile/' + did + '/post/' + rkey);
});

test('publisher refuses unexpected PDS without forwarding access token', async () => {
  const env = { BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'test.bsky.social', BLUESKY_APP_PASSWORD: 'test-only' };
  let calls = 0;
  const mock = async () => {
    calls++;
    return Response.json({ did: 'did:plc:abcdefghijklmnopqrstuvwx', handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access',
      didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://example.com' }] } });
  };
  const reservation = { post: preparePost('muse', draft), rkey: recordKey(now, 0), createdAtMs: now };
  await assert.rejects(publishRecord(env, {}, mock), /invalid_reservation/u);
  assert.equal(calls, 0);
  await assert.rejects(publishRecord(env, reservation, mock), /unsupported_pds/u);
  assert.equal(calls, 1);
  await assert.rejects(publishRecord({ ...env, BLUESKY_PDS: new URL('https://bsky.social').href.replace('://', '://user:pass' + String.fromCharCode(64)) }, reservation, mock), /unsupported_pds/u);
  assert.equal(calls, 1);
});

function mockBucket() {
  let value = null;
  let revision = 0;
  return {
    async get() {
      const snapshot = value;
      return snapshot === null ? null : { etag: String(revision), json: async () => JSON.parse(snapshot) };
    },
    async put(key, data, options) {
      assert.equal(key, 'social/private/ledger-v1.json');
      const condition = options.onlyIf;
      if (value === null ? condition.etagDoesNotMatch !== '*' : condition.etagMatches !== String(revision)) return null;
      value = data;
      revision++;
      return { etag: String(revision) };
    },
  };
}

test('ledger reservation is atomic across simultaneous callers', async () => {
  const bucket = mockBucket();
  const post = preparePost('muse', draft);
  const results = await Promise.allSettled([reservePost(bucket, post, now), reservePost(bucket, post, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const reservation = results.find(result => result.status === 'fulfilled').value;
  await assert.rejects(reservePost(bucket, preparePost('mistral', { ...draft, text: 'Different' }), now + 5 * 3600000), /publication_pending_reconciliation/u);
  await confirmPost(bucket, reservation, { uri: 'at://test', cid: 'test', url: 'https://bsky.app/test' });
  assert.equal((await socialHistory(bucket))[0].state, 'published');
  await assert.rejects(reservePost(bucket, post, now + 5 * 3600000), /duplicate_post/u);
});

const image = {
  mimeType: 'image/png',
  // Valid 1px PNG fixture; no metadata.
  bytes: Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='), c => c.charCodeAt(0)),
  alt: 'Tiny white pixel',
};

test('configured handle is canonical; deployment SHA is not hardcoded', async () => {
  const config = JSON.parse(await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.vars.BLUESKY_HANDLE, 'bartek.lol');
  assert.equal(config.vars.BLUESKY_DIGEST_RELAY_ENABLED, 'true');
  assert.equal(config.vars.BLUESKY_KANAREK_RELAY_ENABLED, 'false');
  assert.equal(config.vars.DEPLOY_COMMIT, undefined);
  assert.equal(config.vars.BLUESKY_APP_PASSWORD, undefined);
});

test('meme requires image bytes and alt text; oversized or mismatched images rejected', () => {
  assert.throws(() => preparePost('muse', { ...draft, lane: 'meme' }), /meme_requires_image/u);
  assert.throws(() => prepareImage({ ...image, alt: ' ' }), /invalid_image/u);
  assert.throws(() => prepareImage({ ...image, bytes: new Uint8Array(2_000_001) }), /invalid_image/u);
  assert.throws(() => prepareImage({ ...image, mimeType: 'image/jpeg' }), /image_format_mismatch/u);
  assert.throws(() => prepareImage({ ...image, bytes: 'https://example.com/image.png' }), /invalid_image/u);
  assert.equal(preparePost('muse', { ...draft, lane: 'meme', image }).image.alt, image.alt);
});

test('meme blob uploaded once to verified PDS before signed record', async () => {
  const env = { BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only' };
  const post = preparePost('muse', { ...draft, lane: 'meme', image });
  const reservation = await reservePost(mockBucket(), post, now);
  const calls = [];
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const blob = { $type: 'blob', ref: { $link: 'mock-cid' }, mimeType: image.mimeType, size: image.bytes.length };
  const mock = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return Response.json({ did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access',
      didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://morel.us-east.host.bsky.network' }] } });
    if (calls.length === 2) return Response.json({ blob });
    return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/' + reservation.rkey, cid: 'mock-post-cid' });
  };
  assert.equal(reservation.imageDigest, await imageDigest(image));
  await assert.rejects(publishRecord(env, { ...reservation, imageDigest: 'wrong' }, mock), /invalid_reservation_image/u);
  assert.equal(calls.length, 0);
  await publishRecord(env, reservation, mock);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].url, 'https://morel.us-east.host.bsky.network/xrpc/com.atproto.repo.uploadBlob');
  assert.equal(calls[1].init.headers['Content-Type'], 'image/png');
  assert.deepEqual(calls[1].init.body, image.bytes);
  const record = JSON.parse(calls[2].init.body).record;
  assert.deepEqual(record.embed, { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: image.alt }] });
});

test('identical image cannot be reused under a different caption', async () => {
  const bucket = mockBucket();
  const post = preparePost('muse', { ...draft, lane: 'meme', image });
  const reservation = await reservePost(bucket, post, now);
  await confirmPost(bucket, reservation, { uri: 'at://test', cid: 'test', url: 'https://bsky.app/test' });
  const duplicate = preparePost('mistral', { ...draft, text: 'Different caption', lane: 'meme', image });
  await assert.rejects(reservePost(bucket, duplicate, now + 5 * 3600000), /duplicate_post/u);
});

test('CoCzyDziennik relay is deterministic, canonical and shares publication quota', () => {
  const issue = { date: '2026-12-13', description: 'Nauka, technologia i Chrzanów. ' + '🌌'.repeat(300) };
  const post = prepareDigestMirror(issue, now);
  assert.deepEqual(post, prepareDigestMirror(issue, now));
  assert.equal(post.author, 'coczydziennik');
  assert.equal(post.lane, 'digest');
  assert.equal(post.source, 'https://bartek.lol/przeglad/2026-12-13/');
  assert.match(post.text, /📰 CoCzyDziennik · IBC/u);
  assert.match(post.text, /…/u);
  assert.ok([...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(post.text)].length <= 300);
  assert.throws(() => preparePost('muse', { ...draft, lane: 'digest', source: post.source }), /invalid_draft/u);
  assert.throws(() => preparePost('coczydziennik', draft), /unknown_author/u);
  assert.throws(() => prepareDigestMirror({ ...issue, date: '2026-02-30' }, now), /invalid_digest_date/u);
  assert.throws(() => prepareDigestMirror({ ...issue, date: '2026-12-10' }, now), /digest_outside_mirror_window/u);
  assert.throws(() => prepareDigestMirror({ ...issue, date: '2026-12-14' }, now), /digest_outside_mirror_window/u);
  const updated = prepareDigestMirror({ ...issue, description: 'Updated teaser' }, now);
  const entry = { ...post, state: 'published', createdAtMs: now };
  assert.equal(quotaError([entry], updated, now + 5 * 3600000), 'duplicate_post');
  const creative = preparePost('muse', draft);
  assert.equal(quotaError([entry], creative, now + 1000), 'minimum_interval');
});

test('CoCzyDziennik teaser keeps complete sentences when the description is too long', () => {
  const description = 'Pierwsze zdanie jest kompletne. Drugie zdanie też jest kompletne. ' +
    'Trzecie zdanie nie powinno zostać przecięte w połowie '.repeat(8) + '.';
  const post = prepareDigestMirror({ date: '2026-12-13', description }, now);
  const teaser = post.text.split('\n')[1];
  assert.equal(teaser, 'Pierwsze zdanie jest kompletne. Drugie zdanie też jest kompletne…');
  assert.doesNotMatch(post.text, /Trzecie zdanie|ucięte|\.…/u);
  assert.ok([...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(post.text)].length <= 300);
});

test('CoCzyDziennik teaser shortens descriptions beyond the draft input limit', () => {
  const post = prepareDigestMirror({ date: '2026-12-13', description: 'słowo '.repeat(1500) }, now);
  assert.match(post.text, /…/u);
  assert.ok(post.text.length <= 4096);
  assert.ok([...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(post.text)].length <= 300);
});

test('CoCzyDziennik teaser ignores omitted URLs but rejects published ones', () => {
  const description = 'Pierwsze zdanie jest kompletne. ' + 'dalsza treść '.repeat(30) + 'https://example.com koniec.';
  const post = prepareDigestMirror({ date: '2026-12-13', description }, now);
  assert.match(post.text, /Pierwsze zdanie jest kompletne/u);
  assert.match(post.text.split('\n')[1], /…$/u);
  assert.doesNotMatch(post.text, /example\.com/u);
  assert.ok([...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(post.text)].length <= 300);
  assert.throws(() => prepareDigestMirror({ date: '2026-12-13', description: 'Zobacz https://example.com' }, now), /use_source_field_no_mentions/u);
});

test('pre-write failure releases reservation; uncertain create stays until owner reconciliation', async () => {
  const env = { FEED: mockBucket(), BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only' };
  const post = preparePost('muse', draft);
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const session = () => Response.json({ did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access' });
  await assert.rejects(publishPost(env, post, async () => new Response(null, { status: 503 }), now),
    { message: 'publication_failed_before_write', reason: 'bluesky_http_503' });
  await assert.rejects(publishPost(env, post, async () => { throw new Error('sensitive upstream message'); }, now),
    { message: 'publication_failed_before_write', reason: 'bluesky_login_network' });
  assert.deepEqual(await socialHistory(env.FEED, true), []);
  const uncertain = async url => {
    if (url.includes('createSession')) return session();
    throw new Error('connection lost');
  };
  await assert.rejects(publishPost(env, post, uncertain, now), /publication_pending_reconciliation/u);
  const [entry] = await socialHistory(env.FEED, true);
  assert.equal(entry.state, 'reserved');
  await assert.rejects(reconcilePost(env, entry.rkey, uncertain, now + 60_000), /reservation_still_active/u);
  const recovered = await reconcilePost(env, entry.rkey, async url => {
    if (url.includes('createSession')) return session();
    assert.match(url, /getRecord/u);
    return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/' + entry.rkey, cid: 'receipt',
      value: { text: post.text, createdAt: new Date(now).toISOString() } });
  }, now + 11 * 60_000);
  assert.equal(recovered.state, 'published');
  assert.equal((await socialHistory(env.FEED))[0].state, 'published');
});

test('owner can release an absent record without replaying a write', async () => {
  const env = { FEED: mockBucket(), BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only' };
  const post = preparePost('muse', draft);
  const session = () => Response.json({ did: 'did:plc:abcdefghijklmnopqrstuvwx', handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access' });
  await assert.rejects(publishPost(env, post, async url => url.includes('createSession') ? session() : new Response(null, { status: 502 }), now), /publication_pending_reconciliation/u);
  const [entry] = await socialHistory(env.FEED, true);
  const released = await reconcilePost(env, entry.rkey, async url => {
    if (url.includes('createSession')) return session();
    assert.match(url, /getRecord/u);
    return Response.json({ error: 'RecordNotFound' }, { status: 400 });
  }, now + 11 * 60_000);
  assert.equal(released.state, 'released');
  assert.deepEqual(await socialHistory(env.FEED, true), []);
});

test('Grok uses its own public signature and existing quota', () => {
  const post = preparePost('grok', draft);
  assert.match(post.text, /🤖 Grok · IBC/u);
  assert.equal(post.author, 'grok');
  assert.equal(quotaError([{ author: 'grok', body: 'Earlier', state: 'published', createdAtMs: now - 5 * 3600000 }], post, now), 'author_daily_limit');
});

test('native Worker fetch retains its receiver for login, media upload and record creation', async () => {
  const savedFetch = globalThis.fetch;
  const env = { FEED: mockBucket(), BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only' };
  const post = preparePost('muse', { ...draft, lane: 'meme', image });
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const calls = [];
  globalThis.fetch = async function (url, init) {
    assert.equal(this, globalThis);
    calls.push(url);
    if (url.includes('createSession')) return Response.json({ did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access' });
    if (url.includes('uploadBlob')) return Response.json({ blob: { $type: 'blob', ref: { $link: 'mock-cid' }, mimeType: image.mimeType, size: image.bytes.length } });
    return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/' + JSON.parse(init.body).rkey, cid: 'mock-cid' });
  };
  try {
    await publishPost(env, post, undefined, now);
    assert.equal(calls.length, 3);
    assert.equal((await socialHistory(env.FEED))[0].state, 'published');
  } finally { globalThis.fetch = savedFetch; }
});
