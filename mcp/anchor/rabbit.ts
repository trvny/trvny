import type { AnchorBotClient } from './client.ts';
import { boundedText, isObject } from '../../gh-apps/core/http-response.ts';

const TITLE = 'CODERABBIT: THE PULL REQUEST POETRY ANTHOLOGY';
const END = '[END OF ANTHOLOGY]';
const SEPARATOR = '\n\n' + '─'.repeat(46) + '\n\n';
const FILE_ID = 'a1a1dc32-c9eb-7664-a9b1-c791950bf20d';
const MAX_ARCHIVE_BYTES = 2_000_000;
const PAGE_SIZE = 100;
const OWNERS = ['trvny', 'travnie'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URL_RE = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/pull\/\d+#issuecomment-\d+$/i;

export interface Poem {
  repo: string;
  date: string;
  url: string;
  poem: string;
}

export interface Anthology {
  updated: string;
  poems: Poem[];
}

function normalizePoem(poem: string): string {
  return poem.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function assertEntry(entry: Poem) {
  const match = URL_RE.exec(entry.url);
  if (!match || match[1].toLowerCase() !== entry.repo.toLowerCase()
    || !OWNERS.some((owner) => entry.repo.toLowerCase().startsWith(owner + '/'))
    || !DATE_RE.test(entry.date) || !normalizePoem(entry.poem)
    || entry.poem.includes(SEPARATOR) || entry.poem.includes(END)) {
    throw new Error('rabbit_invalid_entry');
  }
}

export function parseAnthology(raw: string): Anthology {
  const normalized = raw.replace(/\r\n/g, '\n').trimEnd();
  const boundary = normalized.indexOf('\n\n');
  if (boundary < 0) throw new Error('rabbit_invalid_header');
  const header = normalized.slice(0, boundary).split('\n');
  const count = /^(\d+) poems • Updated (\d{4}-\d{2}-\d{2})$/.exec(header[1] ?? '');
  const range = /^Comment creation dates: (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(header[2] ?? '');
  if (header[0] !== TITLE || !count || !range || header.length !== 4
    || !header[3].startsWith('Scope: ')) throw new Error('rabbit_invalid_header');
  const blocks = normalized.slice(boundary + 2).split(SEPARATOR);
  if (blocks.pop() !== END) throw new Error('rabbit_missing_end');
  const poems = blocks.map((block): Poem => {
    const match = /^([a-z0-9_.-]+\/[a-z0-9_.-]+) • (\d{4}-\d{2}-\d{2})\n([^\n]+)\n\n([\s\S]+)$/i.exec(block);
    if (!match) throw new Error('rabbit_invalid_entry');
    const poem = { repo: match[1], date: match[2], url: match[3], poem: match[4] };
    assertEntry(poem);
    return poem;
  });
  const dates = poems.map((p) => p.date).sort();
  if (poems.length !== Number(count[1]) || dates[0] !== range[1] || dates.at(-1) !== range[2]
    || new Set(poems.map((p) => p.url)).size !== poems.length
    || new Set(poems.map((p) => normalizePoem(p.poem))).size !== poems.length) {
    throw new Error('rabbit_archive_integrity');
  }
  return { updated: count[2], poems };
}

export function extractPoem(repo: string, value: unknown): Poem | null {
  if (!isObject(value) || !isObject(value.user) || value.user.login !== 'coderabbitai[bot]'
    || typeof value.body !== 'string' || typeof value.created_at !== 'string'
    || typeof value.html_url !== 'string' || !URL_RE.test(value.html_url)) return null;
  const match = /<!-- poem_footer_start -->([\s\S]*?)<!-- poem_footer_end -->/.exec(value.body);
  if (!match) return null;
  const poem = match[1].replace(/<\/?sub>/gi, '').replace(/<br\s*\/?>/gi, '\n')
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join('\n');
  if (!poem) return null;
  const entry = { repo, date: value.created_at.slice(0, 10), url: value.html_url, poem };
  assertEntry(entry);
  return entry;
}

export function mergePoems(existing: Poem[], incoming: Poem[]): { poems: Poem[]; added: number } {
  const urls = new Set(existing.map((p) => p.url));
  const texts = new Set(existing.map((p) => normalizePoem(p.poem)));
  function compare(a: Poem, b: Poem): number {
    return a.repo.toLowerCase().localeCompare(b.repo.toLowerCase(), 'en')
      || a.date.localeCompare(b.date) || a.url.localeCompare(b.url);
  }
  const added: Poem[] = [];
  for (const p of [...incoming].sort(compare)) {
    assertEntry(p);
    const key = normalizePoem(p.poem);
    if (urls.has(p.url) || texts.has(key)) continue;
    urls.add(p.url);
    texts.add(key);
    added.push(p);
  }
  return { poems: [...existing, ...added].sort(compare), added: added.length };
}

export function renderAnthology(poems: Poem[], today: string): string {
  const dates = poems.map((p) => p.date).sort();
  const header = [
    TITLE,
    String(poems.length) + ' poems • Updated ' + today,
    'Comment creation dates: ' + dates[0] + ' to ' + dates.at(-1),
    'Scope: original 4,000 recent issue-comment sample across 12 repositories; paginated issue-comment scans of public repositories (trvny/* and travnie/*), 2026-11-14 through ' + today + '. Poem footer blocks only; duplicate texts removed. Original languages retained. Sorted by repository and comment creation date.',
  ].join('\n');
  return header + '\n\n' + poems.map((p) => [p.repo + ' • ' + p.date, p.url, '', p.poem].join('\n'))
    .concat(END).join(SEPARATOR) + '\n';
}

export function scanSince(updated: string): string {
  const date = new Date(updated + 'T00:00:00Z');
  if (!DATE_RE.test(updated) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== updated) {
    throw new Error('rabbit_invalid_date');
  }
  date.setUTCDate(date.getUTCDate() - 2);
  return date.toISOString();
}

async function githubPage(path: string, token: string, fetcher: typeof fetch): Promise<unknown[]> {
  const url = new URL(path, 'https://api.github.com');
  if (url.origin !== 'https://api.github.com') throw new Error('rabbit_github_origin');
  const headers = new Headers({ accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' });
  if (token) headers.set('authorization', 'Bearer ' + token);
  function request(): Promise<Response> {
    return fetcher(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  }
  let response = await request();
  // Public-only scan; installation tokens may not cover other repositories.
  if (token && response.status === 404) {
    await response.body?.cancel();
    headers.delete('authorization');
    response = await request();
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('rabbit_github_http_' + response.status);
  }
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error('rabbit_github_invalid_page');
  return value;
}

async function githubPages(path: string, token: string, fetcher: typeof fetch): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= 200; page += 1) {
    const url = new URL(path, 'https://api.github.com');
    url.searchParams.set('per_page', String(PAGE_SIZE));
    url.searchParams.set('page', String(page));
    const batch = await githubPage(url.pathname + url.search, token, fetcher);
    items.push(...batch);
    if (batch.length < PAGE_SIZE) return items;
  }
  throw new Error('rabbit_github_page_limit');
}

export async function scanGitHub(since: string, token: string, fetcher: typeof fetch = fetch) {
  const repositories = new Set<string>();
  for (const owner of OWNERS) {
    const route = owner === 'travnie' ? '/orgs/travnie/repos?type=public' : '/users/trvny/repos?type=owner';
    const values = await githubPages(route, token, fetcher);
    for (const value of values) {
      if (!isObject(value) || typeof value.full_name !== 'string' || value.private !== false) continue;
      const match = /^(trvny|travnie)\/[a-z0-9_.-]+$/i.exec(value.full_name);
      if (!match || match[1].toLowerCase() !== owner) continue;
      repositories.add(value.full_name);
    }
    if (![...repositories].some((repo) => repo.toLowerCase().startsWith(owner + '/'))) {
      throw new Error('rabbit_github_no_repositories');
    }
  }
  const poems: Poem[] = [];
  for (const repo of repositories) {
    const comments = await githubPages('/repos/' + repo + '/issues/comments?since=' + encodeURIComponent(since), token, fetcher);
    for (const comment of comments) {
      const poem = extractPoem(repo, comment);
      if (poem) poems.push(poem);
    }
  }
  return { repositories: repositories.size, poems };
}

async function readArchive(client: AnchorBotClient, fetcher: typeof fetch): Promise<string> {
  const result = await client.call('download_file_presigned_url', { file_id: FILE_ID });
  if (typeof result.presigned_url !== 'string') throw new Error('rabbit_download_url_missing');
  const url = new URL(result.presigned_url);
  if (url.origin !== 'https://storage.anchor.cc' || url.username || url.password) {
    throw new Error('rabbit_download_origin');
  }
  const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('rabbit_download_failed');
  }
  return boundedText(response, MAX_ARCHIVE_BYTES, 'rabbit_archive_too_large');
}

export async function collectRabbit(
  client: AnchorBotClient, githubToken: string, fetcher: typeof fetch = fetch, now = new Date(),
) {
  const raw = await readArchive(client, fetcher);
  const archive = parseAnthology(raw);
  const today = now.toISOString().slice(0, 10);
  if (archive.updated > today) throw new Error('rabbit_archive_future_date');
  const scan = await scanGitHub(scanSince(archive.updated), githubToken, fetcher);
  const merged = mergePoems(archive.poems, scan.poems);
  if (merged.added === 0) return { repositories: scan.repositories, added: 0, total: archive.poems.length };
  const next = renderAnthology(merged.poems, today);
  // One compare-and-replace. Never overwrite a concurrently edited archive or retry an uncertain write.
  if (new TextEncoder().encode(next).byteLength > MAX_ARCHIVE_BYTES) throw new Error('rabbit_archive_too_large');
  const result = await client.call('write_file', {
    writes: [{ file_id: FILE_ID, text_content: { oldString: raw, newString: next } }],
  });
  const summary = result.summary;
  if (!isObject(summary) || summary.updated !== 1 || summary.failed !== 0) {
    throw new Error('rabbit_write_failed');
  }
  if (await readArchive(client, fetcher) !== next) throw new Error('rabbit_write_verification_failed');
  return { repositories: scan.repositories, added: merged.added, total: merged.poems.length };
}
