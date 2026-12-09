import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { GitHubInstallationClient } from '../../core/github-app.ts';
import { CompanionEvidenceIncomplete, CompanionRequestBudget, CompanionRequestLimit } from '../src/companion/companion-budget.ts';
import { checks, files } from '../src/companion/companion-github.ts';
import { refreshCompanion } from '../src/companion/companion.ts';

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
  budget.allowMutations();
  const mutations = await burst();
  assert.equal(mutations.filter(result => result.status === 'fulfilled').length, 14);
  assert.equal(calls, 44);
  assert.deepEqual(budget.snapshot(), {
    fetches: 44, denied: 76, phase: 'mutation', operations: { files: 44 },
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
  const client = new GitHubInstallationClient({ token: 'test', expiresAt: '', permissions: {} }, async () => Response.json({}));
  await assert.rejects(checks(client, 'trvny/test', 'a'.repeat(40)), CompanionEvidenceIncomplete);
});

test('oversized refresh stops before any GitHub mutation or paid quip', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const calls: string[] = [];
  const target = { repository: 'trvny/test', pullRequestNumber: 1, installationId: 1, delivery: 'delivery', sourceEvent: 'check_run' };
  const env = { GITHUB_APP_ID: '1', GITHUB_PRIVATE_KEY: pem, GITHUB_APP_SLUG: 'kanarek-companion' };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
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
});
