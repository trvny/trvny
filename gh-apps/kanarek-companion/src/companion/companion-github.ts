import {
  createInstallationClient,
  GitHubApiError,
  type GitHubInstallationClient,
} from '../../../core/github-app.ts';
import { MARKER } from './companion-view.ts';
import { CompanionEvidenceIncomplete, checkEvidenceFailures, completeEvidence } from './companion-budget.ts';
import type {
  BranchState,
  CheckRun,
  CiState,
  CommitStatus,
  CompanionEnv,
  IssueComment,
  PullRequest,
  Review,
  ReviewState,
} from './companion-types.ts';

const FAIL = new Set([
  'action_required',
  'cancelled',
  'failure',
  'stale',
  'startup_failure',
  'timed_out',
]);
const PASS = new Set(['neutral', 'skipped', 'success']);
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MERGEABILITY_RETRY_DELAYS_MS = [400, 800, 1_600] as const;
const CHECK_STATES = new Set(['queued', 'in_progress', 'completed', 'requested', 'waiting', 'pending']);
const COMMIT_STATES = new Set(['error', 'failure', 'pending', 'success']);
type PageClient = Pick<GitHubInstallationClient, 'jsonPage'>;

// Keep only the fields used by Companion, preserving the original page length.
export function projectEvidencePage(operation: string, data: unknown): unknown {
  switch (operation) {
    case 'list_pull_request_files':
      return Array.isArray(data) ? data.map(item => ({ filename: item?.filename })) : null;
    case 'list_pull_request_reviews':
      return Array.isArray(data) ? data.map(item => ({
        state: item?.state, user: { login: item?.user?.login },
      })) : null;
    case 'list_issue_comments':
      return Array.isArray(data) ? data.map(item => {
        if (item?.user?.type !== 'Bot' || typeof item.body !== 'string' || !item.body.includes(MARKER)) return {};
        return { id: item.id, body: item.body, updated_at: item.updated_at, user: { login: item.user.login, type: 'Bot' } };
      }) : null;
    case 'list_check_runs': {
      const { check_runs: runs } = (data ?? {}) as { check_runs?: unknown };
      return { check_runs: Array.isArray(runs) ? runs.map(item => ({ status: item?.status, conclusion: item?.conclusion })) : null };
    }
    case 'list_commit_statuses': {
      const { statuses } = (data ?? {}) as { statuses?: unknown };
      return { statuses: Array.isArray(statuses) ? statuses.map(item => ({ state: item?.state })) : null };
    }
    default:
      throw new CompanionEvidenceIncomplete(operation);
  }
}

function lastPage(count: number, link: string | null): boolean {
  return link !== null ? !/rel="next"/u.test(link) : count < PAGE_SIZE;
}

export function repoParts(repository: string): [string, string] {
  const parts = repository.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('invalid_repository_name');
  }
  return [encodeURIComponent(parts[0]), encodeURIComponent(parts[1])];
}

