// Canonical Reactor storage and validation. Separate authorization from Bluesky.
import { validateRecord, validatePublishLanguage, ensureIndexed, readCompleteIndex, readPost } from '../worker.ts';
import { POST_ID, READER_URL } from '../urls.mjs';
import { AUTHORS } from './policy.mjs';
import { postAuthor } from './authors.mjs';

const allowed = new Set([...AUTHORS, 'owner']);
const encoder = new TextEncoder();
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, permitted) => plain(value) && Object.keys(value).every(key => permitted.includes(key));
const validId = id => typeof id === 'string' && POST_ID.test(id);
const slotId = (author, now) => 'ibc-' + author + '-' + new Date(now).toISOString().slice(0, 10).replaceAll('-', '');
const canEdit = (author, post) => author === 'owner' || post.ibc_author === author;
function authorCheck(author) {
  if (!allowed.has(author)) throw Error('unknown_author');
}
async function current(env, id) {
  if (!validId(id)) throw Error('invalid_reactor_id');
  const obj = await env.FEED.get('posts/' + id + '.json');
  const post = obj && await obj.json();
  if (!post || post.id !== id) throw Error('reactor_not_found');
  return { post, revision: obj.etag, customMetadata: obj.customMetadata };
}
function publicFields(post) {
  return { id: post.id, url: READER_URL + '/posts/' + post.id, language: post.language,
    provider: post.provider, model: post.model, author: postAuthor(post), published_at: post.published_at,
    updated_at: post.updated_at || post.published_at, edited_by: post.edited_by ?? null,
    content: post.schema_version === 2 ? post.content : { kind: 'text', text: post.meme?.caption || '' } };
}
export async function reactorList(env, author, args = {}) {
  authorCheck(author);
  if (!keys(args, ['limit', 'cursor']) || (args.cursor !== undefined && !validId(args.cursor)) ||
      (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 20))) throw Error('invalid_arguments');
  const index = await readCompleteIndex(env);
  const anchor = args.cursor === undefined ? -1 : index.findIndex(item => item.id === args.cursor);
  if (args.cursor !== undefined && anchor < 0) throw Error('invalid_cursor');
  const limit = args.limit ?? 12;
  const page = index.slice(anchor + 1, anchor + 1 + limit);
  const posts = (await Promise.all(page.map(item => readPost(env, item.id)))).filter(Boolean);
  return { items: posts.map(post => {
    const { content, ...meta } = publicFields(post);
    const excerpt = content.kind === 'text' ? content.text : [content.top_text, content.bottom_text].filter(Boolean).join(' / ');
    return { ...meta, title: content.title || null, excerpt: [...excerpt].slice(0, 240).join(''), editable: canEdit(author, post) };
  }), next_cursor: anchor + 1 + page.length < index.length ? page.at(-1)?.id ?? null : null };
}
export async function reactorGet(env, author, args) {
  authorCheck(author);
  if (!keys(args, ['id'])) throw Error('invalid_arguments');
  const { post, revision } = await current(env, args.id);
  return { ...publicFields(post), editable: canEdit(author, post), revision };
}
async function normalizedDraft(author, args, editorial, now) {
  const { content, language } = args;
  const common = ['kind', 'title'];
  const fields = content?.kind === 'text' ? [...common, 'text'] :
    content?.kind === 'meme' ? [...common, 'template', 'top_text', 'bottom_text', 'font', 'color', 'layout'] : [];
  if (!fields.length || !keys(content, fields) || (content.title !== undefined && typeof content.title !== 'string')) throw Error('invalid_content');
  return validatePublishLanguage(validateRecord({ schema_version: 2, generated_at: new Date(now).toISOString(),
    provider: 'ibc', model: author, topic: null, language,
    skill: { source: 'skill://imperial-editorial/SKILL.md', sha256: await digest(editorial) }, content }));
}
async function plan(env, author, args, editorial, now, writing = false) {
  authorCheck(author);
  if (!keys(args, ['content', 'language', 'id', 'revision', ...(writing ? ['preview_digest'] : [])])) throw Error('invalid_arguments');
  const editing = args.id !== undefined;
  if (!editing && args.revision !== undefined) throw Error('invalid_revision');
  const draft = await normalizedDraft(author, args, editorial, now);
  let id, revision = null, existing = null, customMetadata;
  if (editing) {
    ({ post: existing, revision, customMetadata } = await current(env, args.id));
    if (!canEdit(author, existing)) throw Error('reactor_edit_forbidden');
    if (typeof args.revision !== 'string' || args.revision !== revision) throw Error('reactor_revision_conflict');
    id = existing.id;
  } else {
    id = slotId(author, now);
  }
  const enabled = env[editing ? 'IBC_HUB_EDIT_ENABLED' : 'IBC_HUB_PUBLISH_ENABLED'] === 'true';
  const preview_digest = await digest(JSON.stringify({ author, id, revision, content: draft.content, language: draft.language }));
  return { draft, id, revision, existing, customMetadata, preview_digest, enabled };
}
export async function reactorPreview(env, author, args, editorial, now = Date.now()) {
  const p = await plan(env, author, args, editorial, now);
  return { id: p.id, revision: p.revision, content: p.draft.content, language: p.draft.language,
    enabled: p.enabled, preview_digest: p.preview_digest, editing: !!p.existing };
}
export async function reactorWrite(env, author, args, editorial, now = Date.now()) {
  const p = await plan(env, author, args, editorial, now, true);
  if (!p.enabled) throw Error('hub_write_disabled');
  if (args.preview_digest !== p.preview_digest) throw Error('preview_digest_mismatch');
  const key = 'posts/' + p.id + '.json';
  let post;
  if (p.existing) {
    const { meme: _legacy, ...existing } = p.existing;
    post = { ...existing, schema_version: 2, content: p.draft.content, language: p.draft.language,
      updated_at: new Date(now).toISOString(), edited_by: author };
    // Index by stable publication metadata before committing the new revision.
    await ensureIndexed(env, existing);
    const old = JSON.stringify(p.existing);
    await env.FEED.put('social/private/reactor-revisions/' + p.id + '/' + await digest(old) + '.json', old, {
      onlyIf: new Headers({ 'if-none-match': '*' }), httpMetadata: { contentType: 'application/json' },
    });
    const updated = await env.FEED.put(key, JSON.stringify(post) + '\n', {
      onlyIf: { etagMatches: p.revision }, httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { ...p.customMetadata, published_at: post.published_at },
    });
    if (updated === null) throw Error('reactor_revision_conflict');
  } else {
    const createdAt = new Date(now).toISOString();
    post = { ...p.draft, id: p.id, ibc_author: author, published_at: createdAt, url: READER_URL + '/posts/' + p.id };
    const created = await env.FEED.put(key, JSON.stringify(post) + '\n', {
      onlyIf: new Headers({ 'if-none-match': '*' }), httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { published_at: createdAt },
    });
    if (created === null) {
      const saved = await current(env, p.id);
      if (saved.post.ibc_author !== author || saved.post.language !== post.language ||
          JSON.stringify(saved.post.content) !== JSON.stringify(post.content)) throw Error('reactor_author_daily_limit');
      post = saved.post;
    }
    await ensureIndexed(env, post);
  }
  return { ok: true, id: post.id, url: READER_URL + '/posts/' + post.id, edited: !!p.existing };
}
