import { prepareDigestMirror, preparePost } from './policy.mjs';
import { publishPost } from './ledger.mjs';

const MAX_AGE = 2 * 86_400_000;
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
function enabled(env, name) {
  return env.BLUESKY_PUBLISH_ENABLED === 'true' && env[name] === 'true';
}

export async function relayDigest(env, date, fetcher = fetch, now = Date.now()) {
  if (!enabled(env, 'BLUESKY_DIGEST_RELAY_ENABLED')) throw new Error('digest_relay_disabled');
  if (!env.DIGEST_DB) throw new Error('digest_storage_unavailable');
  if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date))) throw new Error('invalid_digest_date');
  const sql = "SELECT date,description FROM digest_submissions WHERE status='published'";
  const row = await (date === undefined ? env.DIGEST_DB.prepare(sql + ' ORDER BY date DESC LIMIT 1') :
    env.DIGEST_DB.prepare(sql + ' AND date=?').bind(date)).first();
  if (!row) throw new Error('digest_not_found');
  return publishPost(env, prepareDigestMirror(row, now), fetcher, now);
}

export async function relayReactor(env, id, fetcher = fetch, now = Date.now()) {
  if (!enabled(env, 'BLUESKY_KANAREK_RELAY_ENABLED')) throw new Error('kanarek_relay_disabled');
  if (typeof id !== 'string' || !/^gh-\d+-\d+$/u.test(id)) throw new Error('invalid_reactor_id');
  const object = await env.FEED.get('posts/' + id + '.json');
  const entry = object && await object.json();
  if (!entry || entry.id !== id || !entry.provider || /^bacon/iu.test(entry.provider)) throw new Error('reactor_not_eligible');
  const age = now - Date.parse(entry.published_at);
  if (!Number.isFinite(age) || age < 0 || age > MAX_AGE) throw new Error('reactor_not_eligible');
  const content = entry.content;
  const raw = content?.kind === 'text' ? content.text : content?.kind === 'meme' ?
    [content.top_text, content.bottom_text].filter(Boolean).join('\n') : null;
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 10_000) throw new Error('reactor_not_eligible');
  const text = raw.trim().normalize('NFC');
  const segments = Array.from(segmenter.segment(text), item => item.segment).slice(0, 300);
  let post;
  while (segments.length) {
    const body = segments.join('');
    try {
      post = preparePost('kanarek', { lane: 'shitpost', text: body + (body === text ? '' : '…'),
        language: entry.language || 'en', source: 'https://bartek.lol/shitpost/posts/' + id });
      break;
    } catch (error) {
      if (error.message !== 'post_too_long') throw error;
      segments.pop();
    }
  }
  if (!post) throw new Error('reactor_not_eligible');
  return publishPost(env, post, fetcher, now);
}

const harmlessDigest = new Set(['duplicate_post', 'digest_relay_disabled', 'digest_not_found', 'digest_outside_mirror_window']);
function safeCode(error) {
  return error instanceof Error && /^[a-z][a-z0-9_]{2,80}$/u.test(error.message) ? error.message : 'social_relay_failed';
}

export async function relayPublishedReceipt(kind, response, env, fetcher = fetch) {
  const receipt = await response.json();
  if (receipt.ok !== true) return;
  if (kind === 'digest') {
    if (receipt.status === 'published') await relayDigest(env, receipt.date, fetcher);
    return;
  }
  // Selective cross-post: digest first; skip this Reactor entry if the slot is used.
  // No backlog of stale satire; global minimum interval still applies.
  if (enabled(env, 'BLUESKY_DIGEST_RELAY_ENABLED')) {
    try {
      await relayDigest(env, undefined, fetcher);
      return;
    } catch (error) {
      if (!harmlessDigest.has(safeCode(error))) throw error;
    }
  }
  if (enabled(env, 'BLUESKY_KANAREK_RELAY_ENABLED')) await relayReactor(env, receipt.id, fetcher);
}

export function scheduleSocialRelay(kind, response, env, ctx) {
  if (!response.ok || env.BLUESKY_PUBLISH_ENABLED !== 'true' || !ctx?.waitUntil) return;
  const digest = enabled(env, 'BLUESKY_DIGEST_RELAY_ENABLED');
  const kanarek = enabled(env, 'BLUESKY_KANAREK_RELAY_ENABLED');
  if (kind === 'digest' ? !digest : !(digest || kanarek)) return;
  // No body/token logging. The original verified publication is unaffected.
  ctx.waitUntil(relayPublishedReceipt(kind, response.clone(), env).catch(error => {
    const code = safeCode(error);
    if (!harmlessDigest.has(code)) console.warn('ibc_relay', code, code === 'publication_failed_before_write' ? error.reason : undefined);
  }));
}
