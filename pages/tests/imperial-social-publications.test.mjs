import test from 'node:test';
import assert from 'node:assert/strict';
import { callPublicationTool } from '../reactor/social/publications.mjs';

const did = 'did:plc:' + 'a'.repeat(24);
const other = 'did:plc:' + 'b'.repeat(24);
const rkey = '3n5buprtblcgy';
const uri = 'at://' + did + '/app.bsky.feed.post/' + rkey;
const posts = [
  { slug: 'old', title: 'Old article', summary: 'Earlier', date: '2026-01' },
  { slug: 'new', title: 'New article', summary: 'Later', date: '2026-12', tags: ['test'], lang: 'en' },
];
const markdown = '# New article\n\n😀 Published text.';
const requests = [];
const env = { IBC_TOKEN: 'e'.repeat(32), FEED: {},
  BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'never-forward-this',
  ASSETS: { fetch: async url => {
    requests.push(url);
    if (url === 'https://bartek.lol/teksty/posts.json') return Response.json(posts);
    if (url === 'https://bartek.lol/teksty/new/index.md') return new Response(markdown);
    return new Response('missing', { status: 404 });
  } } };
const own = { uri, author: { did }, record: { $type: 'app.bsky.feed.post',
  text: 'Public post', createdAt: '2026-12-22T21:00:00Z', langs: ['en'],
  facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://bartek.lol/' }] }] },
  embed: { $type: 'app.bsky.embed.images#view', images: [{ alt: 'Meme', fullsize: 'https://cdn.bsky.app/image.jpg' }] } };
async function rpc(name, args, fetcher = () => assert.fail('Unexpected outbound fetch')) {
  try { return await callPublicationTool(env, name, args, fetcher); }
  catch (error) { return error.message; }
}

test('published article archive and full Markdown paginate only catalogued paths', async () => {
  const first = await rpc('article_list', { limit: 1 });
  assert.equal(first.items[0].slug, 'new');
  assert.equal(first.next_cursor, 'new');
  assert.equal(first.items[0].url, 'https://bartek.lol/teksty/new/');
  const last = await rpc('article_list', { cursor: first.next_cursor });
  assert.equal(last.items[0].slug, 'old');
  assert.equal(last.next_cursor, null);
  const a = await rpc('article_get', { slug: 'new', max_chars: 16 });
  const b = await rpc('article_get', { slug: 'new', offset: a.next_offset });
  assert.equal(a.markdown + b.markdown, markdown);
  assert.equal(b.next_offset, null);
  assert.equal(a.total_chars, Array.from(markdown).length);
  assert.equal(await rpc('article_get', { slug: '../przeglad/inbox' }), 'invalid_arguments');
  assert.equal(await rpc('article_get', { slug: 'draft' }), 'article_not_found');
  assert.equal(await rpc('article_get', { slug: 'old' }), 'article_assets_unavailable');
  assert.equal(await rpc('article_list', { cursor: 'unknown' }), 'invalid_cursor');
  assert.ok(requests.every(url => url.startsWith('https://bartek.lol/teksty/')));
});

test('Bluesky public reads use fixed AppView GETs, no credentials or storage writes', async () => {
  const calls = [];
  const fetcher = async (target, init) => {
    const url = new URL(target);
    calls.push(url);
    assert.equal(url.origin, 'https://public.api.bsky.app');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(init.body, undefined);
    if (url.pathname.endsWith('.getProfile')) {
      assert.equal(url.searchParams.get('actor'), env.BLUESKY_HANDLE);
      return Response.json({ did, handle: env.BLUESKY_HANDLE });
    }
    if (url.pathname.endsWith('.getAuthorFeed')) {
      assert.equal(url.searchParams.get('actor'), did);
      assert.equal(url.searchParams.get('cursor'), 'page/&1');
      assert.equal(url.searchParams.get('includePins'), 'false');
      return Response.json({ cursor: 'next', feed: [
        { post: own }, { post: own, reason: { $type: 'app.bsky.feed.defs#reasonRepost' } },
        { post: { ...own, author: { did: other } } },
        { post: { ...own, record: { ...own.record, reply: {} } } },
      ] });
    }
    assert.ok(url.pathname.endsWith('.getPosts'));
    assert.equal(url.searchParams.get('uris'), uri);
    return Response.json({ posts: [own] });
  };
  const page = await rpc('bluesky_list', { limit: 4, cursor: 'page/&1' }, fetcher);
  assert.equal(page.items.length, 1);
  assert.equal(page.next_cursor, 'next');
  assert.equal(page.items[0].text, own.record.text);
  assert.deepEqual(page.items[0].links, ['https://bartek.lol/']);
  assert.deepEqual(page.items[0].images, [{ alt: 'Meme', url: 'https://cdn.bsky.app/image.jpg' }]);
  assert.deepEqual(await rpc('bluesky_get', { rkey }, fetcher), page.items[0]);
  assert.equal(calls.length, 4);
  assert.equal(await rpc('bluesky_get', { rkey: 'https://evil.test' }), 'invalid_arguments');
  assert.equal(await rpc('bluesky_list', { actor: 'someone.else' }), 'invalid_arguments');
  assert.equal(await rpc('bluesky_get', { rkey }, async target => new URL(target).pathname.endsWith('.getProfile')
    ? Response.json({ did, handle: env.BLUESKY_HANDLE })
    : Response.json({ posts: [{ ...own, author: { did: other } }] })), 'bluesky_post_not_found');
  assert.equal(await rpc('bluesky_list', {}, async () => new Response('rate limited', { status: 429 })), 'bluesky_read_http_429');
});
