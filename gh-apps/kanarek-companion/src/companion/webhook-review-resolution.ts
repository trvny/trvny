import type { GitHubInstallationClient } from '../../../core/github-app.ts';
import { fetchFileContent, objectValue, SHA_RE, type ReviewContext, type ReviewFile } from './webhook-review-context.ts';
import { patchRightSideSource, type ReviewFinding } from './webhook-review-judge.ts';

const MAX_CANDIDATES = 6;
const MAX_PAGES = 5;
const THREAD_FIELDS = `id path isResolved viewerCanResolve
  comments(first: 1) {
    totalCount
    nodes {
      id body diffHunk author { login __typename }
      pullRequestReview { author { login __typename } body commit { oid } }
    }
  }`;
const PR_FIELDS = 'number headRefOid baseRefOid state isDraft repository { nameWithOwner }';

type Client = Pick<GitHubInstallationClient, 'json'>;
type Target = { repository: string; number: number; headSha: string; baseSha: string };
type Candidate = {
  token: string;
  threadId: string;
  commentId: string;
  commentCount: number;
  path: string;
  reviewSha: string;
  body: string;
  diffHunk: string;
};

function ownBot(author: unknown, slug: string): boolean {
  const value = objectValue(author);
  return value.__typename === 'Bot' && (value.login === slug || value.login === `${slug}[bot]`);
}

function candidateFromThread(raw: unknown, headSha: string, slug: string): Omit<Candidate, 'token'> | null {
  const thread = objectValue(raw);
  if (thread.isResolved !== false || thread.viewerCanResolve !== true ||
      typeof thread.id !== 'string' || typeof thread.path !== 'string') return null;
  const comments = objectValue(thread.comments);
  const root = objectValue(Array.isArray(comments.nodes) ? comments.nodes[0] : null);
  const review = objectValue(root.pullRequestReview);
  const sha = objectValue(review.commit).oid;
  if (!ownBot(root.author, slug) || !ownBot(review.author, slug) ||
      typeof sha !== 'string' || !SHA_RE.test(sha) || sha.toLowerCase() === headSha.toLowerCase() ||
      typeof review.body !== 'string' ||
      review.body.match(/^<!-- kanarek-review:([a-f0-9]{40}):[a-f0-9]{40} -->\r?\n/iu)?.[1]?.toLowerCase() !== sha.toLowerCase() ||
      typeof root.id !== 'string' || typeof root.body !== 'string' || !root.body.trim() || root.body.length > 2_000 ||
      typeof root.diffHunk !== 'string' || !root.diffHunk || root.diffHunk.length > 4_000 ||
      typeof comments.totalCount !== 'number' || !Number.isSafeInteger(comments.totalCount) || comments.totalCount < 1) return null;
  return { threadId: thread.id, commentId: root.id, commentCount: comments.totalCount,
    path: thread.path, reviewSha: sha, body: root.body, diffHunk: root.diffHunk };
}

function currentPr(raw: unknown, target: Target): boolean {
  const pr = objectValue(raw);
  return pr.number === target.number && objectValue(pr.repository).nameWithOwner === target.repository &&
    pr.headRefOid === target.headSha && pr.baseRefOid === target.baseSha &&
    pr.state === 'OPEN' && pr.isDraft === false;
}

export type ResolutionCandidate = Candidate;

export async function fetchResolutionCandidates(
  client: Client, target: Target, slug: string, files: ReviewFile[], context: ReviewContext,
): Promise<ResolutionCandidate[]> {
  // A candidate needs both the actual diff and complete current source. No deletion,
  // rename guess, missing context or clipped source can authorize a write.
  const paths = new Set(context.files.filter((file) => !file.truncated &&
    files.some((diff) => diff.path === file.path && diff.rightLines.size > 0)).map((file) => file.path));
  if (!paths.size) return [];
  const [owner, name] = target.repository.split('/');
  const candidates: ResolutionCandidate[] = [];
  const signal = AbortSignal.timeout(6_000);
  let after: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await client.json<unknown>('/graphql', 'webhook_review_resolution_candidates', {
        method: 'POST', signal, body: JSON.stringify({
          query: `query($owner: String!, $name: String!, $number: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
              pullRequest(number: $number) {
                ${PR_FIELDS}
                reviewThreads(first: 100, after: $after) {
                  nodes { ${THREAD_FIELDS} }
                  pageInfo { hasNextPage endCursor }
                }
              }
            }
          }`,
          variables: { owner, name, number: target.number, after },
        }),
      });
      const response = objectValue(result);
      const pr = objectValue(objectValue(objectValue(response.data).repository).pullRequest);
      const threads = objectValue(pr.reviewThreads);
      const info = objectValue(threads.pageInfo);
      if (response.errors || !currentPr(pr, target) || !Array.isArray(threads.nodes) ||
          typeof info.hasNextPage !== 'boolean') return [];
      for (const raw of threads.nodes) {
        const candidate = candidateFromThread(raw, target.headSha, slug);
        if (!candidate || !paths.has(candidate.path) ||
            candidates.some((item) => item.threadId === candidate.threadId)) continue;
        candidates.push({ ...candidate, token: crypto.randomUUID() });
        if (candidates.length === MAX_CANDIDATES) return candidates;
      }
      if (!info.hasNextPage) return candidates;
      if (typeof info.endCursor !== 'string' || info.endCursor === after) return [];
      after = info.endCursor;
    }
  } catch {
    // Review publication must not depend on resolution availability.
    return [];
  }
  return candidates;
}

