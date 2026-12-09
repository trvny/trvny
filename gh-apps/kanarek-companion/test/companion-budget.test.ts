import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { GitHubInstallationClient } from '../../core/github-app.ts';
import { CompanionEvidenceIncomplete, CompanionRequestBudget, CompanionRequestLimit } from '../src/companion/companion-budget.ts';
import { checks, files } from '../src/companion/companion-github.ts';
import { refreshCompanion } from '../src/companion/companion.ts';
import { syncReaction } from '../src/companion/companion-reactions.ts';

test('parallel evidence and mutation calls share one hard external request budget', async () => {
  let calls = 0;
  const budget = new CompanionRequestBudget(async (_input, init) => {
    assert.equal(init?.redirect, 'error');
    calls += 1;
    return Response.json({});
  });
  const burst = async () => Promise.allSettled(Array.from({ length: 60 }, () =>
    budget.fetch('https://api.github.com/repos/trvny/test/pulls/1/files')));
  const evidence = await burst();
  assert.equal(evidence.filter(result => result.status === 'fulfilled').length, 30);
  assert.ok(evidence.every(result => result.status === 'fulfilled' || result.reason instanceof CompanionRequestLimit));
  assert.equal(calls, 30);
  assert.throws(() => budget.allowMutations(), CompanionRequestLimit);
  const fresh = new CompanionRequestBudget(async () => Response.json({}));
  await Promise.all(Array.from({ length: 30 }, () => fresh.fetch('https://api.github.com/repos/trvny/files/pulls/1/reviews')));
  fresh.allowMutations();
  const mutations = await Promise.allSettled(Array.from({ length: 60 }, () => fresh.fetch('https://api.github.com/repos/trvny/files/pulls/1/files')));
  assert.equal(mutations.filter(result => result.status === 'fulfilled').length, 14);
  assert.deepEqual(fresh.snapshot(), {
    fetches: 44, denied: 46, phase: 'mutation', operations: { reviews: 30, files: 14 },
  });
});

test('full final page is incomplete, not evidence that every file was loaded', async () => {
  let calls = 0;
  const client = new GitHubInstallationClient({ token: 'test', expiresAt: '', permissions: {} }, async () => {
    calls += 1;
    return Response.json(Array.from({ length: 100 }, (_, i) => ({ filename: 'file-' + i })));
  });
  await assert.rejects(files(client, 'trvny/test', 1), CompanionEvidenceIncomplete);
  assert.equal(calls, 20);
});

test('malformed check data cannot become a green empty result', async () => {
  for (const body of [null, {}, { check_runs: [{}], statuses: [] }, { check_runs: [], statuses: [{}] }, { check_runs: [], statuses: [{ state: 'unknown' }] }]) {
    const client = new GitHubInstallationClient({ token: 'test', expiresAt: '', permissions: {} }, async () => Response.json(body));
    await assert.rejects(checks(client, 'trvny/test', 'a'.repeat(40)), CompanionEvidenceIncomplete);
  }
});

test('oversized refresh stops before any GitHub mutation or paid quip', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const calls: string[] = [];
  const target = { repository: 'trvny/test', pullRequestNumber: 1, installationId: 1, delivery: 'delivery', sourceEvent: 'check_run' };
  let providerCalls = 0;
  let kvCalls = 0;
  const env = {
    GITHUB_APP_ID: '1', GITHUB_PRIVATE_KEY: pem, GITHUB_APP_SLUG: 'kanarek-companion',
    OPENAI_API_KEY: 'test-only', KANAREK_AI_ENABLED: 'true', KANAREK_AI_PERCENT: '100',
    KANAREK_QUIP_KV: {
      get: async () => { kvCalls += 1; return null; },
      put: async () => { kvCalls += 1; },
      delete: async () => { kvCalls += 1; },
      list: async () => { kvCalls += 1; return { keys: [], list_complete: true }; },
    } as unknown as KVNamespace,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'api.github.com') { providerCalls += 1; throw new Error('unexpected paid call'); }
    const method = init?.method ?? 'GET';
    calls.push(method + ' ' + url.pathname);
    if (url.pathname.endsWith('/access_tokens')) return Response.json({ token: 'fake', expires_at: '2099-01-01T00:00:00Z' });
    assert.equal(method, 'GET');
    if (url.pathname.endsWith('/pulls/1')) return Response.json({
      number: 1, state: 'open', mergeable: true, mergeable_state: 'clean', changed_files: 3000,
      base: { ref: 'main', sha: 'a'.repeat(40) }, head: { sha: 'b'.repeat(40) },
    });
    if (url.pathname.includes('/compare/')) return Response.json({ behind_by: 0 });
    const data = Array.from({ length: 100 }, (_, i) => ({ filename: 'file-' + i, status: 'completed', conclusion: 'success', state: 'success' }));
    if (url.pathname.endsWith('/check-runs')) return Response.json({ check_runs: data });
    if (url.pathname.endsWith('/status')) return Response.json({ statuses: data });
    return Response.json(data);
  };
  const result = await refreshCompanion(target, env, fetcher);
  assert.equal(result.state, 'evidence-incomplete');
  assert.equal(result.changed, false);
  assert.equal(calls.length, 30);
  assert.equal(calls.filter(call => !call.startsWith('GET ')).length, 1);
  assert.equal(providerCalls, 0);
  assert.equal(kvCalls, 0);
});


test('Link header terminates a full final page', async () => {
  let calls = 0;
  const client = new GitHubInstallationClient({ token: 'test', expiresAt: '', permissions: {} }, async () => {
    calls += 1;
    return Response.json(Array.from({ length: 100 }, (_, i) => ({ filename: 'file-' + i })), {
      headers: { link: '<https://api.github.com/repos/trvny/test/pulls/1/files?page=1>; rel="prev"' },
    });
  });
  assert.equal((await files(client, 'trvny/test', 1)).length, 100);
  assert.equal(calls, 1);
});


test('reaction reconciliation propagates budget exhaustion', async () => {
  const budget = new CompanionRequestBudget(async () => Response.json([]));
  budget.allowMutations();
  await Promise.all(Array.from({ length: 44 }, () => budget.fetch('https://api.github.com/repos/trvny/test/pulls/1/files')));
  const client = new GitHubInstallationClient({ token: 'test', expiresAt: '', permissions: {} }, budget.fetch);
  await assert.rejects(syncReaction(client, 'kanarek-companion', 'trvny/test', 1, 'ready'), CompanionRequestLimit);
});
