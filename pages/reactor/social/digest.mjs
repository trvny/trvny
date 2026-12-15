import { AUTHORS } from './authors.mjs';
import { boundedText, isObject } from '../../../gh-apps/core/http-response.ts';
import { MAX_REQUEST_BYTES, digestHash, getPublishedIssue, listPublishedIssues, parseDigestEnvelope,
  publishDigestIssue, staticDigestIndex, validDate } from '../../functions/_shared/digest-runtime.js';
import { relayDigest } from './relay.mjs';

const ORIGIN = 'https://bartek.lol';
const SCHEMA = ORIGIN + '/przeglad/magazine.schema.json';
const GUIDE = ORIGIN + '/przeglad/llms.txt';
const encoder = new TextEncoder();
const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const url = date => ORIGIN + '/przeglad/' + date + '/';
const error = (code, detail) => ({ ok: false, error: code, ...(detail ? { detail } : {}) });

export function canPublishDigest(env, author) {
  if (env.IBC_DIGEST_PUBLISH_ENABLED !== 'true') return false;
  return author === 'owner' || (AUTHORS.includes(author) &&
    typeof env.IBC_DIGEST_PUBLISH_AUTHORS === 'string' &&
    env.IBC_DIGEST_PUBLISH_AUTHORS.split(',').map(value => value.trim()).includes(author));
}

function context(env, body) {
  return { env, request: new Request(ORIGIN + '/api/przeglad/publish', {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
  }) };
}

const issueField = { type: 'string', maxLength: MAX_REQUEST_BYTES,
  description: 'Complete v2 JSON issue: date, title, description, magazine. Schema: ' + SCHEMA + '; guide: ' + GUIDE };
export const DIGEST_READ_TOOLS = [
  ['digest_list', 'Published CoCzyDziennik archive.', {
    type: 'object', additionalProperties: false, properties: {
      limit: { type: 'integer', minimum: 1, maximum: 30 }, before: { type: 'string', description: 'Exclusive YYYY-MM-DD cursor.' },
    },
  }],
  ['digest_get', 'Read full published issue.', { type: 'object', additionalProperties: false,
    required: ['date'], properties: { date: { type: 'string' } } }],
  ['digest_preview', 'Validate complete v2 magazine; return preview digest.', { type: 'object', additionalProperties: false,
    required: ['issue_json'], properties: { issue_json: issueField } }],
];
export const DIGEST_WRITE_TOOL = ['digest_publish', 'Publish previewed full v2 issue on Hub; attempt Bluesky teaser.',
  { type: 'object', additionalProperties: false, required: ['issue_json', 'preview_digest'],
    properties: { issue_json: issueField, preview_digest: { type: 'string' } } }];

function exact(input, keys) {
  return isObject(input) && Object.keys(input).every(key => keys.includes(key));
}

async function archive(env, args = {}) {
  if (!exact(args, ['limit', 'before']) || (args.before !== undefined && !validDate(args.before)) ||
      (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 30))) return error('invalid_arguments');
  if (!env.DIGEST_DB) return error('digest_storage_unavailable');
  const [historic, live] = await Promise.all([staticDigestIndex(context(env)), listPublishedIssues(env)]);
  const rows = new Map(live.map(item => [item.date, item]));
  for (const item of historic) rows.set(item.id, item);
  const items = [...rows.entries()].filter(([date]) => args.before === undefined || date < args.before)
    .sort(([a], [b]) => b.localeCompare(a));
  const limit = args.limit ?? 12;
  const page = items.slice(0, limit).map(([date, item]) => ({
    date, title: item.title, description: item.description, url: url(date),
  }));
  return { ok: true, issues: page, next: items.length > limit ? page.at(-1).date : null };
}

async function getIssue(env, args) {
  if (!exact(args, ['date']) || !validDate(args.date)) return error('invalid_arguments');
  if (!env.DIGEST_DB) return error('digest_storage_unavailable');
  const { date } = args;
  const historic = (await staticDigestIndex(context(env))).find(item => item.id === date);
  if (historic) {
    const response = await env.ASSETS.fetch(url(date) + 'index.md');
    if (!response.ok) return error('digest_archive_unavailable');
    const markdown = await boundedText(response, MAX_REQUEST_BYTES, 'digest_archive_too_large');
    return { ok: true, issue: { date, title: historic.title, description: historic.description, markdown }, url: url(date) };
  }
  const issue = await getPublishedIssue(env, date);
  return issue ? { ok: true, issue, url: url(date) } : error('digest_not_found');
}

async function previewKey(author, value) {
  const bytes = encoder.encode(JSON.stringify(['ibc-digest-v2', author, digestHash(value)]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}

async function edition(env, author, args, publish, fetcher) {
  if (!exact(args, publish ? ['issue_json', 'preview_digest'] : ['issue_json']) ||
      typeof args.issue_json !== 'string' || (publish && typeof args.preview_digest !== 'string')) return error('invalid_arguments');
  if (publish && !canPublishDigest(env, author)) return error('digest_publication_disabled');
  if (encoder.encode(args.issue_json).length > MAX_REQUEST_BYTES) return error('digest_too_large');
  const parsed = parseDigestEnvelope('application/json', args.issue_json);
  if (!parsed.ok) return error('invalid_digest', parsed.error);
  const value = parsed.value;
  if (!value.magazine?.sections?.length || value.markdown) return error('digest_v2_required', 'Use a complete magazine with sections; omit markdown.');
  if (!env.DIGEST_DB) return error('digest_storage_unavailable');
  const digest = await previewKey(author, value);
  if (publish && args.preview_digest !== digest) return error('preview_digest_mismatch');
  const today = day();
  if (!publish) {
    const historic = (await staticDigestIndex(context(env))).some(item => item.id === value.date);
    const existing = await getPublishedIssue(env, value.date);
    const occupied = historic || (existing && digestHash(existing) !== digestHash(value));
    return { ok: true, date: value.date, title: value.title, description: value.description,
      sections: value.magazine.sections.map(section => ({ kind: section.kind, title: section.title, cards: section.cards?.length ?? 0 })),
      url: url(value.date), digest, enabled: canPublishDigest(env, author),
      blocked: value.date !== today ? 'digest_today_only' : occupied ? 'digest_date_occupied' : null };
  }
  // Delegated MCP publishing is for today's edition, not archive backfill.
  if (value.date !== today) return error('digest_today_only');
  const response = await publishDigestIssue(context(env, args.issue_json));
  const receipt = await response.json();
  if (!response.ok || receipt.status !== 'published') return error('digest_publish_failed', receipt.error || 'Publication unavailable.');
  let bluesky;
  try {
    const posted = await relayDigest(env, receipt.date, fetcher);
    bluesky = { status: 'published', url: posted.url };
  } catch (reason) {
    const code = reason instanceof Error && /^[a-z][a-z0-9_]{2,80}$/u.test(reason.message) ? reason.message : 'social_relay_failed';
    bluesky = { status: code === 'publication_pending_reconciliation' ? 'unconfirmed' : 'not_published', reason: code };
  }
  // Hub success is independent of the Bluesky quota or upstream availability.
  return { ok: true, status: 'published', date: receipt.date, url: receipt.url, bluesky };
}

export async function callDigestTool(env, author, name, args, fetcher = fetch) {
  if (name === 'digest_list') return archive(env, args);
  if (name === 'digest_get') return getIssue(env, args);
  if (name === 'digest_preview' || name === 'digest_publish') return edition(env, author, args, name === 'digest_publish', fetcher);
  return error('unknown_tool');
}