async function paginateArray<T>(
  client: PageClient,
  path: string,
  operation: string,
): Promise<T[]> {
  const output: T[] = [];
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, link } = await client.jsonPage<unknown>(
      `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
      operation,
    );
    if (!Array.isArray(data)) throw new CompanionEvidenceIncomplete(operation);
    output.push(...(data as T[]));
    if (lastPage(data.length, link)) return output;
  }
  throw new CompanionEvidenceIncomplete(operation);
}

export async function pull(
  client: GitHubInstallationClient,
  repository: string,
  number: number,
  waitForMergeability = true,
): Promise<PullRequest> {
  const [owner, repo] = repoParts(repository);
  const path = `/repos/${owner}/${repo}/pulls/${number}`;
  let result = await client.json<PullRequest>(path, 'get_pull_request');
  if (!waitForMergeability) return result;
  for (const delay of MERGEABILITY_RETRY_DELAYS_MS) {
    if (result.state !== 'open' || result.mergeable !== null) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await client.json<PullRequest>(path, 'get_pull_request');
  }
  return result;
}

export async function comparison(
  client: GitHubInstallationClient,
  repository: string,
  pr: PullRequest,
): Promise<BranchState> {
  const [owner, repo] = repoParts(repository);
  try {
    const result = await client.json<{ behind_by?: unknown }>(
      `/repos/${owner}/${repo}/compare/${encodeURIComponent(pr.base.ref)}...${pr.head.sha}`,
      'compare_pull_request_branch',
    );
    return { behind: typeof result.behind_by === 'number' ? result.behind_by : null };
  } catch (error) {
    if (error instanceof GitHubApiError) return { behind: null };
    throw error;
  }
}

async function checkRuns(
  client: PageClient,
  repository: string,
  sha: string,
): Promise<CheckRun[]> {
  const [owner, repo] = repoParts(repository);
  const output: CheckRun[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data: response, link } = await client.jsonPage<{ check_runs?: unknown } | null>(
      `/repos/${owner}/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${PAGE_SIZE}&page=${page}`,
      'list_check_runs',
    );
    if (!Array.isArray(response?.check_runs) || !response.check_runs.every(item =>
      item && typeof item === 'object' && typeof item.status === 'string' && CHECK_STATES.has(item.status) &&
      (item.conclusion == null || typeof item.conclusion === 'string')
    )) throw new CompanionEvidenceIncomplete('list_check_runs');
    const values = response.check_runs as CheckRun[];
    output.push(...values);
    if (lastPage(values.length, link)) return output;
  }
  throw new CompanionEvidenceIncomplete('list_check_runs');
}

async function commitStatuses(
  client: PageClient,
  repository: string,
  sha: string,
): Promise<CommitStatus[]> {
  const [owner, repo] = repoParts(repository);
  const output: CommitStatus[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data: response, link } = await client.jsonPage<{ statuses?: unknown } | null>(
      `/repos/${owner}/${repo}/commits/${sha}/status?per_page=${PAGE_SIZE}&page=${page}`,
      'list_commit_statuses',
    );
    if (!Array.isArray(response?.statuses) || !response.statuses.every(item =>
      item && typeof item === 'object' && typeof item.state === 'string' && COMMIT_STATES.has(item.state)
    )) throw new CompanionEvidenceIncomplete('list_commit_statuses');
    const values = response.statuses as CommitStatus[];
    output.push(...values);
    if (lastPage(values.length, link)) return output;
  }
  throw new CompanionEvidenceIncomplete('list_commit_statuses');
}

export async function checks(
  client: PageClient,
  repository: string,
  sha: string,
): Promise<CiState> {
  const [runResult, statusResult] = await Promise.allSettled([
    checkRuns(client, repository, sha),
    commitStatuses(client, repository, sha),
  ]);
  checkEvidenceFailures([runResult, statusResult]);
  const runs = completeEvidence(runResult);
  const statuses = completeEvidence(statusResult);
  const pending: Array<CheckRun | CommitStatus> = [
    ...runs.filter((item) => item.status !== 'completed'),
    ...statuses.filter((item) => item.state === 'pending'),
  ];
  const failed: Array<CheckRun | CommitStatus> = [
    ...runs.filter(
      (item) =>
        item.status === 'completed' &&
        (!item.conclusion || FAIL.has(item.conclusion)),
    ),
    ...runs.filter(
      (item) =>
        item.status === 'completed' &&
        item.conclusion &&
        !PASS.has(item.conclusion) &&
        !FAIL.has(item.conclusion),
    ),
    ...statuses.filter((item) => ['error', 'failure'].includes(item.state)),
  ];
  const passed: Array<CheckRun | CommitStatus> = [
    ...runs.filter(
      (item) => item.status === 'completed' && Boolean(item.conclusion) && PASS.has(item.conclusion ?? ''),
    ),
    ...statuses.filter((item) => item.state === 'success'),
  ];
  return { pending, failed, passed, total: runs.length + statuses.length };
}

export async function reviews(
  client: PageClient,
  repository: string,
  number: number,
): Promise<ReviewState> {
  const [owner, repo] = repoParts(repository);
  const all = await paginateArray<Review>(
    client,
    `/repos/${owner}/${repo}/pulls/${number}/reviews`,
    'list_pull_request_reviews',
  );
  const latest = new Map<string, string>();
  for (const review of all) {
    const login = review.user?.login;
    if (
      login &&
      ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)
    ) {
      latest.set(login, review.state);
    }
  }
  const states = [...latest.values()];
  return {
    approvals: states.filter((value) => value === 'APPROVED').length,
    changes: states.filter((value) => value === 'CHANGES_REQUESTED').length,
  };
}

export async function comments(
  client: PageClient,
  repository: string,
  number: number,
): Promise<IssueComment[]> {
  const [owner, repo] = repoParts(repository);
  const all = await paginateArray<IssueComment>(
    client,
    `/repos/${owner}/${repo}/issues/${number}/comments`,
    'list_issue_comments',
  );
  return all
    .filter((item) => item.user?.type === 'Bot' && item.body?.includes(MARKER))
    .sort((left, right) =>
      String(right.updated_at ?? '').localeCompare(String(left.updated_at ?? '')),
    );
}

export async function clearCompanionComments(
  client: GitHubInstallationClient,
  appSlug: string,
  repository: string,
  found: IssueComment[],
): Promise<boolean> {
  const [owner, repo] = repoParts(repository);
  const ownLogin = `${appSlug}[bot]`;
  const removable = found.filter((item) =>
    [ownLogin, 'github-actions[bot]'].includes(item.user?.login ?? ''),
  );
  for (const comment of removable) {
    await client.void(
      `/repos/${owner}/${repo}/issues/comments/${comment.id}`,
      'delete_issue_comment',
      { method: 'DELETE' },
    );
  }
  return removable.length > 0;
}

export async function files(
  client: PageClient,
  repository: string,
  number: number,
): Promise<string[]> {
  const [owner, repo] = repoParts(repository);
  const all = await paginateArray<{ filename?: unknown }>(
    client,
    `/repos/${owner}/${repo}/pulls/${number}/files`,
    'list_pull_request_files',
  );
  return all
    .map((item) => item.filename)
    .filter((value): value is string => typeof value === 'string');
}

export async function upsert(
  client: GitHubInstallationClient,
  appSlug: string,
  repository: string,
  number: number,
  body: string,
  found: IssueComment[],
): Promise<{ changed: boolean; commentId: number | null }> {
  const [owner, repo] = repoParts(repository);
  const ownLogin = `${appSlug}[bot]`;
  const own = found.filter((item) => item.user?.login === ownLogin);
  const legacy = found.filter((item) => item.user?.login === 'github-actions[bot]');
  const stale = [...own.slice(1), ...legacy];
  if (own[0]?.body === body) {
    for (const duplicate of stale) {
      await client.void(
        `/repos/${owner}/${repo}/issues/comments/${duplicate.id}`,
        'delete_issue_comment',
        { method: 'DELETE' },
      );
    }
    return { changed: stale.length > 0, commentId: own[0].id };
  }

  let commentId: number;
  if (own[0]) {
    const updated = await client.json<{ id?: unknown }>(
      `/repos/${owner}/${repo}/issues/comments/${own[0].id}`,
      'update_issue_comment',
      { method: 'PATCH', body: JSON.stringify({ body }) },
    );
    if (typeof updated.id !== 'number') throw new Error('invalid_updated_comment');
    commentId = updated.id;
  } else {
    const created = await client.json<{ id?: unknown }>(
      `/repos/${owner}/${repo}/issues/${number}/comments`,
      'create_issue_comment',
      { method: 'POST', body: JSON.stringify({ body }) },
    );
    if (typeof created.id !== 'number') throw new Error('invalid_created_comment');
    commentId = created.id;
  }

  for (const duplicate of stale) {
    await client.void(
      `/repos/${owner}/${repo}/issues/comments/${duplicate.id}`,
      'delete_issue_comment',
      { method: 'DELETE' },
    );
  }
  return { changed: true, commentId };
}

export async function associatedPullRequestNumbers(
  env: Pick<CompanionEnv, 'GITHUB_APP_ID' | 'GITHUB_PRIVATE_KEY'>,
  installationId: number,
  repository: string,
  sha: string,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<number[]> {
  const client = await createInstallationClient(
    env.GITHUB_APP_ID,
    env.GITHUB_PRIVATE_KEY,
    installationId,
    fetcher,
  );
  const [owner, repo] = repoParts(repository);
  const pulls = await paginateArray<{ number?: unknown }>(
    client,
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(sha)}/pulls`,
    'list_pull_requests_for_commit',
  );
  return [...new Set(
    pulls
      .map((item) => item.number)
      .filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0),
  )];
}
