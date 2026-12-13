import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { afterEach, test, vi } from 'vitest';
afterEach(() => vi.restoreAllMocks());
import worker from './worker-fixture.mjs';
import { renderAtom, renderJsonFeed, renderRss } from '../worker.ts';

const stable = 'https://shitpost.bartek.lol';
const reader = 'https://bartek.lol/shitpost';
const workerOrigin = 'https://shitpost-reactor.travny.workers.dev';
const legacy = 'https://shitpost.trfny.com';
const post = {
  id: 'gh-123-1',
  generated_at: '2026-10-01T18:00:00.000Z',
  published_at: '2026-10-01T18:01:00.000Z',
  url: `${legacy}/posts/gh-123-1`,
  provider: 'openrouter', model: 'free-model',
  skill: { source: 'https://example.test/skill.zip', sha256: 'abc' },
  topic: null, schema_version: 2,
  content: { kind: 'text', text: 'A successful deployment. An unsuccessful application.' },
};

test('legacy feed identities survive while navigable URLs use the durable origin', () => {
  const rss = renderRss([post]);
  const atom = renderAtom([post]);
  const json = JSON.parse(renderJsonFeed([post]));
  assert.ok(rss.includes(`<guid isPermaLink="false">${post.url}</guid>`));
  assert.ok(rss.includes(`<link>${reader}/posts/${post.id}</link>`));
  assert.ok(atom.includes(`<id>${legacy}/</id>`));
  assert.ok(atom.includes(`<id>${post.url}</id>`));
  assert.ok(atom.includes(`<link href="${reader}/posts/${post.id}" rel="alternate"`));
  assert.ok(atom.includes(`<link href="${stable}/atom.xml" rel="self"`));
  assert.equal(json.items[0].id, post.url);
  assert.equal(json.items[0].url, `${reader}/posts/${post.id}`);
  assert.equal(json.home_page_url, `${reader}/`);
  assert.equal(json.feed_url, `${stable}/feed.json`);
  assert.equal(post.url, `${legacy}/posts/gh-123-1`);
});

test('old public URLs redirect in one hop without reading or rewriting R2', async () => {
  const env = { FEED: { get: () => { throw new Error('redirect must not touch R2'); } } };
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['/', '/archive?cursor=gh-123-1', '/posts/gh-123-1', '/sitemap.xml', '/llms.txt', '/llms-full.txt']) {
      for (const origin of [legacy, 'http://shitpost.trfny.com', stable, workerOrigin]) {
        const result = await worker.fetch(new Request(origin + path, { method }), env);
        assert.equal(result.status, 301);
        assert.equal(result.headers.get('location'), reader + path);
      }
    }
    for (const path of ['/rss.xml', '/atom.xml', '/feed.json', '/robots.txt', '//example.com/path']) {
      const result = await worker.fetch(new Request(legacy + path, { method }), env);
      assert.equal(result.headers.get('location'), stable + path);
    }
  }
});

