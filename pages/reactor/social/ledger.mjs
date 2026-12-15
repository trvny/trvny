import { quotaError } from './policy.mjs';
import { recordKey, publishRecord, readReservedRecord } from './bluesky.mjs';
import { imageDigest } from './media.mjs';

// Separate private R2 object; never part of Reactor public index or feeds.
const KEY = 'social/private/ledger-v1.json';
const MAX_ENTRIES = 100;

async function readLedger(bucket) {
  const object = await bucket.get(KEY);
  if (!object) return { entries: [], etag: null };
  const entries = await object.json();
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw new Error('invalid_social_ledger');
  return { entries, etag: object.etag };
}

async function replace(bucket, current, entries) {
  const result = await bucket.put(KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)), {
    onlyIf: current.etag === null ? { etagDoesNotMatch: '*' } : { etagMatches: current.etag },
    httpMetadata: { contentType: 'application/json' },
  });
  if (!result) throw new Error('social_ledger_conflict');
}

export async function reservePost(bucket, post, now = Date.now()) {
  const digest = post.image ? await imageDigest(post.image) : null;
  const current = await readLedger(bucket);
  const denied = quotaError(current.entries, { ...post, imageDigest: digest }, now);
  if (denied) throw new Error(denied);
  const clockId = crypto.getRandomValues(new Uint16Array(1))[0] & 1023;
  const reservation = { rkey: recordKey(now, clockId), createdAtMs: now, author: post.author, body: post.body,
    source: post.source, imageDigest: digest, recordText: post.text, state: 'reserved' };
  await replace(bucket, current, [...current.entries, reservation]);
  return { ...reservation, post };
}

export async function confirmPost(bucket, reservation, receipt) {
  const current = await readLedger(bucket);
  const index = current.entries.findIndex(item => item.rkey === reservation.rkey && item.state === 'reserved');
  if (index < 0) throw new Error('social_reservation_missing');
  const entries = [...current.entries];
  entries[index] = { ...entries[index], state: 'published', ...receipt };
  await replace(bucket, current, entries);
}

export async function socialHistory(bucket, includePending = false) {
  const { entries } = await readLedger(bucket);
  return entries.filter(item => includePending || item.state === 'published').slice(-12).reverse().map(({ rkey, author, body, source, state, createdAtMs, url }) =>
    ({ rkey, author, body, source, state, createdAtMs, ...(url ? { url } : {}) }));
}

export async function eligibility(bucket, post, now = Date.now()) {
  const { entries } = await readLedger(bucket);
  return quotaError(entries, { ...post, imageDigest: post.image ? await imageDigest(post.image) : null }, now);
}

async function markWrite(bucket, reservation, did) {
  const current = await readLedger(bucket);
  const index = current.entries.findIndex(item => item.rkey === reservation.rkey && item.state === 'reserved' && !item.did);
  if (index < 0) throw new Error('social_reservation_missing');
  const entries = [...current.entries];
  entries[index] = { ...entries[index], did };
  await replace(bucket, current, entries);
}

async function releaseUnstarted(bucket, reservation) {
  const current = await readLedger(bucket);
  const index = current.entries.findIndex(item => item.rkey === reservation.rkey && item.state === 'reserved' && !item.did);
  if (index < 0) return false;
  await replace(bucket, current, current.entries.filter((_, i) => i !== index));
  return true;
}

const prewriteCodes = new Set([
  'bluesky_not_configured', 'unsupported_pds', 'unexpected_bluesky_account',
  'bluesky_login_network', 'bluesky_upload_network', 'unexpected_bluesky_blob',
  'invalid_reservation', 'invalid_reservation_image', 'invalid_image', 'image_format_mismatch',
  'social_reservation_missing', 'social_ledger_conflict',
]);

function prewriteFailure(error) {
  const code = error instanceof Error ? error.message : '';
  const reason = prewriteCodes.has(code) || /^bluesky_(?:upload_)?http_[1-5][0-9]{2}$/u.test(code)
    ? code : 'bluesky_prewrite_unknown';
  return Object.assign(new Error('publication_failed_before_write'), { reason });
}

export async function publishPost(env, post, fetcher = fetch, now = Date.now()) {
  if (env.BLUESKY_PUBLISH_ENABLED !== 'true') throw new Error('publication_disabled');
  const reservation = await reservePost(env.FEED, post, now);
  let attempted = false;
  try {
    const receipt = await publishRecord(env, reservation, fetcher, async did => {
      await markWrite(env.FEED, reservation, did);
      attempted = true;
    });
    await confirmPost(env.FEED, reservation, receipt);
    return receipt;
  } catch (failure) {
    // Only a durable checkpoint can authorize createRecord. Never remove an
    // entry after that checkpoint, even if its own response was lost.
    if (!attempted) {
      try {
        if (await releaseUnstarted(env.FEED, reservation)) throw prewriteFailure(failure);
      } catch (error) {
        if (error.message === 'publication_failed_before_write') throw error;
      }
    }
    throw new Error('publication_pending_reconciliation');
  }
}

export const RECONCILE_AFTER_MS = 10 * 60 * 1000;
export async function reconcilePost(env, rkey, fetcher = fetch, now = Date.now()) {
  const current = await readLedger(env.FEED);
  const index = current.entries.findIndex(item => item.rkey === rkey && item.state === 'reserved');
  if (index < 0) throw new Error('social_reservation_missing');
  const entry = current.entries[index];
  if (now - entry.createdAtMs < RECONCILE_AFTER_MS) throw new Error('reservation_still_active');
  // CAS protects against an in-flight transition from unstarted to writing.
  const receipt = entry.did ? await readReservedRecord(env, entry, fetcher) : null;
  const entries = [...current.entries];
  if (receipt) entries[index] = { ...entry, state: 'published', ...receipt };
  else entries.splice(index, 1);
  await replace(env.FEED, current, entries);
  return receipt ? { state: 'published', ...receipt } : { state: 'released', rkey };
}
