import { isObject } from './models.ts';
import type {
  Draft, IndexEntry, IndexState, OidcClaims, PageInput, PublishedPost, ReactorEnv, StoredProposal,
  ReactorRenderer, ReactorView, ResponseOptions,
} from './models.ts';
import { iconAsset, isIconPath } from './icons.mjs';
import { WEBMCP_SCRIPT, HUB_WEBMCP_SCRIPT, HUB_PROPOSAL_WEBMCP_SCRIPT } from './webmcp.mjs';
import { discoveryResponse, renderLlms, collectionStructuredData } from './agent-discovery.mjs';
import { publicJson, submitProposal, listProposals, getProposal, rejectProposal, submissionKey, releaseSlot } from './submissions.ts';
import {
  SHITPOST_MEME_LINE_HARD_MAX_CHARS,
  SHITPOST_TEXT_HARD_MAX_CHARS,
} from './limits.mjs';
import { fitMemeCaption, getMemeTemplate, memeImageUrl, normalizeMemeLook } from './templates.mjs';
import { PUBLIC_ORIGIN as SITE_URL, HUB_ORIGIN, HUB_REACTOR_PATH, READER_URL, WORKER_ORIGIN, PUBLISH_AUDIENCE as OIDC_AUDIENCE, POST_ID_PATTERN, POST_ID } from './urls.mjs';
import { OUTPUT_LANGUAGES } from './languages.mjs';
import { educationalSourceHref } from './source-topic.mjs';
import { authorBadge, postAuthor, BADGE_ORIGIN } from './social/authors.mjs';

const REACTOR_HOSTS = new Set([SITE_URL, WORKER_ORIGIN].map(origin => new URL(origin).hostname));
const RELOCATED_PATHS = new Set(['/', '/archive', '/sitemap.xml', '/llms.txt', '/llms-full.txt']);
const HUB_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://bartek.lol; img-src 'self' https://api.memegen.link " + BADGE_ORIGIN + "; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const POST_PATH = new RegExp('^/posts/(' + POST_ID_PATTERN + ')$', 'u');
const POST_OBJECT = new RegExp('^posts/(' + POST_ID_PATTERN + ')\\.json$', 'u');
const READER_PATHS = new Set([
  '/', '/archive', '/rss.xml', '/feed.xml', '/atom.xml', '/feed.json', '/sitemap.xml',
  '/webmcp.js', '/llms.txt', '/llms-full.txt', '/site.webmanifest', '/browserconfig.xml',
]);

const PAGE_LOCALES = new Map([
  ['pl', 'pl_PL'], ['en', 'en_US'], ['de', 'de_DE'], ['fr', 'fr_FR'], ['es', 'es_ES'],
  ['it', 'it_IT'], ['ru', 'ru_RU'], ['ja', 'ja_JP'], ['zh-Hans', 'zh_CN'],
]);

const FEED_TITLE = 'Reactor';
const FEED_DESCRIPTION = 'Komentarze i obserwacje z pogranicza technologii, kultury i codzienności.';
const FEED_LIMIT = 50;
const ARCHIVE_PAGE_SIZE = 25;
const MAX_BODY_BYTES = 64 * 1024;
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const OIDC_CONFIG_URL = `${OIDC_ISSUER}/.well-known/openid-configuration`;
const EXPECTED_REPOSITORY = 'trvny/trvny';
const EXPECTED_REF = 'refs/heads/main';
const EXPECTED_WORKFLOW_REF = `${EXPECTED_REPOSITORY}/.github/workflows/shitpost-reactor.yml@${EXPECTED_REF}`;
const ALLOWED_EVENTS = new Set(['schedule', 'workflow_dispatch']);

function isXml10Char(char: string) {
  const code = char.codePointAt(0);
  if (code === undefined) return false;
  return code === 0x09
    || code === 0x0A
    || code === 0x0D
    || (code >= 0x20 && code <= 0xD7FF)
    || (code >= 0xE000 && code <= 0xFFFD)
    || (code >= 0x10000 && code <= 0x10FFFF);
}

function cleanXml(value: unknown) {
  return Array.from(String(value ?? '')).filter(isXml10Char).join('');
}

