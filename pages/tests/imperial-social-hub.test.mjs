import test from 'node:test';
import assert from 'node:assert/strict';
import { reactorPreview, reactorWrite, reactorList, reactorGet } from '../reactor/social/reactor-admin.mjs';
import { renderAtom, renderJsonFeed } from '../reactor/worker.ts';
import { getShitposts, renderAuthorBadge } from '../functions/_shared/shitpost.js';
import { AUTHORS, authorBadge } from '../reactor/social/authors.mjs';
import { editorialApi } from '../reactor/social/editorial-api.mjs';

const now = Date.parse('2026-12-13T10:00:00Z');
const skill = 'editorial';
const draft = { language: 'en', content: { kind: 'text', text: 'Dark comedy, no refunds.' } };

function fixture() {
  const map = new Map();
  let rev = 0;
  const env = { IBC_HUB_PUBLISH_ENABLED: 'true', IBC_HUB_EDIT_ENABLED: 'true', FEED: {
    async get(key) {
      const row = map.get(key);
      return row ? { etag: row.etag, customMetadata: row.metadata, json: async () => JSON.parse(row.body) } : null;
    },
    async put(key, body, options = {}) {
      const previous = map.get(key);
      const condition = options.onlyIf;
      if (condition instanceof Headers && condition.get('if-none-match') === '*' && previous) return null;
      if (condition?.etagMatches !== undefined && condition.etagMatches !== previous?.etag) return null;
      map.set(key, { body, etag: String(++rev), metadata: options.customMetadata });
      return {};
    },
    async list({ prefix }) { return { truncated: false, objects: [...map.entries()].filter(([key]) => key.startsWith(prefix))
      .map(([key,row]) => ({ key, customMetadata: row.metadata, uploaded: new Date(now) })) }; },
  } };
  return { env, map };
}
async function create(env, author = 'muse', args = draft) {
  const p = await reactorPreview(env, author, args, skill, now);
  return reactorWrite(env, author, { ...args, preview_digest: p.preview_digest }, skill, now);
}
test('trusted Hub author: stable post per day, exact retry, no second index', async () => {
  const { env, map } = fixture();
  const post = await create(env);
  assert.equal(post.id, 'ibc-muse-20261213');
  assert.deepEqual(await create(env), post);
  await assert.rejects(create(env, 'muse', { ...draft, content: { kind: 'text', text: 'Different' } }), /reactor_author_daily_limit/u);
  assert.equal((await reactorList(env, 'owner')).items[0].id, post.id);
  assert.equal(JSON.parse(map.get('index.json').body)[0].id, post.id);
  const feed = JSON.parse(renderJsonFeed([JSON.parse(map.get('posts/' + post.id + '.json').body)]));
  const hub = await getShitposts(async () => Response.json(feed));
  assert.equal(hub[0].url, post.url);
  assert.equal(hub[0].ibcAuthor, 'muse');
  assert.equal(feed.items[0].authors[0].name, 'Muse');
  assert.match(renderAuthorBadge(hub[0].ibcAuthor), /assets\/badges\/muse\.svg/u);
  assert.match(renderAtom([JSON.parse(map.get('posts/' + post.id + '.json').body)]), /<author><name>Muse<\/name><\/author>/u);
});
test('owner revision preserves identity and prior content; foreign edit denied', async () => {
  const { env, map } = fixture();
  const { id } = await create(env);
  const key = 'posts/' + id + '.json';
  map.get(key).metadata.run_id = '12345';
  const before = await reactorGet(env, 'muse', { id });
  const edit = { id, revision: before.revision, language: 'en', content: { kind: 'meme', template: 'aag', top_text: 'Bug', bottom_text: 'Feature' } };
  await assert.rejects(reactorPreview(env, 'mistral', edit, skill, now), /reactor_edit_forbidden/u);
  const preview = await reactorPreview(env, 'owner', edit, skill, now + 60_000);
  await reactorWrite(env, 'owner', { ...edit, preview_digest: preview.preview_digest }, skill, now + 60_000);
  await assert.rejects(reactorWrite(env, 'owner', { ...edit, preview_digest: preview.preview_digest }, skill, now + 60_000), /reactor_revision_conflict/u);
  const updated = JSON.parse(map.get(key).body);
  assert.equal(updated.published_at, before.published_at);
  assert.equal(map.get(key).metadata.run_id, '12345');
  assert.equal(updated.model, before.model);
  assert.equal(updated.edited_by, 'owner');
  assert.equal(updated.content.kind, 'meme');
  assert.equal([...map.keys()].filter(key => key.startsWith('social/private/reactor-revisions/')).length, 1);
  assert.match(renderAtom([updated]), /<updated>2026-12-13T10:01:00.000Z<\/updated>/u);
  assert.equal(JSON.parse(renderJsonFeed([updated])).items[0].date_modified, updated.updated_at);
});
test('write gates and preview bind exact content', async () => {
  const { env, map } = fixture();
  const p = await reactorPreview(env, 'muse', draft, skill, now);
  await assert.rejects(reactorWrite({ ...env, IBC_HUB_PUBLISH_ENABLED: 'false' }, 'muse', { ...draft, preview_digest: p.preview_digest }, skill, now), /hub_write_disabled/u);
  await assert.rejects(reactorWrite(env, 'muse', { ...draft, content: { kind: 'text', text: 'Changed' }, preview_digest: p.preview_digest }, skill, now), /preview_digest_mismatch/u);
  assert.equal(map.size, 0);
});

