// Only invoked after durable reservation and explicit owner enablement.
import { prepareImage, imageDigest } from './media.mjs';

const COLLECTION = 'app.bsky.feed.post';
const alphabet = '234567abcdefghijklmnopqrstuvwxyz';
const encoder = new TextEncoder();

// ATProto TID: 53-bit microsecond clock + 10-bit clock ID.
export function recordKey(timestampMs, clockId) {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 ||
      !Number.isInteger(clockId) || clockId < 0 || clockId > 1023) throw new Error('invalid_record_key');
  let value = (BigInt(timestampMs) * 1000n << 10n) | BigInt(clockId);
  if (value >= 1n << 63n) throw new Error('invalid_record_key');
  let result = '';
  for (let i = 0; i < 13; i++) {
    result = alphabet[Number(value & 31n)] + result;
    value >>= 5n;
  }
  return result;
}

function allowedPds(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('unsupported_pds'); }
  if (url.protocol !== 'https:' || url.port || url.href !== url.origin + '/' ||
      !(url.hostname === 'bsky.social' || /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.host\.bsky\.network$/u.test(url.hostname))) throw new Error('unsupported_pds');
  return url.origin;
}

// Workers' native fetch requires its global receiver; injected mocks do not.
async function pdsFetch(fetcher, url, init, failureCode) {
  try {
    return await (fetcher === globalThis.fetch ? globalThis.fetch(url, init) : fetcher(url, init));
  } catch {
    throw new Error(failureCode);
  }
}

async function xrpc(fetcher, origin, method, data, token) {
  const response = await pdsFetch(fetcher, origin + '/xrpc/' + method, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(data),
  }, method === 'com.atproto.server.createSession' ? 'bluesky_login_network' : 'bluesky_write_network');
  // Never expose upstream bodies, login credentials, or tokens in errors/logs.
  if (!response.ok) throw new Error('bluesky_http_' + response.status);
  return response.json();
}

async function loginSession(env, fetcher) {
  const handle = env.BLUESKY_HANDLE;
  const password = env.BLUESKY_APP_PASSWORD;
  if (typeof handle !== 'string' || !/^[a-z0-9.-]+\.[a-z0-9-]+$/iu.test(handle) ||
      typeof password !== 'string' || !password) throw new Error('bluesky_not_configured');
  const login = allowedPds(env.BLUESKY_PDS || 'https://bsky.social');
  const session = await xrpc(fetcher, login, 'com.atproto.server.createSession', { identifier: handle, password });
  if (typeof session.did !== 'string' || !/^did:plc:[a-z2-7]{24}$/u.test(session.did) ||
      typeof session.handle !== 'string' || session.handle.toLowerCase() !== handle.toLowerCase() ||
      typeof session.accessJwt !== 'string' || !session.accessJwt) throw new Error('unexpected_bluesky_account');
  const pds = session.didDoc?.service?.find(item => item.id === '#atproto_pds' || item.id === session.did + '#atproto_pds');
  const origin = allowedPds(pds?.serviceEndpoint || login);
  return { session, origin };
}

export async function publishRecord(env, reservation, fetcher = fetch, beforeWrite = async () => {}) {
  if (env.BLUESKY_PUBLISH_ENABLED !== 'true') throw new Error('publication_disabled');
  if (!reservation || typeof reservation !== 'object') throw new Error('invalid_reservation');
  const { post, rkey, createdAtMs } = reservation;
  if (typeof rkey !== 'string' || !/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/u.test(rkey) ||
      !Number.isSafeInteger(createdAtMs) || createdAtMs < 0 || !post || typeof post.text !== 'string' ||
      !Array.isArray(post.langs) || !Array.isArray(post.facets) || encoder.encode(post.text).length > 3000) throw new Error('invalid_reservation');
  const image = post.image === undefined ? null : prepareImage(post.image);
  if ((post.lane === 'meme' && !image) || (image && await imageDigest(image) !== reservation.imageDigest)) throw new Error('invalid_reservation_image');
  const { session, origin } = await loginSession(env, fetcher);
  let embed;
  if (image) {
    const response = await pdsFetch(fetcher, origin + '/xrpc/com.atproto.repo.uploadBlob', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': image.mimeType, Authorization: 'Bearer ' + session.accessJwt },
      body: image.bytes,
    }, 'bluesky_upload_network');
    if (!response.ok) throw new Error('bluesky_upload_http_' + response.status);
    const { blob } = await response.json();
    if (!blob || blob.$type !== 'blob' || typeof blob.ref?.$link !== 'string' || !blob.ref.$link ||
        blob.mimeType !== image.mimeType || blob.size !== image.bytes.length) throw new Error('unexpected_bluesky_blob');
    embed = { $type: 'app.bsky.embed.images', images: [{ alt: image.alt, image: blob }] };
  }
  await beforeWrite(session.did);
  const result = await xrpc(fetcher, origin, 'com.atproto.repo.createRecord', {
    repo: session.did, collection: COLLECTION, rkey, validate: true,
    record: { $type: COLLECTION, text: post.text, createdAt: new Date(createdAtMs).toISOString(),
      langs: post.langs, ...(post.facets.length ? { facets: post.facets } : {}), ...(embed ? { embed } : {}) },
  }, session.accessJwt);
  const expected = 'at://' + session.did + '/' + COLLECTION + '/' + rkey;
  if (result.uri !== expected || typeof result.cid !== 'string' || !result.cid) throw new Error('unexpected_bluesky_receipt');
  return { uri: result.uri, cid: result.cid, url: 'https://bsky.app/profile/' + session.did + '/post/' + rkey };
}

// Read the exact reserved record from the authenticated PDS; never re-create it.
export async function readReservedRecord(env, entry, fetcher = fetch) {
  const { session, origin } = await loginSession(env, fetcher);
  if (!entry.did || session.did !== entry.did) throw new Error('reconciliation_account_mismatch');
  const query = new URLSearchParams({ repo: entry.did, collection: COLLECTION, rkey: entry.rkey });
  const response = await pdsFetch(fetcher, origin + '/xrpc/com.atproto.repo.getRecord?' + query, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: 'Bearer ' + session.accessJwt },
  }, 'bluesky_lookup_network');
  const value = await response.json();
  if (!response.ok) {
    if ([400, 404].includes(response.status) && value.error === 'RecordNotFound') return null;
    throw new Error('reconciliation_lookup_failed');
  }
  const uri = 'at://' + entry.did + '/' + COLLECTION + '/' + entry.rkey;
  if (value.uri !== uri || typeof value.cid !== 'string' || !value.cid ||
      value.value?.text !== entry.recordText ||
      value.value?.createdAt !== new Date(entry.createdAtMs).toISOString()) throw new Error('reconciliation_record_mismatch');
  return { uri, cid: value.cid, url: 'https://bsky.app/profile/' + entry.did + '/post/' + entry.rkey };
}
