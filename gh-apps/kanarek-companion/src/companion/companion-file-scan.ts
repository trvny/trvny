import type { GitHubInstallationClient } from '../../../core/github-app.ts';
import { CompanionEvidenceIncomplete } from './companion-budget.ts';
import { repoParts } from './companion-github.ts';
import type { PullRequest } from './companion-types.ts';
import { areas } from './companion-view.ts';
import { hash } from './quip.ts';

export const FILE_SCAN_THRESHOLD = 1_000;
const PAGE_SIZE = 100;
const PAGES_PER_STEP = 8;
// GitHub's PR files endpoint returns at most 3,000 files.
const MAX_FILES = 3_000;
const MAX_AGE_MS = 10 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 15_000;
const OP = 'list_pull_request_files';

export interface FileScanState {
  version: 1;
  head: string;
  base: string;
  expected: number;
  updatedAt: string | null;
  expiresAt: number;
  nextPage: number;
  fingerprints: string[];
  areas: string[];
}

export interface FileScanStore {
  load(): Promise<FileScanState | undefined>;
  save(state: FileScanState): Promise<void>;
  clear(): Promise<void>;
}

export function sameFileEvidence(left: PullRequest, right: PullRequest): boolean {
  return left.head.sha === right.head.sha && left.base.sha === right.base.sha &&
    Number.isInteger(left.changed_files) && left.changed_files >= 0 &&
    left.changed_files === right.changed_files && left.updated_at === right.updated_at;
}

function matches(state: FileScanState, pr: PullRequest, now: number): boolean {
  return state.version === 1 && state.head === pr.head.sha && state.base === pr.base.sha &&
    state.expected === pr.changed_files && state.updatedAt === (pr.updated_at ?? null) && state.expiresAt > now;
}

// Only diff summaries cross invocations, guarded by head/base/count/updated_at. Mutable
// CI/reviews/comments are collected again immediately before publication.
export async function scanFileAreas(
  client: Pick<GitHubInstallationClient, 'jsonPage' | 'json'>,
  repository: string,
  pr: PullRequest,
  store: FileScanStore,
  now = Date.now(),
): Promise<string[] | null> {
  const expected = pr.changed_files;
  if (!Number.isInteger(expected) || expected < 0 || expected > MAX_FILES) {
    await store.clear();
    throw new CompanionEvidenceIncomplete(OP);
  }
  let state = await store.load();
  if (!state || !matches(state, pr, now)) {
    state = {
      version: 1, head: pr.head.sha, base: pr.base.sha, expected,
      updatedAt: pr.updated_at ?? null, expiresAt: now + MAX_AGE_MS, nextPage: 1, fingerprints: [], areas: [],
    };
  }
  if (state.fingerprints.length === expected) return state.areas;
  const seen = new Set(state.fingerprints);
  const scope = new Set(state.areas);
  const [owner, repo] = repoParts(repository);
  let page = state.nextPage;
  for (let step = 0; step < PAGES_PER_STEP; step += 1, page += 1) {
    const { data, link } = await client.jsonPage<unknown>(
      `/repos/${owner}/${repo}/pulls/${pr.number}/files?per_page=${PAGE_SIZE}&page=${page}`,
      OP, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    if (!Array.isArray(data) || !data.length || data.length > PAGE_SIZE ||
        !data.every(item => item && typeof item.filename === 'string' && item.filename.length > 0)) {
      await store.clear();
      throw new CompanionEvidenceIncomplete(OP);
    }
    const names = data.map(item => item.filename as string);
    for (const fingerprint of await Promise.all(names.map(name => hash(name)))) {
      if (seen.has(fingerprint)) {
        await store.clear();
        throw new CompanionEvidenceIncomplete(OP);
      }
      seen.add(fingerprint);
    }
    for (const area of areas(names, repository)) scope.add(area);
    const hasNext = link !== null ? /rel="next"/u.test(link) : data.length === PAGE_SIZE;
    if (seen.size > expected || (!hasNext && seen.size !== expected) ||
        (seen.size === expected && link !== null && hasNext) || page > Math.ceil(expected / PAGE_SIZE)) {
      await store.clear();
      throw new CompanionEvidenceIncomplete(OP);
    }
    if (seen.size === expected) {
      page += 1;
      break;
    }
  }
  // The PR-files endpoint is live, not SHA-pinned. Reject a batch if the
  // revision or PR update timestamp changed while the pages were read.
  const current = await client.json<PullRequest>(
    `/repos/${owner}/${repo}/pulls/${pr.number}`, 'get_pull_request',
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );
  if (!sameFileEvidence(pr, current)) {
    await store.clear();
    return null;
  }
  await store.save({ ...state, nextPage: page, fingerprints: [...seen], areas: [...scope] });
  // Even the last batch yields. Next invocation re-reads head/base and reserves
  // its entire evidence budget for mutable lists and live review threads.
  return null;
}
