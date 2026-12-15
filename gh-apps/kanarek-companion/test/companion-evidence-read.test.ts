import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { EVIDENCE_READ_PATH, companionEvidenceReader, readCompanionEvidence } from '../src/companion/companion-evidence-read.ts';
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
  let partitioned = false;
  const readers = new Map<string, string[][]>();
  const replies: string[] = [];
  const mutations: string[] = [];
  const requests: string[][] = [];
  const scenario = {
    fault: '', failing: false, resolved: true, updatedAt: '2026-12-15T00:00:00Z',
    requests, replies, mutations, readers,
    async refresh() {
      const calls: string[] = [];
      requests.push(calls);
      const upstream = (calls: string[]): typeof fetch => async (input, init) => {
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
            status: 'completed', conclusion: page === 1 && scenario.failing ? 'failure' : 'success',
          }] }, 19);
          case 'status': return list({ statuses: [{ state: 'success' }] }, 2);
          case 'reviews': return list([{ state: 'COMMENTED', user: { login: 'reviewer' } }], 18);
          case 'comments': return list(page === 3 ? [{
            id: 17, user: { login: `${slug}[bot]`, type: 'Bot' }, body: MARKER,
          }] : [{ body: 'Unrelated comment', user: { type: 'User' } }], 3);
          case 'reactions': return Response.json([]);
          default: throw new Error(`Unexpected request: ${url}`);
        }
      };
      const lock = {
        idFromName: (name: string) => name,
        get: (name: string) => ({
          fetch: async (url: string, init?: RequestInit) => {
            assert.equal(new URL(url).pathname, EVIDENCE_READ_PATH);
            const body = JSON.parse(String(init?.body));
            assert.ok(name.endsWith(':' + body.kind));
            const group = readers.get(body.kind) ?? [];
            const reads: string[] = [];
            group.push(reads);
            readers.set(body.kind, group);
            try {
              return await readCompanionEvidence(env, body.target, body.head, body.kind, upstream(reads));
            } catch {
              return Response.json({}, { status: 502 });
            }
          },
        }),
      } as unknown as DurableObjectNamespace;
      const result = await refreshCompanion(target, env, upstream(calls), undefined, {
        read: partitioned ? companionEvidenceReader(lock, target) : undefined,
      });
      if (result.state === 'evidence-pending') partitioned = true;
      return result;
    },
  };
  return scenario;
}

test('oversized refresh resumes with complete fresh evidence inside bounded invocations', async () => {
  const scenario = fixture();
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  assert.equal(scenario.requests[0].length, 30);
  assert.deepEqual(scenario.mutations, []);
  assert.equal(scenario.readers.size, 0);
  // The PR timestamp and head are unchanged. Page 1 read before the yield is stale.
  scenario.failing = true;
  const completed = await scenario.refresh();
  assert.equal(completed.state, 'blocked');
  assert.deepEqual(scenario.mutations, ['17', 'reactions']);
  assert.match(scenario.replies[0], /AI review ✅ resolved/u);
  assert.ok(scenario.requests[1].length < 30);
  assert.equal(scenario.requests[1].filter(key => key === 'graphql:1').length, 2);
  assert.deepEqual([...scenario.readers.values()].map(group => group[0].length).sort((a, b) => a - b), [3, 4, 19, 20]);
  assert.ok(scenario.readers.get('checkRuns')?.[0].includes('check-runs:1'));
});

test('transient reader failure defers every write and retries all mutable reads', async () => {
  const scenario = fixture();
  assert.equal((await scenario.refresh()).state, 'evidence-pending');
  scenario.fault = 'reviews:7';
  await assert.rejects(() => scenario.refresh(), /companion_evidence_read_failed:reviews:502/u);
  assert.deepEqual(scenario.mutations, []);
  scenario.fault = '';
  scenario.failing = true;
  scenario.resolved = false;
  assert.equal((await scenario.refresh()).state, 'blocked');
  assert.match(scenario.replies[0], /AI review 🐤 findings/u);
  assert.deepEqual(scenario.mutations, ['17', 'reactions']);
  const checks = scenario.readers.get('checkRuns');
  assert.equal(checks?.length, 2);
  assert.deepEqual(checks?.[0], checks?.[1]);
});