test('HTTP Reactor edits share MCP revisions, authorization and preview', async () => {
  const { env, map } = fixture();
  env.IBC_TOKEN = 'editor'.repeat(8);
  env.IBC_OWNER_TOKEN = 'owner'.repeat(8);
  env.IBC_DIGEST_TOKEN = 'relay'.repeat(8);
  const { id, url } = await create(env);
  const endpoint = 'https://bartek.lol/shitpost/api/posts/' + id;
  const call = (path = '', method = 'GET', body, headers = {}) => editorialApi(new Request(endpoint + path, {
    method, headers: { authorization: 'Bearer ' + env.IBC_TOKEN, 'X-IBC-Author': 'muse', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env, skill);
  assert.equal((await call('', 'GET', undefined, { authorization: 'Bearer ' + env.IBC_DIGEST_TOKEN })).status, 401);
  assert.equal((await call('', 'GET', undefined, { origin: 'https://elsewhere.example' })).status, 403);
  const read = await call();
  assert.equal(read.headers.get('cache-control'), 'no-store');
  const before = await read.json();
  assert.equal(before.editable, true);
  const edit = { ...draft, revision: before.revision, content: { kind: 'text', text: 'Corrected.' } };
  assert.equal((await call('/preview', 'POST', edit, { 'X-IBC-Author': 'grok' })).status, 403);
  assert.equal((await call('/preview', 'POST', { ...edit, id })).status, 400);
  assert.equal((await call('', 'PATCH', edit)).status, 400);
  assert.equal((await call('', 'POST', edit)).status, 405);
  const preview = await call('/preview', 'POST', edit);
  assert.equal(preview.status, 200);
  const { preview_digest } = await preview.json();
  assert.equal(preview_digest, (await reactorPreview(env, 'muse', { ...edit, id }, skill)).preview_digest);
  const save = { ...edit, preview_digest };
  env.IBC_HUB_EDIT_ENABLED = 'false';
  assert.equal((await call('', 'PATCH', save)).status, 403);
  env.IBC_HUB_EDIT_ENABLED = 'true';
  const saves = await Promise.all([call('', 'PATCH', save), call('', 'PATCH', save)]);
  assert.deepEqual(saves.map(result => result.status).sort(), [200, 409]);
  assert.equal((await saves.find(result => result.ok).json()).url, url);
  const updated = await (await call()).json();
  assert.equal(updated.published_at, before.published_at);
  assert.equal(updated.content.text, 'Corrected.');
  assert.notEqual(updated.revision, before.revision);
  assert.equal([...map.keys()].filter(key => key.startsWith('social/private/reactor-revisions/')).length, 1);
});

test('Grok posts use the same canonical archive and edit permissions', async () => {
  const { env } = fixture();
  const post = await create(env, 'grok');
  assert.equal(post.id, 'ibc-grok-20261213');
  assert.equal((await reactorGet(env, 'grok', { id: post.id })).editable, true);
  assert.equal((await reactorGet(env, 'muse', { id: post.id })).editable, false);
  assert.equal((await reactorList(env, 'owner')).items[0].id, post.id);
});

test('all IBC badges reference the canonical repository; unknown authors get none', async () => {
  for (const author of AUTHORS) assert.equal(authorBadge(author).url, 'https://cdn.jsdelivr.net/gh/travnie/.github@main/assets/badges/' + author + '.svg');
  for (const unknown of ['owner', 'constructor', '../muse', 'https://evil.example']) {
    assert.equal(authorBadge(unknown), null);
    assert.equal(renderAuthorBadge(unknown), '');
  }
  const { env, map } = fixture();
  const post = await create(env, 'grok');
  const feed = JSON.parse(renderJsonFeed([JSON.parse(map.get('posts/' + post.id + '.json').body)]));
  feed.items[0]._ibc_author = 'muse';
  assert.equal((await getShitposts(async () => Response.json(feed)))[0].ibcAuthor, undefined);
});