export function escapeXml(value: unknown) {
  return cleanXml(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeHtml(value: unknown) {
  return cleanXml(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cdata(value: string) {
  return `<![CDATA[${String(value).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
}

function shortTitle(caption: string) {
  const oneLine = String(caption || '').replace(/\s+/gu, ' ').trim();
  return oneLine.length <= 120 ? oneLine : `${oneLine.slice(0, 117)}...`;
}

function postLanguage(post: { language?: unknown }) {
  const code = post?.language;
  return typeof code === 'string' && /^[a-z]{2,3}(?:-(?:[A-Z][a-z]{3}|[A-Z]{2}))?$/u.test(code)
    ? code : null;
}

// Stored topic may be an internal lane instruction or a sourced headline.
// Prefer the subject, not the provider prefix, URL, or generation instructions.
function postTitle(post: Draft) {
  const modelTitle = typeof post.content?.title === 'string' ? post.content.title.trim() : '';
  // Multilingual entries use their generated title, not the original headline's language.
  if (postLanguage(post) && modelTitle && !/\b(?:shitpost|meme)\b|żart/iu.test(modelTitle)) return shortTitle(modelTitle);
  const raw = typeof post.topic === 'string' ? post.topic.replace(/\s+/gu, ' ').trim() : '';
  const internal = /^(?:Bacon Ipsum emergency|A recent world headline|An original absurd internet joke|Evergreen Polish political satire|Polish political satire inspired by)/iu;
  if (raw && !internal.test(raw)) {
    const sourced = /\s+\(https?:\/\/[^()\s]+\)$/iu.test(raw);
    let candidate = raw.replace(/\s+\(https?:\/\/[^()\s]+\)$/iu, '')
      .replace(/^Polish politics\s*\/\s*/iu, '');
    if (sourced) candidate = candidate.replace(/^[^:]{2,50}:\s*/u, '');
    if (candidate.trim() && !/https?:\/\//iu.test(candidate)) return shortTitle(candidate);
  }
  if (modelTitle && !/\b(?:shitpost|meme)\b|żart/iu.test(modelTitle)) return shortTitle(modelTitle);
  return shortTitle(postSummary(post).split(/\r?\n/u).find((line) => line.trim()) || FEED_TITLE);
}

function nonEmptyString(value: unknown, field: string, maxLength: number) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`invalid_${field}`);
  const result = value.trim();
  if (result.length > maxLength) throw new Error(`invalid_${field}_length`);
  return result;
}

function optionalHeadline(content: Record<string, unknown>) {
  const title = typeof content.title === 'string'
    ? content.title.replace(/\s+/gu, ' ').trim().slice(0, 120) : '';
  return title ? { title } : {};
}

export function validateRecord(input: unknown): Draft {
  if (!isObject(input)) throw new Error('invalid_record');
  if (input.schema_version !== 1 && input.schema_version !== 2) throw new Error('invalid_schema_version');
  const generatedAt = nonEmptyString(input.generated_at, 'generated_at', 64);
  if (!Number.isFinite(Date.parse(generatedAt))) throw new Error('invalid_generated_at');

  const skill = input.skill;
  if (!isObject(skill)) throw new Error('invalid_skill');

  let topic = null;
  if (input.topic !== null && input.topic !== undefined) {
    topic = nonEmptyString(input.topic, 'topic', 2_000);
  }

  if (input.language != null && !postLanguage(input)) throw new Error('invalid_language');
  const language = postLanguage(input);
  const common = {
    ...(language ? { language } : {}),
    generated_at: new Date(generatedAt).toISOString(),
    provider: nonEmptyString(input.provider, 'provider', 200),
    model: nonEmptyString(input.model, 'model', 200),
    skill: {
      source: nonEmptyString(skill.source, 'skill_source', 2_000),
      sha256: nonEmptyString(skill.sha256, 'skill_sha256', 128),
    },
    topic,
  };

  if (input.schema_version === 1) {
    const meme = input.meme;
    if (!isObject(meme)) throw new Error('invalid_meme');
    return {
      ...common,
      schema_version: 1,
      meme: {
        dialect: nonEmptyString(meme.dialect, 'dialect', 200),
        format: nonEmptyString(meme.format, 'format', 200),
        caption: nonEmptyString(meme.caption, 'caption', 700),
        visual: nonEmptyString(meme.visual, 'visual', 2_000),
        alt_text: nonEmptyString(meme.alt_text, 'alt_text', 1_000),
      },
    };
  }

  const content = input.content;
  if (!isObject(content)) throw new Error('invalid_content');
  if (content.kind === 'text') {
    return {
      ...common,
      schema_version: 2,
      content: {
        kind: 'text',
        ...optionalHeadline(content),
        text: nonEmptyString(content.text, 'text', SHITPOST_TEXT_HARD_MAX_CHARS),
      },
    };
  }
  if (content.kind === 'meme') {
    const template = nonEmptyString(content.template, 'template', 80);
    if (!getMemeTemplate(template)) throw new Error('invalid_meme_template');
    if (typeof content.top_text !== 'string' || typeof content.bottom_text !== 'string') {
      throw new Error('invalid_meme_text');
    }
    const topText = content.top_text.trim();
    const bottomText = content.bottom_text.trim();
    if (!topText && !bottomText) throw new Error('invalid_meme_text');
    if (
      topText.length > SHITPOST_MEME_LINE_HARD_MAX_CHARS
      || bottomText.length > SHITPOST_MEME_LINE_HARD_MAX_CHARS
    ) throw new Error('invalid_meme_text_length');
    const look = normalizeMemeLook(content);
    const fittedTop = fitMemeCaption(topText);
    const fittedBottom = fitMemeCaption(bottomText, true);
    memeImageUrl(template, fittedTop, fittedBottom, look);
    return {
      ...common,
      schema_version: 2,
      content: {
        kind: 'meme',
        ...optionalHeadline(content),
        template,
        top_text: fittedTop,
        bottom_text: fittedBottom,
        ...look,
      },
    };
  }
  throw new Error('invalid_content_kind');
}

// Keep only the losing draft in private R2, never in public feeds.
const PUBLISH_LANGUAGES = new Set(OUTPUT_LANGUAGES.map(({ code }) => code));

// Archived entries keep their original language; only new writes are restricted.
export function validatePublishLanguage<T extends { language?: string } | null | undefined>(record: T): T {
  if (!record?.language || !PUBLISH_LANGUAGES.has(record.language)) throw new Error('unsupported_publish_language');
  return record;
}

export function validateEditorial(value: unknown, record: Draft) {
  if (value == null) return null;
  if (record.schema_version !== 2 || !isObject(value)
    || !Array.isArray(value.candidates) || value.candidates.length < 1 || value.candidates.length > 2) {
    throw new Error('invalid_editorial');
  }
  const candidates = value.candidates.map((item) => {
    if (!isObject(item)) throw new Error('invalid_editorial_candidate');
    const candidate = validateRecord({ ...record, content: item.content });
    if (candidate.schema_version !== 2) throw new Error('invalid_editorial_candidate');
    return {
      provider: nonEmptyString(item.provider, 'editorial_provider', 200),
      model: nonEmptyString(item.model, 'editorial_model', 200),
      content: candidate.content,
    };
  });
  const pick = value.pick;
  if (typeof pick !== 'number' || !Number.isInteger(pick) || pick < 0 || pick >= candidates.length) throw new Error('invalid_editorial_pick');
  const judgeSource = isObject(value.judge) ? value.judge : null;
  const judge = value.judge == null ? null : {
    provider: nonEmptyString(judgeSource?.provider, 'editorial_judge_provider', 200),
    model: nonEmptyString(judgeSource?.model, 'editorial_judge_model', 200),
  };
  // One survivor needs no private vault entry. Two finalists: store only loser.
  if (candidates.length === 1) return null;
  return {
    runner_up: candidates[1 - pick],
    winner: { provider: candidates[pick].provider, model: candidates[pick].model },
    pick, judge,
    why: typeof value.why === 'string' ? value.why.slice(0, 300) : '',
    revised: value.revised === true,
    generated_at: record.generated_at,
    language: record.language || null,
    topic: record.topic,
  };
}

// One full index serves the archive and the bounded feed/homepage views.
// Older versions stored only the newest 250 IDs in a raw array.
function normalizeIndex(value: unknown): IndexEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    if (!POST_ID.test(item.id || '')) continue;
    if (!Number.isFinite(Date.parse(item.published_at || ''))) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push({ id: item.id, published_at: new Date(item.published_at).toISOString() });
  }
  return result.sort((a, b) =>
    b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id));
}

async function readIndexState(env: ReactorEnv): Promise<IndexState> {
  const object = await env.FEED.get('index.json');
  if (!object) return { entries: [], complete: false, etag: null };
  try {
    const data = await object.json();
    // Older Workers require the JSON body to remain an array. The metadata
    // marker distinguishes a complete archive index from a legacy 250-item
    // array without breaking a possible code rollback.
    if (isObject(data) && data.version === 2 && Array.isArray(data.entries)) {
      return { entries: normalizeIndex(data.entries), complete: true, etag: object.etag };
    }
    return {
      entries: normalizeIndex(data),
      complete: Array.isArray(data) && object.customMetadata?.archive_index_version === '2',
      etag: object.etag,
    };
  } catch {
    return { entries: [], complete: false, etag: object.etag };
  }
}

async function readIndex(env: ReactorEnv) {
  return (await readIndexState(env)).entries;
}

// Legacy indexes dropped entries after 250. Rehydrate those once from
// canonical R2 post metadata; normal v2 archive reads never list the bucket.
// A legacy archive GET scans without writing; the next authenticated publish
// persists the complete v2 index, preserving the Worker write boundary.
export async function readCompleteIndex(env: ReactorEnv, state: IndexState | null = null, reconcile = false) {
  state ||= await readIndexState(env);
  if (state.complete && !reconcile) return state.entries;
  const entries = [...state.entries];
  const seen = new Set(entries.map((entry) => entry.id));
  let cursor: string | null = null;
  do {
    const page: R2Objects = await env.FEED.list({
      prefix: 'posts/',
      limit: 500,
      include: ['customMetadata'],
      ...(cursor ? { cursor } : {}),
    });
    for (const object of page.objects) {
      const id = POST_OBJECT.exec(object.key)?.[1];
      if (!id || seen.has(id)) continue;
      const timestamp = object.customMetadata?.published_at || object.uploaded;
      const published = new Date(timestamp);
      if (!Number.isFinite(published.getTime())) continue;
      seen.add(id);
      entries.push({ id, published_at: published.toISOString() });
    }
    if (page.truncated && !page.cursor) throw new Error('archive_migration_cursor_missing');
    cursor = page.truncated ? page.cursor : null;
  } while (cursor);
  return normalizeIndex(entries);
}

function writeIndex(env: ReactorEnv, entries: IndexEntry[], etag: string | null) {
  const index = normalizeIndex(entries);
  return env.FEED.put('index.json', `${JSON.stringify(index)}\n`, {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { archive_index_version: '2' },
    onlyIf: etag ? { etagMatches: etag } : new Headers({ 'if-none-match': '*' }),
  });
}

export async function ensureIndexed(env: ReactorEnv, post: IndexEntry) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = await readIndexState(env);
    // Reconcile stored posts; reject stale snapshots from concurrent publishers.
    const entries = await readCompleteIndex(env, state, true);
    const next = [{ id: post.id, published_at: post.published_at }, ...entries.filter((entry) => entry.id !== post.id)];
    if (await writeIndex(env, next, state.etag) !== null) return;
  }
  throw new Error('archive_index_update_conflict');
}

export async function readPost(env: ReactorEnv, id: string): Promise<PublishedPost | null> {
  const object = await env.FEED.get(`posts/${id}.json`);
  if (!object) return null;
  try {
    return await object.json<PublishedPost>();
  } catch {
    return null;
  }
}

async function readPosts(env: ReactorEnv, limit = FEED_LIMIT) {
  const index = (await readIndex(env)).slice(0, limit);
  const posts = await Promise.all(index.map((entry) => readPost(env, entry.id)));
  return posts.filter(post => post !== null);
}

async function renderArchive(env: ReactorEnv, url: URL, renderPage: ReactorRenderer['view'], siteUrl: string) {
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null && !POST_ID.test(cursor)) {
    return response('invalid cursor\n', 'text/plain; charset=utf-8', { status: 400, cache: 'no-store' });
  }

  const index = await readCompleteIndex(env);
  const anchor = cursor ? index.findIndex((entry) => entry.id === cursor) : -1;
  if (cursor && anchor < 0) {
    return response('unknown cursor\n', 'text/plain; charset=utf-8', { status: 400, cache: 'no-store' });
  }

  // Anchor pages to a stable post ID, not an offset: new posts at the front
  // never shift the items seen while paging through older posts.
  const start = anchor + 1;
  const entries = index.slice(start, start + ARCHIVE_PAGE_SIZE);
  const posts = (await Promise.all(entries.map((entry) => readPost(env, entry.id)))).filter(post => post !== null);
  const olderCursor = start + entries.length < index.length ? entries.at(-1)?.id : null;
  const newerStart = Math.max(0, start - ARCHIVE_PAGE_SIZE);
  const newerCursor = newerStart > 0 ? index[newerStart - 1].id : null;
  const olderHref = olderCursor ? `/archive?cursor=${encodeURIComponent(olderCursor)}` : null;
  const newerHref = start > 0
    ? `/archive${newerCursor ? `?cursor=${encodeURIComponent(newerCursor)}` : ''}`
    : null;
  const canonicalUrl = cursor ? `${siteUrl}/archive?cursor=${encodeURIComponent(cursor)}` : `${siteUrl}/archive`;
  // Cursor pages only re-list posts; keep crawl paths, index posts and /archive instead.
  return renderHtml(renderPage, pageView({
    mode: 'archive', title: `${FEED_TITLE} archive`, posts, canonicalUrl, olderHref, newerHref, siteUrl,
    robots: cursor ? 'noindex,follow' : undefined,
  }));
}

function postSummary(post: Draft) {
  if (post.schema_version === 2 && post.content?.kind === 'text') return post.content.text;
  if (post.schema_version === 2 && post.content?.kind === 'meme') {
    return [post.content.top_text, post.content.bottom_text].filter(Boolean).join(' / ');
  }
  return post.meme?.caption || 'Notatka';
}

function postKind(post: Draft) {
  return post.schema_version === 2 ? post.content?.kind || 'text' : 'text';
}

function postImageUrl(post: Draft) {
  if (post.schema_version !== 2 || post.content?.kind !== 'meme') return null;
  // Stored posts are not re-validated; a template later dropped from the set
  // must degrade one post to text, not fail every feed render.
  try {
    return memeImageUrl(post.content.template, post.content.top_text, post.content.bottom_text, post.content);
  } catch {
    return null;
  }
}

function postAlt(post: Draft) {
  if (post.schema_version !== 2 || post.content?.kind !== 'meme') return postSummary(post);
  const template = getMemeTemplate(post.content.template);
  const text = [post.content.top_text, post.content.bottom_text].filter(Boolean).join(' / ');
  return `${template?.name || 'Meme'}: ${text}`;
}

function postView(post: PublishedPost, basePath: string) {
  return {
    href: `${basePath}/posts/${post.id}`,
    title: cleanXml(postTitle(post)),
    summary: cleanXml(postSummary(post)),
    image: postImageUrl(post),
    alt: cleanXml(postAlt(post)),
    published: cleanXml(post.published_at),
    authorBadge: authorBadge(postAuthor(post)),
    // Community approval and IBC posts may carry author-supplied topics, not generator provenance.
    sourceHref: /^gh-\d+-\d+$/u.test(post.id) && !post.submission && post.provider !== 'community'
      ? educationalSourceHref(post.topic) : null,
  };
}

function feedContentHtml(post: Draft) {
  const image = postImageUrl(post);
  if (image) {
    return `<p><img src="${escapeHtml(image)}" alt="${escapeHtml(postAlt(post))}"></p>`;
  }
  return `<p>${escapeHtml(postSummary(post)).replaceAll('\n', '<br>')}</p>`;
}

function publicPostUrl(post: Pick<PublishedPost, 'id'>, siteUrl = READER_URL) {
  return `${siteUrl}/posts/${post.id}`;
}

function latestChange(posts: PublishedPost[]) {
  return posts.reduce((latest, post) => {
    const changed = post.updated_at || post.published_at;
    return changed > latest ? changed : latest;
  }, new Date(0).toISOString());
}

export function renderRss(posts: PublishedPost[], siteUrl = SITE_URL) {
  const latest = latestChange(posts);
  const items = posts.map((post) => {
    const summary = postSummary(post);
    return `    <item>
      <title>${escapeXml(postTitle(post))}</title>
      <link>${escapeXml(publicPostUrl(post))}</link>
      <guid isPermaLink="${post.url === publicPostUrl(post)}">${escapeXml(post.url)}</guid>
      <pubDate>${escapeXml(new Date(post.published_at).toUTCString())}</pubDate>
      <category>${escapeXml(postKind(post))}</category>
      <description>${escapeXml(summary)}</description>
      <content:encoded>${cdata(feedContentHtml(post))}</content:encoded>
    </item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(FEED_TITLE)}</title>
    <link>${escapeXml(`${READER_URL}/`)}</link>
    <description>${escapeXml(FEED_DESCRIPTION)}</description>
    <lastBuildDate>${escapeXml(new Date(latest).toUTCString())}</lastBuildDate>
    <generator>TRAVNY</generator>
    <ttl>5</ttl>
    <image>
      <url>${escapeXml(`${siteUrl}/favicon-96x96.png`)}</url>
      <title>${escapeXml(FEED_TITLE)}</title>
      <link>${escapeXml(`${READER_URL}/`)}</link>
      <width>96</width>
      <height>96</height>
    </image>
    <atom:link href="${escapeXml(`${siteUrl}/rss.xml`)}" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`;
}

export function renderAtom(posts: PublishedPost[], siteUrl = SITE_URL) {
  const latest = latestChange(posts);
  const entries = posts.map((post) => {
    const summary = postSummary(post);
    const html = feedContentHtml(post);
    const badge = authorBadge(postAuthor(post));
    return `  <entry${postLanguage(post) ? ` xml:lang="${postLanguage(post)}"` : ''}>
    <title>${escapeXml(postTitle(post))}</title>
    <id>${escapeXml(post.url)}</id>
    <link href="${escapeXml(publicPostUrl(post))}" rel="alternate" type="text/html" />
    <published>${escapeXml(post.published_at)}</published>
    <updated>${escapeXml(post.updated_at || post.published_at)}</updated>
    ${badge ? `<author><name>${escapeXml(badge.name)}</name></author>` : ''}
    <category term="${escapeXml(postKind(post))}" />
    <summary type="text">${escapeXml(summary)}</summary>
    <content type="html">${escapeXml(html)}</content>
  </entry>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escapeXml(FEED_TITLE)}</title>
  <subtitle>${escapeXml(FEED_DESCRIPTION)}</subtitle>
  <id>${escapeXml(`${READER_URL}/`)}</id>
  <link href="${escapeXml(`${READER_URL}/`)}" rel="alternate" type="text/html" />
  <link href="${escapeXml(`${siteUrl}/atom.xml`)}" rel="self" type="application/atom+xml" />
  <updated>${escapeXml(latest)}</updated>
  <generator uri="https://github.com/trvny/trvny">TRAVNY</generator>
  <icon>${escapeXml(`${siteUrl}/favicon.svg`)}</icon>
  <logo>${escapeXml(`${siteUrl}/icon-512.png`)}</logo>
  <author><name>TRAVNY</name></author>
${entries}
</feed>
`;
}

export function renderJsonFeed(posts: PublishedPost[], siteUrl = SITE_URL) {
  return `${JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: FEED_TITLE,
    home_page_url: `${READER_URL}/`,
    feed_url: `${siteUrl}/feed.json`,
    description: FEED_DESCRIPTION,
    language: 'mul',
    icon: `${siteUrl}/icon-512.png`,
    favicon: `${siteUrl}/favicon-32x32.png`,
    items: posts.map((post) => {
      const summary = postSummary(post);
      const image = postImageUrl(post);
      const author = postAuthor(post);
      const badge = authorBadge(author);
      return {
        id: post.url,
        url: publicPostUrl(post),
        title: postTitle(post),
        ...(postLanguage(post) ? { language: postLanguage(post) } : {}),
        content_html: feedContentHtml(post),
        summary,
        date_published: post.published_at,
        date_modified: post.updated_at || post.published_at,
        tags: [postKind(post)],
        ...(badge ? { authors: [{ name: badge.name }], _ibc_author: author } : {}),
        ...(image ? { image } : {}),
      };
    }),
  }, null, 2)}\n`;
}

function renderSitemap(entries: IndexEntry[], siteUrl: string) {
  const posts = entries.slice(0, 49_998); // Sitemap URL limit minus home and archive.
  // lastmod: post publication date; home/archive change with the newest post.
  const newest = posts[0]?.published_at;
  const items = [
    { path: '/', lastmod: newest },
    { path: '/archive', lastmod: newest },
    ...posts.map(({ id, published_at }) => ({ path: '/posts/' + id, lastmod: published_at })),
  ];
  const urls = items.map(({ path, lastmod }) =>
    `  <url><loc>${escapeXml(siteUrl + path)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}


function sitemapResult(entries: IndexEntry[], siteUrl: string, ttl = 3600) {
  return response(renderSitemap(entries, siteUrl), 'application/xml; charset=utf-8', {
    cache: 'public, max-age=' + ttl,
  });
}

async function sitemapResponse(env: ReactorEnv, ctx: ExecutionContext, siteUrl: string) {
  let state;
  try {
    state = await readIndexState(env);
    if (state.complete) return sitemapResult(state.entries, siteUrl);

    // Reuse a recovered legacy snapshot until the next publisher migrates the index.
    const cache = ctx ? (globalThis.caches as CacheStorage & { default?: Cache } | undefined)?.default : undefined;
    const key = new Request(siteUrl + '/sitemap.xml');
    const cached = await cache?.match(key).catch(() => undefined);
    if (cached) return cached;
    const result = sitemapResult(await readCompleteIndex(env, state), siteUrl);
    if (cache) ctx.waitUntil(cache.put(key, result.clone()).catch(() => {}));
    return result;
  } catch {
    return sitemapResult(state?.entries ?? [], siteUrl, 60);
  }
}

function renderRobots() {
  return `# AI crawlers and user-triggered fetchers explicitly welcome.
User-agent: GPTBot
User-agent: OAI-SearchBot
User-agent: OAI-AdsBot
User-agent: ChatGPT-User
User-agent: anthropic-ai
User-agent: ClaudeBot
User-agent: Claude-SearchBot
User-agent: Claude-User
User-agent: Claude-Agent
User-agent: Claude-Web
User-agent: PerplexityBot
User-agent: Perplexity-User
User-agent: MistralAI-Index
User-agent: MistralAI-Training
User-agent: MistralAI-User
User-agent: KimiBot
User-agent: Kimi-SearchBot
User-agent: Kimi-User
User-agent: Meta-WebIndexer
User-agent: Meta-ExternalFetcher
User-agent: Meta-ExternalAgent
User-agent: Meta-ExternalAds
User-agent: facebookexternalhit
User-agent: HatchFeed
User-agent: Googlebot
User-agent: Googlebot-News
User-agent: Googlebot-Image
User-agent: Googlebot-Video
User-agent: Googlebot-Mobile
User-agent: GoogleOther
User-agent: GoogleOther-Image
User-agent: GoogleOther-Video
User-agent: Google-InspectionTool
User-agent: Google-Extended
User-agent: Google-Agent
User-agent: APIs-Google
User-agent: Applebot
User-agent: Applebot-Extended
User-agent: BingBot
User-agent: DuckDuckBot
User-agent: DuckAssistBot
User-agent: YandexBot
User-agent: YandexFavicons
User-agent: QwantBot
User-agent: SeznamBot
User-agent: MojeekBot
User-agent: SeekportBot
User-agent: search.marginalia.nu
User-agent: CCBot
User-agent: SemanticScholarBot
Content-Signal: ai-train=yes, search=yes, ai-input=yes
Allow: /

User-agent: *
Content-Signal: ai-train=yes, search=yes, ai-input=yes
Allow: /

Sitemap: ${READER_URL}/sitemap.xml
`;
}


function renderManifest(basePath: string) {
  return `${JSON.stringify({
    id: basePath + '/',
    name: FEED_TITLE,
    short_name: 'Reactor',
    description: FEED_DESCRIPTION,
    lang: 'pl-PL',
    dir: 'ltr',
    start_url: basePath + '/',
    scope: basePath + '/',
    display: 'standalone',
    orientation: 'any',
    categories: ['entertainment'],
    background_color: '#111111',
    theme_color: '#111111',
    icons: [
      { src: basePath + '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: basePath + '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: basePath + '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: basePath + '/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }, null, 2)}\n`;
}

function renderBrowserConfig(basePath: string) {
  return `<?xml version="1.0" encoding="utf-8"?>
<browserconfig>
  <msapplication>
    <tile>
      <square150x150logo src="${basePath}/mstile-150x150.png"/>
      <TileColor>#111111</TileColor>
    </tile>
  </msapplication>
</browserconfig>
`;
}

function postStructuredData(post: PublishedPost, siteUrl: string) {
  const summary = postSummary(post);
  const site = { '@type': 'Organization', name: FEED_TITLE, url: `${siteUrl}/` };
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${publicPostUrl(post, siteUrl)}#post`,
    mainEntityOfPage: { '@type': 'WebPage', '@id': publicPostUrl(post, siteUrl) },
    headline: postTitle(post),
    description: summary,
    datePublished: post.published_at,
    ...(post.updated_at ? { dateModified: post.updated_at } : {}),
    inLanguage: postLanguage(post) ?? 'pl',
    author: site,
    publisher: site,
  };
  const image = postImageUrl(post);
  const data = { ...schema, ...(image ? { image } : { articleBody: summary }) };
  return `<script type="application/ld+json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`;
}

