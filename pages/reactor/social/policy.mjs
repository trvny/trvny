// Shared policy for subscription clients and Kanarek. No provider credentials.
import { prepareImage } from './media.mjs';

import { AUTHORS, AUTHOR_LABELS } from './authors.mjs';
export { AUTHORS };

export const LANES = ['shitpost', 'poetry', 'commentary', 'empire', 'free', 'meme'];
export const DAILY_LIMIT = 3;
export const MIN_INTERVAL_MS = 4 * 60 * 60 * 1000;
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
const sentenceSegmenter = new Intl.Segmenter('pl', { granularity: 'sentence' });
const encoder = new TextEncoder();

function renderPost(author, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_draft');
  const { lane, text, source, language, image } = input;
  if (!(LANES.includes(lane) || (author === 'coczydziennik' && lane === 'digest')) || typeof text !== 'string' || text.length > 4096 || !text.trim() ||
      typeof language !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/u.test(language)) throw new Error('invalid_draft');
  const body = text.trim().normalize('NFC');
  let link;
  if (source !== undefined) {
    if (typeof source !== 'string' || source.length > 1024) throw new Error('invalid_source');
    let url;
    try { url = new URL(source); } catch { throw new Error('invalid_source'); }
    if (url.protocol !== 'https:' || !url.href.startsWith(url.origin + '/')) throw new Error('invalid_source');
    link = url.href;
  }
  if (['commentary', 'empire', 'digest'].includes(lane) && !link) throw new Error('source_required');
  const prefix = body + '\n\n';
  const suffix = author === 'coczydziennik' ? '\n\n📰 CoCzyDziennik · IBC' : '\n\n🤖 ' + AUTHOR_LABELS[author] + ' · IBC';
  const rendered = link ? prefix + link + suffix : body + suffix;
  if ([...segmenter.segment(rendered)].length > 300 || encoder.encode(rendered).length > 3000) throw new Error('post_too_long');
  if (/https?:\/\/|(?:^|\s)@[\w.-]+/iu.test(body)) throw new Error('use_source_field_no_mentions');
  const facets = link ? [{
    index: { byteStart: encoder.encode(prefix).length, byteEnd: encoder.encode(prefix + link).length },
    features: [{ $type: 'app.bsky.richtext.facet#link', uri: link }],
  }] : [];
  const media = image === undefined ? null : prepareImage(image);
  if (lane === 'meme' && !media) throw new Error('meme_requires_image');
  return { author, lane, body, text: rendered, langs: [language], facets, source: link ?? null, ...(media ? { image: media } : {}) };
}

export function preparePost(author, input) {
  if (!AUTHORS.includes(author)) throw new Error('unknown_author');
  return renderPost(author, input);
}

// Internal-only mirror. Trusted publisher supplies already verified issue metadata.
// No model call, caller-chosen permalink, backfill, or separate quota.
export function prepareDigestMirror(issue, now = Date.now()) {
  const { date, description } = issue ?? {};
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) ||
      typeof description !== 'string' || !description.trim() || description.length > 10_000 ||
      !Number.isFinite(now)) throw new Error('invalid_digest');
  const timestamp = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) throw new Error('invalid_digest_date');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (date > today || Date.parse(today + 'T00:00:00Z') - timestamp > 2 * 86_400_000) throw new Error('digest_outside_mirror_window');
  const source = 'https://bartek.lol/przeglad/' + date + '/';
  const heading = 'CoCzyDziennik · ' + date + '\n';
  const teaser = description.trim().replace(/\s+/gu, ' ').normalize('NFC');
  return fitRelay('coczydziennik', 'digest', heading, teaser, source, 'pl');
}

function relayOmission(text) {
  return /…$/u.test(text) ? text : text.replace(/[.!?]+$/u, '') + '…';
}

function renderRelay(author, lane, heading, body, source, language) {
  const text = heading + body;
  if (text.length > 4096) throw new Error('post_too_long');
  return renderPost(author, { lane, text, source, language });
}

function fitRelay(author, lane, heading, teaser, source, language) {
  const sentences = Array.from(sentenceSegmenter.segment(teaser), item => item.segment.trim()).filter(Boolean);
  let body = '';
  let fitted = null;
  for (let index = 0; index < sentences.length; index++) {
    const candidate = body ? body + ' ' + sentences[index] : sentences[index];
    const omitted = index < sentences.length - 1;
    try {
      fitted = renderRelay(author, lane, heading, omitted ? relayOmission(candidate) : candidate, source, language);
      body = candidate;
    } catch (error) {
      if (error.message !== 'post_too_long') throw error;
      break;
    }
  }
  if (fitted) return fitted;
  const segments = Array.from(segmenter.segment(teaser), item => item.segment).slice(0, 300);
  while (segments.length) {
    const candidate = segments.join('').replace(/\s+\S*$/u, '').trimEnd();
    if (candidate) {
      try { return renderRelay(author, lane, heading, relayOmission(candidate), source, language); }
      catch (error) {
        if (error.message !== 'post_too_long') throw error;
      }
    }
    segments.pop();
  }
  throw new Error('invalid_relay_description');
}

export function quotaError(entries, post, now) {
  const cutoff = now - 24 * 60 * 60 * 1000;
  if (entries.some(item => item.state === 'reserved')) return 'publication_pending_reconciliation';
  if (entries.some(item => item.body === post.body || (post.source && item.source === post.source) || (post.imageDigest && item.imageDigest === post.imageDigest))) return 'duplicate_post';
  const recent = entries.filter(item => item.createdAtMs > cutoff);
  if (recent.length >= DAILY_LIMIT) return 'daily_limit';
  if (recent.some(item => item.createdAtMs > now - MIN_INTERVAL_MS)) return 'minimum_interval';
  if (recent.some(item => item.author === post.author)) return 'author_daily_limit';
  return null;
}