export function resolutionCandidatesForPrompt(candidates: readonly ResolutionCandidate[]) {
  return candidates.map(({ token, path, body, diffHunk }) => ({
    id: token, path, original_finding: body, original_diff: diffHunk,
  }));
}

export type ResolutionEvidence = { candidate: ResolutionCandidate; line: number; code: string };

export function verifiedResolutionEvidence(
  raw: unknown, candidates: readonly ResolutionCandidate[], files: ReviewFile[],
  context: ReviewContext, findings: readonly ReviewFinding[],
): ResolutionEvidence[] {
  if (!Array.isArray(raw)) return [];
  const valid: ResolutionEvidence[] = [];
  for (const candidate of candidates) {
    const matches = raw.filter((item) => objectValue(item).id === candidate.token);
    if (matches.length !== 1) continue; // missing, conflicting or duplicate verdicts
    const { status, line, code, reason } = objectValue(matches[0]);
    if (status !== 'fixed' || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 ||
        typeof code !== 'string' || /[\r\n]/u.test(code) || code.trim().length < 12 || code.length > 500 ||
        typeof reason !== 'string' || !reason.trim() || reason.length > 600 ||
        findings.some((finding) => finding.path === candidate.path)) continue;
    const file = files.find((item) => item.path === candidate.path);
    const source = context.files.find((item) => item.path === candidate.path && !item.truncated);
    if (!file?.rightLines.has(line) || !source) continue;
    const right = patchRightSideSource(file.patch).filter((row) => row.text === code);
    const currentLines = source.content.replace(/\r\n/g, '\n').split('\n');
    if (right.length !== 1 || right[0]?.line !== line || currentLines[line - 1] !== code ||
        currentLines.filter((row) => row.trim() === code.trim()).length !== 1) continue;
    valid.push({ candidate, line, code });
  }
  return valid;
}

export async function evidenceChangedSinceReview(
  client: Client, target: Target, evidence: readonly ResolutionEvidence[],
): Promise<ResolutionEvidence[]> {
  const signal = AbortSignal.timeout(6_000);
  const changed = await Promise.all(evidence.map(async (item) => {
    const { candidate, code } = item;
    // A line already present in the reviewed commit is not evidence of a fix.
    const old = await fetchFileContent(client, target.repository, candidate.path, candidate.reviewSha, signal);
    return old !== null && !old.split(/\r?\n/u).some((line) => line.trim() === code.trim()) ? item : null;
  }));
  return changed.filter((item): item is ResolutionEvidence => item !== null);
}

export async function resolveVerifiedThreads(
  client: Client, target: Target, slug: string, evidence: readonly ResolutionEvidence[],
): Promise<number> {
  const signal = AbortSignal.timeout(6_000);
  let resolved = 0;
  for (const { candidate } of evidence) {
    if (signal.aborted) break;
    try {
      const response = objectValue(await client.json<unknown>('/graphql', 'webhook_review_resolution_recheck', {
        method: 'POST', signal, body: JSON.stringify({
          query: `query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread {
            ${THREAD_FIELDS}
            pullRequest { ${PR_FIELDS} }
          } } }`,
          variables: { id: candidate.threadId },
        }),
      }));
      const node = objectValue(objectValue(response.data).node);
      const fresh = candidateFromThread(node, target.headSha, slug);
      if (response.errors || !currentPr(node.pullRequest, target) || !fresh ||
          fresh.threadId !== candidate.threadId || fresh.commentId !== candidate.commentId ||
          fresh.commentCount !== candidate.commentCount || fresh.reviewSha !== candidate.reviewSha ||
          fresh.path !== candidate.path || fresh.body !== candidate.body || fresh.diffHunk !== candidate.diffHunk) continue;
      const result = objectValue(await client.json<unknown>('/graphql', 'webhook_review_resolve_thread', {
        method: 'POST', signal, body: JSON.stringify({
          query: 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id isResolved } } }',
          variables: { id: candidate.threadId },
        }),
      }));
      const thread = objectValue(objectValue(objectValue(result.data).resolveReviewThread).thread);
      if (!result.errors && thread.id === candidate.threadId && thread.isResolved === true) resolved += 1;
    } catch {
      // Fail closed; do not retry mutations or the paid review on a resolution error.
    }
  }
  if (resolved) console.info(JSON.stringify({ kanarekWebhookReview: 'threads_resolved',
    repository: target.repository, pullRequestNumber: target.number, headSha: target.headSha, resolved }));
  return resolved;
}