function pageView({
  mode, posts, siteUrl = SITE_URL, title = FEED_TITLE, canonicalUrl = `${siteUrl}/`,
  socialImage = `${siteUrl}/icon-512.png`, structuredData,
  description = FEED_DESCRIPTION, language = 'pl', robots = 'index,follow,max-image-preview:large',
  olderHref = null, newerHref = null,
}: PageInput): ReactorView {
  const locale = PAGE_LOCALES.get(language) ?? 'en_US';
  const basePath = new URL(siteUrl).pathname.replace(/\/$/u, '');
  return {
    basePath, mode, posts: posts.map(post => postView(post, basePath)), title: cleanXml(title), description: cleanXml(description),
    canonicalUrl, socialImage, language, locale, robots,
    olderHref: olderHref && basePath + olderHref, newerHref: newerHref && basePath + newerHref,
    structuredData: structuredData ?? collectionStructuredData(canonicalUrl, title, description, language, siteUrl),
  };
}

async function renderHtml(renderPage: ReactorRenderer['view'], view: ReactorView, options: ResponseOptions = {}) {
  const rendered = await renderPage(view);
  if (!rendered.ok) return response(rendered.body, 'text/html; charset=utf-8', { status: rendered.status, cache: 'no-store' });
  return response(rendered.body, 'text/html; charset=utf-8', options);
}

