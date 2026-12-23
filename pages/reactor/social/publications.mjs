import { boundedJson, boundedText, isObject } from '../../../gh-apps/core/http-response.ts';
import { latestFirst, publicationPath } from '../../functions/_shared/digests.ts';

const ORIGIN = 'https://bartek.lol';
const APPVIEW = 'https://public.api.bsky.app/xrpc/';
const COLLECTION = 'app.bsky.feed.post';
const SLUG = /^[a-z0-9-]{1,120}$/u;
const DID = /^did:plc:[a-z2-7]{24}$/u;
const RKEY = /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/u;
const HANDLE = /^[a-z0-9.-]+\.[a-z0-9-]+$/iu;
const MAX_ARTICLE = 512 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 20;
const exact = (input, keys) => isObject(input) && Object.keys(input).every(key => keys.includes(key));
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const limitField = { type: 'integer', minimum: 1, maximum: MAX_LIMIT };
const cursorField = { type: 'string', maxLength: 512 };
const schema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const slugField = { type: 'string', maxLength: 120 };
export const PUBLICATION_TOOLS = [
  ['article_list', 'Browse published Hub articles, excluding Reactor and digests.', schema({ limit: limitField, cursor: slugField })],
  ['article_get', 'Read a published article as paginated Markdown.', schema({ slug: slugField,
    offset: { type: 'integer', minimum: 0, maximum: MAX_ARTICLE },
    max_chars: { type: 'integer', minimum: 1, maximum: 20000 } }, ['slug'])],
  ['bluesky_list', 'Browse public posts from the configured Bluesky account.', schema({ limit: limitField, cursor: cursorField })],
  ['bluesky_get', 'Read one public post by record key.', schema({ rkey: { type: 'string', pattern: RKEY.source } }, ['rkey'])],
];

function argsForList(input = {}, pattern) {
  if (!exact(input, ['limit', 'cursor']) ||
      (input.limit !== undefined && !integer(input.limit, 1, MAX_LIMIT)) ||
      (input.cursor !== undefined && (typeof input.cursor !== 'string' || !input.cursor || input.cursor.length > 512 ||
        (pattern && !pattern.test(input.cursor))))) throw new Error('invalid_arguments');
  return { limit: input.limit ?? DEFAULT_LIMIT, cursor: input.cursor };
}

async function assets(env, path) {
  if (!env.ASSETS?.fetch) throw new Error('article_assets_unavailable');
  const response = await env.ASSETS.fetch(ORIGIN + path);
  if (!response.ok) throw new Error('article_assets_unavailable');
  return response;
}

async function articles(env) {
  const values = await boundedJson(await assets(env, '/teksty/posts.json'), MAX_ARTICLE,
    'invalid_article_index', 'article_index_too_large');
  if (!Array.isArray(values) || values.some(row => !isObject(row) || typeof row.slug !== 'string' ||
      !SLUG.test(row.slug) || typeof row.title !== 'string' || typeof row.summary !== 'string' ||
      typeof row.date !== 'string' || row.digest === true)) throw new Error('invalid_article_index');
  return values.sort(latestFirst);
}

function article(row) {
  return { slug: row.slug, title: row.title, summary: row.summary, date: row.date,
    ...(typeof row.updated === 'string' ? { updated: row.updated } : {}),
    ...(typeof row.lang === 'string' ? { language: row.lang } : {}),
    ...(typeof row.kind === 'string' ? { kind: row.kind } : {}),
    tags: Array.isArray(row.tags) ? row.tags.filter(tag => typeof tag === 'string') : [],
    url: ORIGIN + publicationPath(row) };
}

async function articleList(env, input) {
  const { limit, cursor } = argsForList(input, SLUG);
  const items = await articles(env);
  const start = cursor === undefined ? 0 : items.findIndex(row => row.slug === cursor) + 1;
  if (cursor !== undefined && start === 0) throw new Error('invalid_cursor');
  const page = items.slice(start, start + limit);
  return { items: page.map(article), next_cursor: items.length > start + limit ? page.at(-1).slug : null };
}

