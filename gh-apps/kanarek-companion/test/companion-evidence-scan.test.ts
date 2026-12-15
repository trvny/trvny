import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import type { EvidenceScanState } from '../src/companion/companion-evidence-scan.ts';
import { MARKER, refreshCompanion } from '../src/companion/companion.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const target = { repository: 'trvny/test', pullRequestNumber: 1, installationId: 1, delivery: 'delivery', sourceEvent: 'check_run' };
const slug = 'kanarek-companion';
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function fixture() {
  const env = {
    GITHUB_APP_ID: '1', GITHUB_PRIVATE_KEY: privateKey, GITHUB_APP_SLUG: slug,
    KANAREK_AI_ENABLED: 'false',
    KANAREK_REVIEW_JOBS: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => Response.json({ outcome: { headSha: head, reviewed: true, findingCount: 1 } }) }),
    } as unknown as DurableObjectNamespace,
  };
  let saved: EvidenceScanState | undefined;
  const replies: string[] = [];
  const mutations: string[] = [];
  const requests: string[][] = [];
  const scenario = {
    fault: '', failing: true, resolved: true, generation: 'first', updatedAt: '2026-12-15T00:00:00Z',
    requests, replies, mutations,
    checkpoint: () => structuredClone(saved),
    async refresh() {
      const calls: string[] = [];
      requests.push(calls);
      return await refreshCompanion(target, env, async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, 'api.github.com');
        const method = init?.method ?? 'GET';
        const page = Number(url.searchParams.get('page') ?? 1);
        const route = url.pathname.split('/').at(-1) ?? '';
        calls.push(`${route}:${page}`);
        if (route === 'access_tokens') return Response.json({
          token: 'fake', expires_at: '2099-01-01T00:00:00Z',
          permissions: { contents: 'write', pull_requests: 'write' },
        });
        if (route === 'graphql') {
          const first = JSON.parse(String(init?.body)).variables.after === null;
          return Response.json({ data: { repository: { pullRequest: {
            headRefOid: head,
            reviewThreads: {
              nodes: first ? [] : [{ isResolved: scenario.resolved, comments: { nodes: [{ pullRequestReview: {
                author: { login: slug, __typename: 'Bot' }, commit: { oid: head },
                body: `<!-- kanarek-review:${head}:${base} -->\nSummary`,
              } }] } }],
              pageInfo: { hasNextPage: first, endCursor: first ? 'next-thread' : null },
            },
          } } } });
        }
        if (method !== 'GET') {
          mutations.push(route);
          if (route === '17') replies.push(JSON.parse(String(init?.body)).body);
          return Response.json({ id: 17 });
        }
        if (route === '1') return Response.json({
          number: 1, state: 'open', mergeable: true, mergeable_state: 'clean', changed_files: 1,
          updated_at: scenario.updatedAt, head: { sha: head, repo: { full_name: target.repository } },
          base: { ref: 'main', sha: base },
        });
        if (url.pathname.includes('/compare/')) return Response.json({ behind_by: 1 });
        if (scenario.fault === `${route}:${page}`) return Response.json({}, { status: 502 });
        const list = (data: unknown, length: number) => Response.json(data, page < length
          ? { headers: { link: '<https://api.github.com/next>; rel="next"' } }
          : undefined);
        switch (route) {
          case 'files': return list([{ filename: 'src/index.ts' }], 1);
          case 'check-runs': return list({ check_runs: [{
            status: 'completed', conclusion: page === 19 && scenario.failing ? 'failure' : 'success',
          }] }, 19);
          case 'status': return list({ statuses: [{ state: 'success' }] }, 2);
          case 'reviews': return list([{ state: 'COMMENTED', user: { login: 'reviewer' } }], 18);
          case 'comments': return list(page === 3 ? [{
            id: 17, user: { login: `${slug}[bot]`, type: 'Bot' }, body: MARKER,
          }] : [{ body: 'Unrelated comment', user: { type: 'User' } }], 3);
          case 'reactions': return Response.json([]);
          default: throw new Error(`Unexpected request: ${url}`);
        }
      }, undefined, {
        generation: scenario.generation,
        load: async () => structuredClone(saved),
        save: async (state) => { saved = structuredClone(state); },
        clear: async () => { saved = undefined; },
      });
    },
  };
  return scenario;
}

async function drain(scenario: ReturnType<typeof fixture>) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const result = await scenario.refresh();
    assert.ok(scenario.requests.at(-1)!.length <= 30 + (result.changed ? 3 : 0));
    if (result.state !== 'evidence-pending') return result;
    assert.deepEqual(scenario.mutations, []);
  }
  assert.fail('Evidence scan exceeded the continuation limit');
}

test('resumes oversized evidence, rechecks every page, and patches the existing status comment', async () => {
  const scenario = fixture();
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  assert.ok(scenario.checkpoint()?.pages);
  assert.ok(!JSON.stringify(scenario.checkpoint()).includes('Unrelated comment'));
  assert.equal((await drain(scenario)).state, 'blocked');
  assert.deepEqual(scenario.mutations, ['17', 'reactions']);
  assert.match(scenario.replies[0], /AI review ✅ resolved/u);
  assert.equal(scenario.requests.flat().filter(key => key === 'check-runs:19').length, 2);
  assert.equal(scenario.requests.flat().filter(key => key === 'graphql:1').length, 4);
  assert.equal(scenario.checkpoint(), undefined);
});

test('a transient page failure saves progress and a changed page invalidates verification', async () => {
  const scenario = fixture();
  scenario.fault = 'reviews:7';
  await assert.rejects(() => scenario.refresh(), /list_pull_request_reviews/u);
  assert.ok(scenario.checkpoint()?.pages);
  assert.deepEqual(scenario.mutations, []);
  scenario.fault = '';
  for (let step = 0; scenario.checkpoint()?.verified === null && step < 6; step += 1) {
    assert.equal((await scenario.refresh()).state, 'evidence-pending');
  }
  assert.deepEqual(scenario.checkpoint()?.verified, []);
  scenario.resolved = false;
  const result = await drain(scenario);
  assert.equal(result.state, 'blocked');
  assert.match(scenario.replies[0], /AI review 🐤 findings/u);
  assert.equal(scenario.requests.flat().filter(key => key === 'check-runs:19').length, 4);
});

test('new webhook deliveries discard cached pages before scanning a new snapshot', async () => {
  const scenario = fixture();
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  const previous = scenario.checkpoint()?.revision;
  scenario.generation = 'next';
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  assert.notEqual(scenario.checkpoint()?.revision, previous);
  assert.ok(scenario.requests.at(-1)?.includes('check-runs:1'));
  assert.deepEqual(scenario.mutations, []);
});

test('a late CI failure with no PR timestamp change prevents a branch update', async () => {
  const scenario = fixture();
  scenario.failing = false;
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  for (let step = 0; scenario.checkpoint()?.verified === null && step < 6; step += 1) {
    assert.equal((await scenario.refresh()).state, 'evidence-pending');
  }
  assert.deepEqual(scenario.checkpoint()?.verified, []);
  scenario.failing = true;
  assert.equal((await drain(scenario)).state, 'blocked');
  assert.deepEqual(scenario.mutations, ['17', 'reactions']);
});
