import assert from 'node:assert/strict';
import test from 'node:test';
import { collectRabbit, extractPoem, mergePoems, parseAnthology, renderAnthology, scanSince, type Poem } from './rabbit.ts';
import type { AnchorBotClient } from './client.ts';
import type { JsonObject } from '../../gh-apps/core/http-response.ts';

const first: Poem = {
  repo: 'trvny/example', date: '2026-11-29',
  url: 'https://github.com/trvny/example/pull/1#issuecomment-1',
  poem: 'A rabbit reads.\nA rabbit writes.',
};
const second: Poem = {
  repo: 'travnie/test', date: '2026-11-30',
  url: 'https://github.com/travnie/test/pull/2#issuecomment-2',
  poem: '兔子读代码\n小石头点头',
};

function comment(p: Poem): JsonObject {
  return {
    user: { login: 'coderabbitai[bot]' }, created_at: p.date + 'T10:00:00Z',
    html_url: p.url,
    body: 'Review\n<!-- poem_footer_start -->\n<sub>' + p.poem.replaceAll('\n', '<br>') + '</sub>\n<!-- poem_footer_end -->',
  };
}

test('extracts original footer only; excludes non-bot, issue and footerless comments', () => {
  assert.deepEqual(extractPoem(second.repo, comment(second)), second);
  assert.equal(extractPoem(first.repo, { ...comment(first), user: { login: 'someone' } }), null);
  assert.equal(extractPoem(first.repo, { ...comment(first), html_url: first.url.replace('/pull/', '/issues/') }), null);
  assert.equal(extractPoem(first.repo, { ...comment(first), body: 'No footer' }), null);
});

test('round trip, deterministic order and URL/text deduplication', () => {
  const merged = mergePoems([first], [
    { ...first, poem: 'Edited footer' },
    { ...second, url: 'https://github.com/travnie/test/pull/3#issuecomment-3', poem: first.poem.replaceAll('\n', '  ') },
    second,
    second,
  ]);
  assert.equal(merged.added, 1);
  assert.deepEqual(merged.poems, [second, first]);
  const raw = renderAnthology(merged.poems, '2026-12-01');
  assert.deepEqual(parseAnthology(raw), { updated: '2026-12-01', poems: [second, first] });
  assert.throws(() => parseAnthology(raw.replace('2 poems', '3 poems')), /rabbit_archive_integrity/);
  assert.throws(() => parseAnthology(raw.replace('[END OF ANTHOLOGY]', 'lost')), /rabbit_missing_end/);
  assert.equal(scanSince('2026-12-01'), '2026-11-29T00:00:00.000Z');
  assert.throws(() => scanSince('2026-02-30'), /rabbit_invalid_date/);
});

function fixture(conflict = false, scanFailure = false) {
  let raw = renderAnthology([first], '2026-11-29');
  const writes: JsonObject[] = [];
  const apiCalls: string[] = [];
  const anchor: AnchorBotClient = {
    call(name, args) {
      if (name === 'download_file_presigned_url') return Promise.resolve({ presigned_url: 'https://storage.anchor.cc/file?signature=example' });
      assert.equal(name, 'write_file');
      writes.push(args);
      const entries = args.writes as { text_content: { oldString: string; newString: string } }[];
      assert.equal(entries.length, 1);
      assert.equal(entries[0].text_content.oldString, raw);
      if (conflict) return Promise.resolve({ summary: { updated: 0, failed: 1 } });
      raw = entries[0].text_content.newString;
      return Promise.resolve({ summary: { updated: 1, failed: 0 } });
    },
  };
  function fetcher(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
    const url = new URL(String(input));
    assert.equal(init?.redirect, 'manual');
    if (url.host === 'storage.anchor.cc') {
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      return Promise.resolve(new Response(raw));
    }
    assert.equal(url.host, 'api.github.com');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer github-test');
    apiCalls.push(url.pathname + '?' + url.searchParams.toString());
    const repos = {
      '/users/trvny/repos': [{ full_name: first.repo, private: false }, { full_name: 'trvny/private', private: true }],
      '/orgs/travnie/repos': [{ full_name: second.repo, private: false }],
    } as Record<string, unknown[]>;
    if (repos[url.pathname]) return Promise.resolve(Response.json(repos[url.pathname]));
    if (url.pathname === '/repos/' + first.repo + '/issues/comments') {
      const page = url.searchParams.get('page');
      return Promise.resolve(Response.json(page === '1' ? Array.from({ length: 100 }, () => comment(first)) : []));
    }
    assert.equal(url.pathname, '/repos/' + second.repo + '/issues/comments');
    if (scanFailure) return Promise.resolve(new Response(null, { status: 500 }));
    return Promise.resolve(Response.json([comment(second)]));
  }
  return { anchor, fetcher, writes, apiCalls, get raw() { return raw; } };
}

test('collects paginated public repositories, verifies write and repeats without mutation', async () => {
  const f = fixture();
  const now = new Date('2026-12-01T04:17:00Z');
  assert.deepEqual(await collectRabbit(f.anchor, 'github-test', f.fetcher, now), { repositories: 2, added: 1, total: 2 });
  assert.ok(f.apiCalls.some((path) => path.includes('page=2')));
  assert.equal(f.writes.length, 1);
  assert.deepEqual(parseAnthology(f.raw).poems, [second, first]);
  assert.deepEqual(await collectRabbit(f.anchor, 'github-test', f.fetcher, now), { repositories: 2, added: 0, total: 2 });
  assert.equal(f.writes.length, 1);
});

test('fails closed on scan failure or compare-and-replace conflict', async () => {
  const now = new Date('2026-12-01T04:17:00Z');
  const broken = fixture(false, true);
  await assert.rejects(collectRabbit(broken.anchor, 'github-test', broken.fetcher, now), /rabbit_github_http_500/);
  assert.equal(broken.writes.length, 0);
  const conflict = fixture(true);
  await assert.rejects(collectRabbit(conflict.anchor, 'github-test', conflict.fetcher, now), /rabbit_write_failed/);
  assert.equal(conflict.writes.length, 1);
  assert.equal(parseAnthology(conflict.raw).poems.length, 1);
});
