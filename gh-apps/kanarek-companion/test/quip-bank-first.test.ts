import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { BANK_KEY, bankContext, loadSiblingBank, scopedBankKey, siblingBankKeys } from '../src/companion/companion-bank.ts';
import { refreshCompanion } from '../src/companion/companion.ts';
import type { CompanionEnv } from '../src/companion/companion-types.ts';
import { hash, mentionsSize } from '../src/companion/quip.ts';

const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const repository = 'trvny/trvny';
// PR number whose language roll stays English.
const number = 13;
const facts = { status: 'ready', blockers: [], area: 'Source', size: 'tiny', language: 'en' };
const OWN = 'Every check is green and the bird has nothing left to complain about.';
const BORROWED = 'The path is clear, the wire is quiet, and Kanarek nods in approval.';
const SIZED = 'This enormous and large branch is ready, somewhat to the surprise of the bird.';
const GENERATED = 'Kanarek inspected the quiet wire and found no reason to delay the landing.';

async function keyFor(size: string): Promise<string> {
  return scopedBankKey(repository, await hash({ ...facts, size }));
}

function memoryKv(values: Map<string, string>): KVNamespace {
  return {
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
    list: async ({ prefix = '' }: { prefix?: string }) => ({
      keys: [...values.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  } as unknown as KVNamespace;
}

async function store(values: Map<string, string>, size: string, quip: string): Promise<void> {
  const k = await keyFor(size);
  values.set(`${BANK_KEY}:entry:${k}:${await hash(quip)}`, JSON.stringify([{ k, l: 'en', q: quip }]));
}

async function refresh(values: Map<string, string>, oldBody = '', head = 'b'.repeat(40)) {
  let body = '';
  let aiCalls = 0;
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init.method ?? 'GET';
    if (url.hostname === 'api.openai.com') {
      aiCalls += 1;
      return Response.json({ status: 'completed', output_text: GENERATED });
    }
    const path = url.pathname;
    if (path.endsWith('/access_tokens')) return Response.json({
      token: 'fake', expires_at: '2099-01-01T00:00:00Z',
      permissions: { contents: 'write', issues: 'write', pull_requests: 'write' },
    });
    if (path.endsWith(`/pulls/${number}`)) return Response.json({
      number, state: 'open', title: 'Calm branch state', draft: false, merged: false,
      mergeable: true, mergeable_state: 'clean', additions: 1, deletions: 0, changed_files: 1,
      labels: [], auto_merge: null, base: { ref: 'main', sha: 'a'.repeat(40) },
      head: { ref: 'feature', sha: head, repo: { full_name: repository } },
    });
    if (path.endsWith('/files')) return Response.json([{ filename: 'src/example.ts' }]);
    if (path.includes('/compare/')) return Response.json({ behind_by: 0 });
    if (path.endsWith('/check-runs')) return Response.json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
    if (path.endsWith('/status')) return Response.json({ statuses: [] });
    if (path.endsWith('/comments') && method === 'GET' && oldBody) {
      return Response.json([{ id: 1, body: oldBody, user: { login: 'kanarek-companion[bot]', type: 'Bot' } }]);
    }
    if (path.includes('/comments') && method !== 'GET') {
      body = String(JSON.parse(String(init.body)).body);
      return Response.json({ id: 1 });
    }
    if (path.endsWith('/reactions') && method === 'POST') return Response.json({ id: 2 });
    return Response.json([]);
  };
  const result = await refreshCompanion(
    { delivery: 'd', installationId: 1, pullRequestNumber: number, repository, sourceEvent: 'pull_request' },
    {
      GITHUB_APP_ID: '1', GITHUB_APP_SLUG: 'kanarek-companion', GITHUB_PRIVATE_KEY: privateKey,
      KANAREK_AI_ENABLED: 'true', KANAREK_AI_PERCENT: '100', KANAREK_PROVIDER_ORDER: 'openai',
      OPENAI_API_KEY: 'test-only', KANAREK_OPENAI_MODEL: 'test-model', KANAREK_QUIP_KV: memoryKv(values),
    } as CompanionEnv,
    fetcher,
  );
  return { aiCalls, body, source: result.quipSource };
}

const entries = (values: Map<string, string>) =>
  [...values.keys()].filter((key) => key.startsWith(`${BANK_KEY}:entry:`)).length;

test('a fitting bank quip wins even at a 100 percent AI ceiling', async () => {
  const values = new Map<string, string>();
  await store(values, 'tiny', OWN);
  const result = await refresh(values);
  assert.equal(result.source, 'pool');
  assert.equal(result.aiCalls, 0);
  assert.ok(result.body.includes(OWN));
});

test('borrows from another PR size without copying the quip', async () => {
  const values = new Map<string, string>();
  await store(values, 'large', BORROWED);
  const result = await refresh(values);
  assert.equal(result.source, 'borrowed');
  assert.equal(result.aiCalls, 0);
  assert.ok(result.body.includes(BORROWED));
  assert.equal(entries(values), 1);

  // Same head keeps it; a new head must not adopt it as this context's own quip.
  assert.equal((await refresh(values, result.body)).source, 'borrowed');
  const next = await refresh(values, result.body, 'c'.repeat(40));
  assert.equal(next.source, 'ai');
  assert.equal(entries(values), 2);
  const later = await refresh(values, next.body, 'd'.repeat(40));
  assert.equal(later.source, 'borrowed');
  assert.equal(entries(values), 2);
});

test('generates and banks a quip only when nothing stored fits', async () => {
  const values = new Map<string, string>();
  await store(values, 'large', SIZED);
  const result = await refresh(values);
  assert.equal(result.source, 'ai');
  assert.equal(result.aiCalls, 1);
  assert.ok(result.body.includes(GENERATED));
  assert.equal(entries(values), 2);
});

test('siblings are the other sizes and are skipped once the context has enough quips', async () => {
  const siblings = await siblingBankKeys(repository, facts);
  assert.deepEqual(siblings, await Promise.all(['small', 'medium', 'large'].map(keyFor)));
  const values = new Map<string, string>();
  await store(values, 'small', BORROWED);
  const env = { KANAREK_QUIP_KV: memoryKv(values) } as CompanionEnv;
  const k = await keyFor('tiny');
  const context = await bankContext(env, k, siblings);
  const load = (count: number, excluded = '') => loadSiblingBank(
    env, k, '0'.repeat(16), context,
    Array.from({ length: count }, (_, index) => ({ k, q: `quip ${index}` })), excluded, 'en', 'Source',
  );
  assert.deepEqual((await load(2)).map((entry) => entry.q), [BORROWED]);
  assert.deepEqual((await load(3, 'quip 0')).length, 1);
  assert.deepEqual(await load(3), []);
});

test('size-specific siblings do not use up the sample', async () => {
  const values = new Map<string, string>();
  const k = await keyFor('large');
  const put = (index: number, quip: string) => values.set(
    `${BANK_KEY}:entry:${k}:${index.toString(16).padStart(16, '0')}`, JSON.stringify([{ k, l: 'en', q: quip }]));
  for (let index = 0; index < 30; index += 1) {
    put(index, `This huge branch is ready and the bird sounds oddly ${'very '.repeat(index % 5)}calm ${String.fromCharCode(97 + index % 26)}.`);
  }
  put(30, BORROWED);
  const env = { KANAREK_QUIP_KV: memoryKv(values) } as CompanionEnv;
  const own = await keyFor('tiny');
  const context = await bankContext(env, own, [k]);
  const borrowed = await loadSiblingBank(env, own, '0'.repeat(16), context, [], '', 'en', 'Source');
  assert.deepEqual(borrowed.map((entry) => entry.q), [BORROWED]);
});

test('recognises size words in every quip language', () => {
  for (const quip of ['A tiny branch.', 'An enormous branch.', 'A gigantic diff.', 'Grandis mutatio.', 'Mała zmiana.', 'Ogromny PR.', 'Небольшая ветка.', 'Duże zmiany.', 'Большая ветка.', '小分支。', 'Parva mutatio.']) {
    assert.equal(mentionsSize(quip), true, quip);
  }
  for (const quip of ['The wire is quiet.', 'The minority report is green.', 'Małpa siedzi na kablu.', 'Dużo spokoju na kablu.', 'Больше никаких сюрпризов.', '大家小心。', 'An ingenious bird.', 'Kanarek czeka.', 'Канарейка ждёт.', '金丝雀在等。', 'Canaria silet.']) {
    assert.equal(mentionsSize(quip), false, quip);
  }
});