function response(body: BodyInit | null, contentType: string, { cache = 'public, max-age=300, stale-while-revalidate=600', status = 200, lastModified }: ResponseOptions = {}) {
  const headers = new Headers({
    'content-type': contentType,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  if (lastModified) headers.set('last-modified', new Date(lastModified).toUTCString());
  return new Response(body, { status, headers });
}

function decodeBase64Url(value: string) {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function decodeJwtPart(value: string): unknown {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

function normalizeAudienceOrigin(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function audienceMatches(aud: unknown) {
  const expectedOrigin = normalizeAudienceOrigin(OIDC_AUDIENCE);
  if (!expectedOrigin) return false;
  if (typeof aud === 'string') {
    return normalizeAudienceOrigin(aud) === expectedOrigin;
  }
  return Array.isArray(aud) && aud.some((entry) => normalizeAudienceOrigin(entry) === expectedOrigin);
}

export function validateOidcClaims(claims: unknown, nowSeconds = Math.floor(Date.now() / 1000)): OidcClaims {
  if (!isObject(claims)) throw new Error('oidc_invalid_claims');
  if (claims.iss !== OIDC_ISSUER) throw new Error('oidc_invalid_issuer');
  if (!audienceMatches(claims.aud)) throw new Error('oidc_invalid_audience');
  if (claims.repository !== EXPECTED_REPOSITORY) throw new Error('oidc_invalid_repository');
  if (claims.ref !== EXPECTED_REF) throw new Error('oidc_invalid_ref');
  if (claims.workflow_ref !== EXPECTED_WORKFLOW_REF) throw new Error('oidc_invalid_workflow');
  if (typeof claims.event_name !== 'string' || !ALLOWED_EVENTS.has(claims.event_name)) throw new Error('oidc_invalid_event');
  if (claims.runner_environment !== 'github-hosted') throw new Error('oidc_invalid_runner');
  if (!/^\d+$/u.test(String(claims.run_id || ''))) throw new Error('oidc_invalid_run_id');
  if (!/^\d+$/u.test(String(claims.run_attempt || ''))) throw new Error('oidc_invalid_run_attempt');
  const skew = 60;
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp < nowSeconds - skew) throw new Error('oidc_expired');
  if (typeof claims.nbf === 'number' && Number.isFinite(claims.nbf) && claims.nbf > nowSeconds + skew) throw new Error('oidc_not_yet_valid');
  if (typeof claims.iat === 'number' && Number.isFinite(claims.iat) && claims.iat > nowSeconds + skew) throw new Error('oidc_issued_in_future');
  return claims as OidcClaims;
}

async function verifyGithubOidc(token: string, fetchImpl = fetch) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('oidc_invalid_token');
  const header = decodeJwtPart(parts[0]);
  const claims = decodeJwtPart(parts[1]);
  if (!isObject(header) || header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('oidc_invalid_header');

  const configResponse = await fetchImpl(OIDC_CONFIG_URL, { headers: { accept: 'application/json' } });
  if (!configResponse.ok) throw new Error('oidc_config_unavailable');
  const config = await configResponse.json();
  if (!isObject(config) || config.issuer !== OIDC_ISSUER || typeof config.jwks_uri !== 'string') {
    throw new Error('oidc_invalid_config');
  }
  let jwksUrl = null;
  try {
    jwksUrl = new URL(config.jwks_uri);
  } catch {
    throw new Error('oidc_invalid_config');
  }
  if (jwksUrl.origin !== OIDC_ISSUER || jwksUrl.protocol !== 'https:' || jwksUrl.username || jwksUrl.password) {
    throw new Error('oidc_invalid_config');
  }

  const jwksResponse = await fetchImpl(jwksUrl, { headers: { accept: 'application/json' } });
  if (!jwksResponse.ok) throw new Error('oidc_jwks_unavailable');
  const jwks = await jwksResponse.json();
  const jwk = isObject(jwks) && Array.isArray(jwks.keys) ? jwks.keys.find((key: unknown) => isObject(key) && key.kid === header.kid && key.kty === 'RSA') : null;
  if (!jwk) throw new Error('oidc_key_not_found');

  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    decodeBase64Url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!verified) throw new Error('oidc_invalid_signature');
  return validateOidcClaims(claims);
}

async function publish(request: Request, env: ReactorEnv) {
  const length = Number(request.headers.get('content-length') || '0');
  if (length > MAX_BODY_BYTES) return response('payload too large\n', 'text/plain; charset=utf-8', { status: 413, cache: 'no-store' });

  const authorization = request.headers.get('authorization') || '';
  if (!authorization.startsWith('Bearer ')) return response('unauthorized\n', 'text/plain; charset=utf-8', { status: 401, cache: 'no-store' });

  let claims = null;
  try {
    claims = await verifyGithubOidc(authorization.slice(7).trim());
  } catch {
    return response('unauthorized\n', 'text/plain; charset=utf-8', { status: 401, cache: 'no-store' });
  }

  let source = null;
  let editorial: ReturnType<typeof validateEditorial> = null;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error('payload_too_large');
    const input = JSON.parse(text);
    source = validateRecord(input);
    editorial = validateEditorial(input.editorial, source);
  } catch {
    return response('invalid payload\n', 'text/plain; charset=utf-8', { status: 400, cache: 'no-store' });
  }

  const id = 'gh-' + claims.run_id + '-' + claims.run_attempt;
  const saveEditorial = async () => {
    if (!editorial) return;
    const key = 'editorial/' + id + '.json';
    if (!await env.FEED.head(key)) {
      await env.FEED.put(key, JSON.stringify(editorial) + '\n', {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
    }
  };
  const existing = await readPost(env, id);
  if (existing) {
    await saveEditorial();
    await ensureIndexed(env, existing);
    return response(JSON.stringify({ ok: true, id, url: publicPostUrl(existing), duplicate: true }) + '\n',
      'application/json; charset=utf-8', { cache: 'no-store' });
  }

  // Preserve idempotent retries of archived runs; guard only new publications.
  try {
    validatePublishLanguage(source);
  } catch {
    return response('invalid payload\n', 'text/plain; charset=utf-8', { status: 400, cache: 'no-store' });
  }
  await saveEditorial();
  const publishedAt = new Date().toISOString();
  const post: PublishedPost = { ...source, id, published_at: publishedAt, url: `${env.HUB_RUNTIME ? READER_URL : WORKER_ORIGIN}/posts/${id}` };
  await env.FEED.put(`posts/${id}.json`, `${JSON.stringify(post, null, 2)}\n`, {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { published_at: publishedAt, run_id: String(claims.run_id) },
  });
  await ensureIndexed(env, post);

  return response(`${JSON.stringify({ ok: true, id, url: publicPostUrl(post), duplicate: false })}\n`, 'application/json; charset=utf-8', { status: 201, cache: 'no-store' });
}

// The public submission queue is separate from the OIDC-only publishing path.
// Moderation is exclusively a manual dispatch of the already-pinned workflow.
export async function approveProposal(env: ReactorEnv, proposal: StoredProposal, claims: OidcClaims) {
  const id = proposal.id;
  const key = submissionKey(id);
  if (!key) return publicJson({ error: 'invalid_review_state' }, 409);
  if (proposal.status === 'rejected') return publicJson({ error: 'already_rejected' }, 409);
  let postId = proposal.post_id;
  if (!postId) {
    if (proposal.status !== 'pending_review') return publicJson({ error: 'invalid_review_state' }, 409);
    postId = 'gh-' + claims.run_id + '-' + claims.run_attempt;
    const { _etag, ...pending } = proposal;
    const updated = { ...pending, status: 'approving', post_id: postId };
    // Exclusive R2 ETag transition. Reject cannot race once approval begins.
    const locked = await env.FEED.put(key, JSON.stringify(updated) + '\n', {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      onlyIf: { etagMatches: _etag },
    });
    if (locked === null) return publicJson({ error: 'moderation_conflict' }, 409);
  }
  if (!/^gh-\d+-\d+$/u.test(postId)) return publicJson({ error: 'invalid_review_state' }, 409);

  let post = await readPost(env, postId);
  if (post && post.submission?.id !== id) throw Error('post_id_collision');
  if (!post) {
    const publishedAt = new Date().toISOString();
    post = {
      schema_version: 2, generated_at: proposal.submitted_at,
      published_at: publishedAt, language: proposal.language,
      provider: 'community', model: 'external-agent',
      topic: proposal.title || null,
      content: {
        kind: 'text', ...(proposal.title ? { title: proposal.title } : {}), text: proposal.text,
      },
      submission: { id, agent: proposal.agent || null },
      id: postId, url: (env.HUB_RUNTIME ? READER_URL : WORKER_ORIGIN) + '/posts/' + postId,
    };
    validatePublishLanguage(post);
    const created = await env.FEED.put('posts/' + postId + '.json', JSON.stringify(post, null, 2) + '\n', {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { published_at: publishedAt, run_id: postId.split('-')[1] },
      onlyIf: new Headers({ 'if-none-match': '*' }),
    });
    if (created === null) {
      post = await readPost(env, postId);
      if (!post || post.submission?.id !== id) throw Error('post_id_collision');
    }
  }
  await ensureIndexed(env, post);
  await env.FEED.put('submissions/decisions/' + id + '.json', JSON.stringify({
    id, decision: 'approved', post_id: postId, decided_at: new Date().toISOString(),
    run_id: String(claims.run_id),
  }) + '\n', { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
  await env.FEED.delete(key);
  await releaseSlot(env, id);
  return publicJson({ ok: true, id, status: 'approved', url: publicPostUrl(post) });
}

async function reviewProposals(request: Request, env: ReactorEnv, url: URL) {
  const bearer = request.headers.get('authorization') || '';
  if (!bearer.startsWith('Bearer ')) return publicJson({ error: 'unauthorized' }, 401);
  let claims;
  try {
    claims = await verifyGithubOidc(bearer.slice(7).trim());
    if (claims.event_name !== 'workflow_dispatch' || claims.actor !== 'trvny') {
      throw Error('review_actor_not_authorized');
    }
  } catch {
    return publicJson({ error: 'unauthorized' }, 401);
  }
  if (url.pathname === '/api/submissions' && request.method === 'GET') {
    return publicJson(await listProposals(env));
  }
  const route = /^\/api\/submissions\/(s-\d{8}-[a-f0-9-]{36})(?:\/(approve|reject))?$/u.exec(url.pathname);
  if (!route) return publicJson({ error: 'not_found' }, 404);
  const action = route[2];
  if ((!action && request.method !== 'GET') || (action && request.method !== 'POST')) {
    return publicJson({ error: 'method_not_allowed' }, 405);
  }
  const proposal = await getProposal(env, route[1]);
  if (!proposal) return publicJson({ error: 'not_found' }, 404);
  if (!action) return publicJson({ ok: true, proposal });
  if (action === 'reject') return rejectProposal(env, proposal, claims);
  return approveProposal(env, proposal, claims);
}

async function handleGet(url: URL, env: ReactorEnv, ctx: ExecutionContext, renderPage: ReactorRenderer['view'], siteUrl = SITE_URL) {
  const basePath = new URL(siteUrl).pathname.replace(/\/$/u, '');
  const found = await discoveryResponse(new Request(url.href), env.HUB_RUNTIME ? READER_URL : SITE_URL);
  if (found) return found;
  if (url.pathname === '/healthz') return response('ok\n', 'text/plain; charset=utf-8', { cache: 'no-store' });
  // Wrangler injects this public build SHA during the authenticated deploy.
  if (url.pathname === '/version') {
    const sha = typeof env.DEPLOY_COMMIT === 'string' && /^[a-f0-9]{40}$/u.test(env.DEPLOY_COMMIT)
      ? env.DEPLOY_COMMIT : 'unknown';
    return response(`${sha}\n`, 'text/plain; charset=utf-8', { cache: 'no-store' });
  }

  const icon = iconAsset(url.pathname);
  if (icon) return response(icon.body, icon.contentType, { cache: 'public, max-age=31536000, immutable' });

  if (url.pathname === '/3d7f6f7c227e7f3cd4010a286e1e6065.txt') return response('3d7f6f7c227e7f3cd4010a286e1e6065\n', 'text/plain; charset=utf-8', { cache: 'public, max-age=86400' });
  if (url.pathname === '/webmcp.js') return response(basePath ? (env.HUB_RUNTIME ? HUB_PROPOSAL_WEBMCP_SCRIPT : HUB_WEBMCP_SCRIPT) : WEBMCP_SCRIPT, 'text/javascript; charset=utf-8');
  if (url.pathname === '/robots.txt') return response(renderRobots(), 'text/plain; charset=utf-8', { cache: 'public, max-age=86400' });
  if (url.pathname === '/llms.txt' || url.pathname === '/llms-full.txt') return response(renderLlms(url.pathname === '/llms-full.txt', env.HUB_RUNTIME ? READER_URL : SITE_URL), 'text/plain; charset=utf-8', { cache: 'public, max-age=3600' });
  if (url.pathname === '/site.webmanifest' || url.pathname === '/manifest.json') {
    return response(renderManifest(basePath), 'application/manifest+json; charset=utf-8', { cache: 'public, max-age=86400' });
  }
  if (url.pathname === '/browserconfig.xml') {
    return response(renderBrowserConfig(basePath), 'application/xml; charset=utf-8', { cache: 'public, max-age=86400' });
  }

  if (url.pathname === '/propose') {
    return renderHtml(renderPage, pageView({
      mode: 'propose', posts: [], siteUrl, title: 'Propose a Reactor post',
      description: 'Submit a text-only satire draft for private editorial review.',
      language: 'en', robots: 'noindex,follow', canonicalUrl: siteUrl + '/propose', structuredData: '',
    }));
  }
  if (url.pathname === '/archive') return renderArchive(env, url, renderPage, siteUrl);

  const match = url.pathname.match(POST_PATH);
  if (match) {
    const post = await readPost(env, match[1]);
    if (!post) return response('not found\n', 'text/plain; charset=utf-8', { status: 404, cache: 'public, max-age=60' });
    const summary = postSummary(post);
    return renderHtml(renderPage, pageView({
      mode: 'post', posts: [post], siteUrl, title: postTitle(post), canonicalUrl: publicPostUrl(post, siteUrl),
      socialImage: postImageUrl(post) ?? `${siteUrl}/icon-512.png`, structuredData: postStructuredData(post, siteUrl),
      description: shortTitle(summary), language: postLanguage(post) || 'pl',
    }), { lastModified: post.updated_at || post.published_at });
  }

  const aggregatePaths = new Set(['/', '/rss.xml', '/feed.xml', '/atom.xml', '/feed.json', '/sitemap.xml']);
  if (!aggregatePaths.has(url.pathname)) {
    return response('not found\n', 'text/plain; charset=utf-8', { status: 404, cache: 'public, max-age=60' });
  }

  if (url.pathname === '/sitemap.xml') return sitemapResponse(env, ctx, siteUrl);

  const posts = await readPosts(env);
  const latest = posts.length ? latestChange(posts) : undefined;
  if (url.pathname === '/rss.xml' || url.pathname === '/feed.xml') {
    return response(renderRss(posts, siteUrl), 'application/rss+xml; charset=utf-8', { lastModified: latest });
  }
  if (url.pathname === '/atom.xml') {
    return response(renderAtom(posts, siteUrl), 'application/atom+xml; charset=utf-8', { lastModified: latest });
  }
  if (url.pathname === '/feed.json') {
    return response(renderJsonFeed(posts, siteUrl), 'application/feed+json; charset=utf-8', { lastModified: latest });
  }
  return renderHtml(renderPage, pageView({ mode: 'home', posts: posts.slice(0, 20), siteUrl }), { lastModified: latest });
}

export function createWorker(renderPage: ReactorRenderer['page']) {
  return {
    async fetch(request: Request, env: ReactorEnv, ctx: ExecutionContext) {
      const url = new URL(request.url);
      if (url.origin === HUB_ORIGIN && url.pathname.startsWith(HUB_REACTOR_PATH + '/')) {
        const path = url.pathname.slice(HUB_REACTOR_PATH.length);
        if (env.HUB_RUNTIME) {
          url.pathname = path;
          if (request.method === 'POST' && path === '/api/publish') return publish(request, env);
          if (path === '/api/submissions' && request.method === 'POST') return submitProposal(request, env);
          if ((path === '/api/submissions' && request.method === 'GET') || path.startsWith('/api/submissions/')) return reviewProposals(request, env, url);
          const discovery = await discoveryResponse(new Request(url, { method: request.method }), READER_URL);
          if (discovery) return discovery;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
        }
        if (!READER_PATHS.has(path) && !POST_PATH.test(path) && !isIconPath(path) && !(env.HUB_RUNTIME && ['/propose', '/healthz', '/version'].includes(path))) {
          return new Response('not found\n', { status: 404 });
        }
        url.pathname = path;
        const inner = new Request(url, { method: request.method });
        const result = await handleGet(url, env, ctx, view => renderPage(inner, { ...view, hubRuntime: env.HUB_RUNTIME }, env, ctx), READER_URL);
        const headers = new Headers(result.headers);
        headers.set('x-reactor-reader', '1');
        if (env.HUB_RUNTIME) {
          headers.set('content-security-policy', HUB_CSP);
          if (['/rss.xml', '/feed.xml', '/atom.xml', '/feed.json'].includes(path)) headers.set('access-control-allow-origin', '*');
        }
        return new Response(request.method === 'HEAD' ? null : result.body, { status: result.status, headers });
      }
      if (request.method === 'POST' && url.pathname === '/api/publish') return publish(request, env);
      if (url.pathname === '/api/submissions' && request.method === 'POST') return submitProposal(request, env);
      if ((url.pathname === '/api/submissions' && request.method === 'GET') || url.pathname.startsWith('/api/submissions/')) {
        return reviewProposals(request, env, url);
      }
      const discovery = await discoveryResponse(request);
      if (discovery) return discovery;
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return response('method not allowed\n', 'text/plain; charset=utf-8', { status: 405, cache: 'no-store' });
      }
      if (REACTOR_HOSTS.has(url.hostname) && (RELOCATED_PATHS.has(url.pathname) || POST_PATH.test(url.pathname))) {
        return Response.redirect(READER_URL + url.pathname + url.search, 301);
      }
      const result = await handleGet(url, env, ctx, view => renderPage(request, view, env, ctx));
      if (request.method === 'HEAD') return new Response(null, { status: result.status, headers: result.headers });
      return result;
    },
  };
}
