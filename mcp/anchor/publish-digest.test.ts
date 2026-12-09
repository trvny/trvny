import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedIssueDate, parseHandoff, publishDigest, readHandoff } from './publish-digest.ts';

const now = new Date('2026-12-10T00:37:00Z');
const date = '2026-12-09';
const id = 'a1a1f12b-4f21-7063-9a00-1151b376a37f';
const meta = { date, title: 'CoCzyDziennik', description: 'Summary' };
const magazine = { sections: [{ kind: 'news', title: 'News', cards: [{ title: 'Story', body: 'Context' }] }] };
const edition = 'coczydziennik-v2\n' + JSON.stringify({ ...meta, magazine }) + '\n---\n## Overview\nText';
const raw = (changes = {}) => JSON.stringify({
  version: 1, status: 'ready', issue_date: date, completed_at: '2026-12-09T20:45:00Z',
  edition_markdown: edition, ...changes,
});
const client = (content = raw()) => ({
  async call(name: string, args: Record<string, unknown>) {
    assert.equal(name, 'read_file');
    assert.equal(args.file_id, 'a1a1f12b-4f21-7063-9a00-1151b376a37f');
    return { content };
  },
});

test('previous Warsaw calendar day, including summer and year rollover', () => {
  assert.equal(expectedIssueDate(now), date);
  assert.equal(expectedIssueDate(new Date('2026-07-06T23:37:00Z')), '2026-07-06');
  assert.equal(expectedIssueDate(new Date('2026-12-31T23:37:00Z')), '2026-12-31');
});

test('v2 keeps magazine and markdown intact', () => {
  assert.deepEqual(parseHandoff(raw(), date, now), {
    format: 'v2', payload: { ...meta, magazine, markdown: '## Overview\nText' },
  });
});

test('legacy front matter converts to API JSON without fabricated media', () => {
  const legacy = '---\ntitle: "CoCzyDziennik"\ndescription: "Summary"\ndate: ' + date + '\ndraft: false\n---\nText';
  assert.deepEqual(parseHandoff(raw({ edition_markdown: legacy }), date, now), {
    format: 'frontmatter', payload: { ...meta, markdown: 'Text' },
  });
  assert.throws(() => parseHandoff(raw({ edition_markdown: legacy.replace('draft: false', 'draft: true') }), date, now), /draft_not_publishable/);
});

test('reject stale, incomplete, mismatched and future handoffs', () => {
  for (const [changes, code] of [
    [{ status: 'draft' }, 'handoff_not_ready'],
    [{ issue_date: '2026-12-08' }, 'handoff_date_mismatch'],
    [{ completed_at: '2026-12-08T20:37:00Z' }, 'handoff_completion_invalid'],
    [{ completed_at: '2026-12-10T05:00:00Z' }, 'handoff_completion_invalid'],
    [{ completed_at: '2026-12-09' }, 'handoff_completion_invalid'],
    [{ completed_at: '2026-11-39T20:45:00Z' }, 'handoff_completion_invalid'],
    [{ edition_markdown: 'garbage' }, 'envelope_invalid'],
    [{ edition_markdown: edition.replace(date, '2026-12-08') }, 'edition_date_mismatch'],
    [{ edition_markdown: edition.replace('coczydziennik-v2', 'coczydziennik-v1') }, 'envelope_invalid'],
  ] as const) assert.throws(() => parseHandoff(raw(changes), date, now), { message: 'digest_' + code });
  assert.throws(() => parseHandoff(raw(), '2026-12-11', now), /expected_date_invalid/);
});

test('publish authenticated JSON, validate receipt, verify permalink without token', async () => {
  const calls: string[] = [];
  const url = 'https://bartek.lol/przeglad/' + date + '/';
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.redirect, 'manual');
    if (calls.length === 1) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer publish-key');
      assert.equal(JSON.parse(String(init?.body)).date, date);
      assert.deepEqual(JSON.parse(String(init?.body)).magazine, magazine);
      return Response.json({ ok: true, status: 'published', date, url, id }, { status: 201 });
    }
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return new Response('published');
  };
  assert.deepEqual(await publishDigest(client(), ' publish-key\n', date, fetcher, now), { date, format: 'v2', url });
  assert.deepEqual(calls, ['https://bartek.lol/api/przeglad/publish', url]);
});

test('409 conflicts and stale handoffs never overwrite or retry', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return Response.json({ error: 'Conflict' }, { status: 409 });
  };
  await assert.rejects(publishDigest(client(), 'publish-key', date, fetcher, now), /digest_publish_http_409/);
  assert.equal(calls, 1);
  await assert.rejects(publishDigest(client(raw({ issue_date: '2026-12-08' })), 'publish-key', date, fetcher, now), /handoff_date_mismatch/);
  assert.equal(calls, 1);
});

test('accept all Anchor read result shapes; reject truncation', async () => {
  for (const result of [{ content: raw() }, { text: raw() }, JSON.parse(raw())]) {
    const read = await readHandoff({ call: async () => result });
    assert.deepEqual(JSON.parse(read), JSON.parse(raw()));
  }
  await assert.rejects(readHandoff({ call: async () => ({ content: raw(), truncated: true }) }), /handoff_truncated/);
  const first = ['{', ...Array(1999).fill(' ')].join('\n');
  // Preserve page boundaries; JSON whitespace is insignificant.
  const second = raw().slice(1);
  let page = 0;
  const joined = await readHandoff({ call: async (_name, args) => {
    assert.equal(args.max_lines, 2000);
    assert.equal(args.start_line, page === 0 ? 1 : 2001);
    return page++ === 0
      ? { content: first, truncated: true }
      : { content: second, truncated: false };
  } });
  assert.deepEqual(JSON.parse(joined), JSON.parse(raw()));
});

test('large valid envelope uses compact markdown request', async () => {
  const long = edition + '\n' + '"\\\n'.repeat(30000);
  const input = client(raw({ edition_markdown: long }));
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).includes('/api/')) {
      assert.equal(new Headers(init?.headers).get('content-type'), 'text/markdown');
      assert.equal(init?.body, long);
      return Response.json({ ok: true, status: 'published', date, id, url: 'https://bartek.lol/przeglad/' + date + '/' });
    }
    return new Response('published');
  };
  await publishDigest(input, 'key', date, fetcher, now);
});

test('reject false success and verify failure', async () => {
  const never: typeof fetch = async () => { throw Error('unexpected network call'); };
  await assert.rejects(publishDigest(client(), '  ', date, never, now), /publish_token_missing/);
  const wrongUrl: typeof fetch = async () => Response.json({ ok: true, status: 'published', date, id, url: 'https://example.com/' });
  await assert.rejects(publishDigest(client(), 'key', date, wrongUrl, now), /receipt_invalid/);
  const wrongId: typeof fetch = async () => Response.json({ ok: true, status: 'published', date, url: 'https://bartek.lol/przeglad/' + date + '/' });
  await assert.rejects(publishDigest(client(), 'key', date, wrongId, now), /receipt_invalid/);
  const badReceipt: typeof fetch = async () => Response.json({ ok: true, status: 'pending', date });
  await assert.rejects(publishDigest(client(), 'key', date, badReceipt, now), /receipt_invalid/);
  const fetcher: typeof fetch = async (input) => String(input).includes('/api/')
    ? Response.json({ ok: true, status: 'published', date, id, url: 'https://bartek.lol/przeglad/' + date + '/' })
    : new Response(null, { status: 404 });
  await assert.rejects(publishDigest(client(), 'key', date, fetcher, now), /permalink_http_404/);
});