test('reading a stored legacy post emits durable metadata without rewriting it', async () => {
  const result = await worker.fetch(new Request(`${reader}/posts/${post.id}`), {
    FEED: {
      get: async () => ({ json: async () => structuredClone(post) }),
      put: () => { throw new Error('public reads must not rewrite stored posts'); },
    },
  });
  const html = await result.text();
  assert.equal(result.status, 200);
  assert.ok(html.includes(`<link rel="canonical" href="${reader}/posts/${post.id}">`));
  assert.ok(html.includes(`"@id":"${reader}/posts/${post.id}#post"`));
  const legacyHost = new URL(legacy).host;
  const referencedUrls = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)]
    .map(([, value]) => {
      try {
        return new URL(value);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  assert.ok(referencedUrls.every((url) => url.host !== legacyHost));
  assert.equal(post.url, `${legacy}/posts/gh-123-1`);
});

function bucket(records = []) {
  const objects = new Map(records.map((record) => [`posts/${record.id}.json`, structuredClone(record)]));
  let postWrites = 0;
  return {
    objects,
    get postWrites() { return postWrites; },
    env: { FEED: {
      get: async (key) => key === 'index.json'
        ? { json: async () => [], etag: 'fixture-index', customMetadata: { archive_index_version: '2' } }
        : objects.has(key) ? { json: async () => structuredClone(objects.get(key)) } : null,
      head: async (key) => objects.has(key) ? { key } : null,
      put: async (key, body) => {
        if (key.startsWith('posts/')) { postWrites++; objects.set(key, JSON.parse(body)); }
        if (key.startsWith('editorial/')) objects.set(key, JSON.parse(body));
      },
      list: async () => ({
        objects: [...objects].map(([key, record]) => ({ key, uploaded: new Date(record.published_at), customMetadata: { published_at: record.published_at } })),
        truncated: false,
      }),
    } },
  };
}

test('signed legacy-audience publishing works on both hosts; retries preserve old IDs', async () => {
  const issuer = 'https://token.actions.githubusercontent.com';
  const keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const publicKey = { ...await crypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'migration-test' };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url) === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, jwks_uri: `${issuer}/.well-known/jwks` });
    }
    assert.equal(String(url), `${issuer}/.well-known/jwks`);
    return Response.json({ keys: [publicKey] });
  });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  async function token(runId, aud = legacy) {
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: 'RS256', kid: 'migration-test' })}.${encode({
      iss: issuer, aud, repository: 'trvny/trvny', ref: 'refs/heads/main',
      workflow_ref: 'trvny/trvny/.github/workflows/shitpost-reactor.yml@refs/heads/main',
      event_name: 'workflow_dispatch', runner_environment: 'github-hosted',
      run_id: String(runId), run_attempt: '1', exp: now + 300, iat: now, nbf: now,
    })}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(signature).toString('base64url')}`;
  }
  const publish = async (origin, jwt, store, payload = post, language = 'en') => worker.fetch(new Request(`${origin}/api/publish`, {
    method: 'POST', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(language ? { ...payload, language } : payload),
  }), store.env);
  for (const origin of [legacy, stable]) {
    const store = bucket([post]);
    const result = await publish(origin, await token(123), store);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, id: post.id, url: `${reader}/posts/${post.id}`, duplicate: true });
    assert.equal(store.postWrites, 0);
    assert.equal(store.objects.get(`posts/${post.id}.json`).url, post.url);
    assert.equal((await publish(origin, await token(123), store, post, null)).status, 200,
      'legacy run retries without language remain idempotent');
  }
  assert.equal((await publish(stable, await token(998), bucket(), post, null)).status, 400,
    'new posts must specify one allowed language');
  assert.equal((await publish(stable, await token(997), bucket(), post, 'ja')).status, 400,
    'retired languages must not be published');
  const fresh = bucket();
  const result = await publish(stable, await token(999), fresh);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).url, `${reader}/posts/gh-999-1`);
  assert.equal(fresh.objects.get('posts/gh-999-1.json').url, 'https://shitpost-reactor.travny.workers.dev/posts/gh-999-1');
  const mounted = bucket();
  mounted.env.HUB_RUNTIME = true;
  const mountedResponse = await publish(reader, await token(1003), mounted);
  assert.equal(mountedResponse.status, 201);
  assert.equal(mounted.objects.get('posts/gh-1003-1.json').url, `${reader}/posts/gh-1003-1`);
  const mountedRetry = await publish(reader, await token(1003), mounted);
  assert.equal(mountedRetry.status, 200);
  assert.equal(mounted.postWrites, 1);
  const rejected = await publish(stable, await token(1000, stable), fresh);
  assert.equal(rejected.status, 401);
  assert.equal(fresh.postWrites, 1);
  const candidatePost = {
    ...post,
    editorial: {
      candidates: [
        { provider: 'groq', model: 'first-model', content: { kind: 'text', text: 'first draft' } },
        { provider: 'aihubmix', model: 'second-model', content: { kind: 'text', text: 'second draft' } },
      ],
      pick: 0, judge: { provider: 'orcarouter', model: 'judge-model' }, why: 'specific', revised: true,
    },
  };
  const withVault = bucket();
  const response = await publish(stable, await token(1001), withVault, candidatePost);
  assert.equal(response.status, 201);
  const publicPost = withVault.objects.get('posts/gh-1001-1.json');
  const privateDrafts = withVault.objects.get('editorial/gh-1001-1.json');
  assert.equal(publicPost.content.text, post.content.text);
  assert.equal('editorial' in publicPost, false);
  assert.equal(privateDrafts.runner_up.content.text, 'second draft');
  assert.equal(privateDrafts.runner_up.provider, 'aihubmix');
  assert.equal(privateDrafts.winner.provider, 'groq');
  assert.equal('candidates' in privateDrafts, false);
  assert.equal(JSON.stringify(privateDrafts).includes('first draft'), false);
  assert.equal(privateDrafts.pick, 0);
  assert.equal((await publish(stable, await token(1001), withVault, candidatePost)).status, 200);
  assert.equal(withVault.postWrites, 1);
  const withSingle = bucket();
  const single = {
    ...post,
    editorial: { candidates: [candidatePost.editorial.candidates[0]], pick: 0, judge: null },
  };
  assert.equal((await publish(stable, await token(1002), withSingle, single)).status, 201);
  assert.equal(withSingle.objects.has('editorial/gh-1002-1.json'), false);
  assert.equal(withSingle.objects.get('posts/gh-1002-1.json').content.text, post.content.text);
});