async function articleGet(env, input) {
  if (!exact(input, ['slug', 'offset', 'max_chars']) || typeof input.slug !== 'string' || !SLUG.test(input.slug) ||
      (input.offset !== undefined && !integer(input.offset, 0, MAX_ARTICLE)) ||
      (input.max_chars !== undefined && !integer(input.max_chars, 1, 20000))) throw new Error('invalid_arguments');
  const row = (await articles(env)).find(item => item.slug === input.slug);
  if (!row) throw new Error('article_not_found');
  const text = await boundedText(await assets(env, publicationPath(row) + 'index.md'), MAX_ARTICLE, 'article_too_large');
  if (!/^# /mu.test(text)) throw new Error('article_markdown_unavailable');
  const chars = Array.from(text);
  const offset = input.offset ?? 0;
  if (offset > chars.length) throw new Error('invalid_offset');
  const end = Math.min(chars.length, offset + (input.max_chars ?? 12000));
  return { ...article(row), markdown: chars.slice(offset, end).join(''), total_chars: chars.length,
    next_offset: end < chars.length ? end : null };
}

async function publicGet(fetcher, method, params) {
  const url = APPVIEW + method + '?' + new URLSearchParams(params);
  let response;
  try {
    const init = { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json' } };
    response = await (fetcher === globalThis.fetch ? globalThis.fetch(url, init) : fetcher(url, init));
  } catch { throw new Error('bluesky_read_network'); }
  if (!response.ok) throw new Error('bluesky_read_http_' + response.status);
  return boundedJson(response, MAX_RESPONSE, 'invalid_bluesky_response', 'bluesky_response_too_large');
}

async function publicAccount(env, fetcher) {
  const handle = env.BLUESKY_HANDLE;
  if (typeof handle !== 'string' || !HANDLE.test(handle)) throw new Error('bluesky_not_configured');
  const profile = await publicGet(fetcher, 'app.bsky.actor.getProfile', { actor: handle });
  if (!isObject(profile) || typeof profile.did !== 'string' || !DID.test(profile.did) ||
      typeof profile.handle !== 'string' || profile.handle.toLowerCase() !== handle.toLowerCase()) {
    throw new Error('unexpected_bluesky_account');
  }
  return profile.did;
}

function publicPost(post, did) {
  if (!isObject(post) || post.author?.did !== did || typeof post.uri !== 'string' ||
      !post.uri.startsWith('at://' + did + '/' + COLLECTION + '/')) return null;
  const rkey = post.uri.split('/').at(-1);
  if (!RKEY.test(rkey) || post.uri !== 'at://' + did + '/' + COLLECTION + '/' + rkey ||
      !isObject(post.record) || post.record.$type !== COLLECTION ||
      typeof post.record.text !== 'string' || typeof post.record.createdAt !== 'string') return null;
  const { record } = post;
  const links = Array.isArray(record.facets) ? record.facets.flatMap(facet =>
    (Array.isArray(facet?.features) ? facet.features : []).filter(feature =>
      feature?.$type === 'app.bsky.richtext.facet#link' && typeof feature.uri === 'string').map(feature => feature.uri)) : [];
  const images = post.embed?.$type === 'app.bsky.embed.images#view' && Array.isArray(post.embed.images)
    ? post.embed.images.slice(0, 4).map(image => ({ alt: image.alt, url: image.fullsize })) : [];
  return { rkey, uri: post.uri, url: 'https://bsky.app/profile/' + did + '/post/' + rkey,
    text: record.text, created_at: record.createdAt,
    languages: Array.isArray(record.langs) ? record.langs : [], links: [...new Set(links)], images };
}

async function blueskyList(env, input, fetcher) {
  const { limit, cursor } = argsForList(input);
  const did = await publicAccount(env, fetcher);
  const data = await publicGet(fetcher, 'app.bsky.feed.getAuthorFeed', {
    actor: did, limit: String(limit), filter: 'posts_no_replies', includePins: 'false',
    ...(cursor === undefined ? {} : { cursor }),
  });
  if (!isObject(data) || !Array.isArray(data.feed) || data.feed.length > limit ||
      (data.cursor !== undefined && (typeof data.cursor !== 'string' || data.cursor.length > 512))) {
    throw new Error('invalid_bluesky_response');
  }
  // Author feeds also contain reposts. Never return another account's post.
  const items = data.feed.filter(item => !item?.reason && !item?.post?.record?.reply)
    .map(item => publicPost(item?.post, did)).filter(Boolean);
  return { items, next_cursor: data.cursor || null };
}

async function blueskyGet(env, input, fetcher) {
  if (!exact(input, ['rkey']) || typeof input.rkey !== 'string' || !RKEY.test(input.rkey)) {
    throw new Error('invalid_arguments');
  }
  const did = await publicAccount(env, fetcher);
  const uri = 'at://' + did + '/' + COLLECTION + '/' + input.rkey;
  const data = await publicGet(fetcher, 'app.bsky.feed.getPosts', { uris: uri });
  if (!isObject(data) || !Array.isArray(data.posts)) throw new Error('invalid_bluesky_response');
  const post = data.posts.find(item => item?.uri === uri);
  const value = publicPost(post, did);
  if (!value) throw new Error('bluesky_post_not_found');
  return value;
}

export async function callPublicationTool(env, name, input, fetcher = fetch) {
  if (name === 'article_list') return articleList(env, input);
  if (name === 'article_get') return articleGet(env, input);
  if (name === 'bluesky_list') return blueskyList(env, input, fetcher);
  if (name === 'bluesky_get') return blueskyGet(env, input, fetcher);
  throw new Error('unknown_tool');
}
