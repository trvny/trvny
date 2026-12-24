import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitHubInstallationClient } from '../../core/github-app.ts';
import { parseReviewJson } from '../src/companion/webhook-review.ts';
import {
  fetchResolutionCandidates, resolutionCandidatesForPrompt, verifiedResolutionEvidence,
  evidenceChangedSinceReview, resolveVerifiedThreads, type ResolutionCandidate,
} from '../src/companion/webhook-review-resolution.ts';

const slug = 'kanarek-companion';
const target = { repository: 'trvny/example', number: 7, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40) };
const oldSha = 'c'.repeat(40);
const path = 'lib.ts';
const code = '  return safeResult(value);';
const files = [{ path, patch: '@@ -1,2 +1,2 @@\n export function run(value) {\n-  return rawResult(value);\n+' + code,
  rightLines: new Set([2]), sha: 'd'.repeat(40) }];
const sourceFile = { path, content: 'export function run(value) {\n' + code + '\n}\n', truncated: false };
const context = { files: [sourceFile],
  tree: [path], treeTruncated: false };
const author = { login: slug + '[bot]', __typename: 'Bot' };
const pr = { number: target.number, headRefOid: target.headSha, baseRefOid: target.baseSha, state: 'OPEN',
  isDraft: false, repository: { nameWithOwner: target.repository } };
const root = { id: 'comment1', body: 'Use safeResult to validate the input.', diffHunk: '@@ -1 +1 @@\n+  return rawResult(value);',
  author, pullRequestReview: { body: `<!-- kanarek-review:${oldSha}:${target.baseSha} -->\nReview`, author, commit: { oid: oldSha } } };
const thread = { id: 'thread1', path, isResolved: false, viewerCanResolve: true, comments: { totalCount: 1, nodes: [root] } };
const candidate: ResolutionCandidate = { token: 'opaque-token', threadId: 'thread1', commentId: root.id, commentCount: 1,
  path, reviewSha: oldSha, body: root.body, diffHunk: root.diffHunk };
const verdict = { id: candidate.token, status: 'fixed', line: 2, code, reason: 'Validated return path.' };
type Client = Pick<GitHubInstallationClient, 'json'>;
function client(handler: (path: string, operation: string, init?: RequestInit) => unknown | Promise<unknown>): Client {
  return { json: async <T>(path: string, operation: string, init?: RequestInit) => await handler(path, operation, init) as T };
}
function page(nodes: unknown[], next: string | null = null) {
  return { data: { repository: { pullRequest: { ...pr, reviewThreads: { nodes,
    pageInfo: { hasNextPage: next !== null, endCursor: next } } } } } };
}

test('discovery paginates and only offers older, unresolved, permitted own native threads', async () => {
  const calls: unknown[] = [];
  const found = await fetchResolutionCandidates(client((_, op, init) => {
    assert.equal(op, 'webhook_review_resolution_candidates');
    const { variables } = JSON.parse(String(init?.body));
    calls.push(variables.after);
    return variables.after === null ? page([
      { ...thread, id: 'resolved', isResolved: true },
      { ...thread, id: 'denied', viewerCanResolve: false },
      { ...thread, id: 'other', comments: { totalCount: 1, nodes: [{ ...root, author: { login: 'other[bot]', __typename: 'Bot' } }] } },
      { ...thread, id: 'unmarked', comments: { totalCount: 1, nodes: [{ ...root, pullRequestReview: { ...root.pullRequestReview, body: 'Manual review' } }] } },
      { ...thread, id: 'same-head', comments: { totalCount: 1, nodes: [{ ...root, pullRequestReview: { ...root.pullRequestReview,
        body: `<!-- kanarek-review:${target.headSha}:${target.baseSha} -->\nReview`, commit: { oid: target.headSha } } }] } },
    ], 'next') : page([thread]);
  }), target, slug, files, context);
  assert.deepEqual(calls, [null, 'next']);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.threadId, thread.id);
  const prompt = resolutionCandidatesForPrompt(found);
  assert.equal(prompt[0]?.id, found[0]?.token);
  assert.equal(prompt[0]?.original_finding, root.body);
  assert.ok(!JSON.stringify(prompt).includes(thread.id));
});

test('missing context and API failure never produce candidates', async () => {
  assert.deepEqual(await fetchResolutionCandidates(client(() => { throw new Error('unavailable'); }), target, slug, files, context), []);
  assert.deepEqual(await fetchResolutionCandidates(client(() => page([thread])), target, slug, files,
    { ...context, files: [{ ...sourceFile, truncated: true }] }), []);
});

test('only explicit fixed with unique current added code can become evidence', () => {
  function verify(raw: unknown) { return verifiedResolutionEvidence(raw, [candidate], files, context, []); }
  assert.deepEqual(verify([verdict]), [{ candidate, line: 2, code }]);
  for (const raw of [undefined, [], [verdict, verdict], [{ ...verdict, status: 'uncertain' }],
    [{ ...verdict, status: 'still_present' }], [{ ...verdict, id: 'unknown' }], [{ ...verdict, line: 1 }],
    [{ ...verdict, code: 'return unsafeResult(value);' }], [{ ...verdict, reason: '' }]]) {
    assert.deepEqual(verify(raw), []);
  }
  assert.deepEqual(verifiedResolutionEvidence([verdict], [candidate], files,
    { ...context, files: [{ ...sourceFile, content: sourceFile.content + code }] }, []), []);
  assert.deepEqual(verifiedResolutionEvidence([verdict], [candidate], files, context,
    [{ path, line: 2, severity: 'high', title: 'Bug', body: 'Still broken', existingCode: code }]), []);
});

test('legacy empty review never claims a fix; parser preserves explicit verdicts', () => {
  assert.deepEqual(parseReviewJson('{"summary":"","findings":[]}'), { summary: '', findings: [] });
  assert.deepEqual(parseReviewJson(JSON.stringify({ summary: '', findings: [], resolutions: [verdict] }))?.resolutions, [verdict]);
});

test('new evidence has to postdate original review', async () => {
  const evidence = [{ candidate, line: 2, code }];
  function old(value: string) {
    return client((url) => {
      assert.ok(url.endsWith('ref=' + oldSha));
      return { encoding: 'base64', content: Buffer.from(value).toString('base64') };
    });
  }
  assert.deepEqual(await evidenceChangedSinceReview(old('  return rawResult(value);'), target, evidence), evidence);
  assert.deepEqual(await evidenceChangedSinceReview(old(code.trim()), target, evidence), []);
  assert.deepEqual(await evidenceChangedSinceReview(client(() => { throw new Error('gone'); }), target, evidence), []);
});

test('rechecks head, thread ownership, permissions and replies directly before mutation', async () => {
  const evidence = [{ candidate, line: 2, code }];
  let mutations = 0;
  async function resolve(node: unknown) {
    return await resolveVerifiedThreads(client((_, op, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).variables, { id: thread.id });
      if (op === 'webhook_review_resolution_recheck') return { data: { node } };
      assert.equal(op, 'webhook_review_resolve_thread');
      mutations += 1;
      return { data: { resolveReviewThread: { thread: { id: thread.id, isResolved: true } } } };
    }), target, slug, evidence);
  }
  assert.equal(await resolve({ ...thread, pullRequest: { ...pr, headRefOid: oldSha } }), 0);
  assert.equal(await resolve({ ...thread, pullRequest: { ...pr, baseRefOid: oldSha } }), 0);
  assert.equal(await resolve({ ...thread, pullRequest: pr, isResolved: true }), 0);
  assert.equal(await resolve({ ...thread, pullRequest: pr, viewerCanResolve: false }), 0);
  assert.equal(await resolve({ ...thread, pullRequest: pr, comments: { ...thread.comments, totalCount: 2 } }), 0);
  assert.equal(await resolve({ ...thread, pullRequest: pr, comments: { ...thread.comments, nodes: [{ ...root, body: 'changed' }] } }), 0);
  assert.equal(mutations, 0);
  assert.equal(await resolve({ ...thread, pullRequest: pr }), 1);
  assert.equal(mutations, 1);
});

test('GraphQL errors or missing mutation acknowledgement fail closed', async () => {
  assert.equal(await resolveVerifiedThreads(client((_, op) =>
    op === 'webhook_review_resolution_recheck' ? { data: { node: { ...thread, pullRequest: pr } } } :
      { errors: [{ message: 'denied' }] }), target, slug, [{ candidate, line: 2, code }]), 0);
});
