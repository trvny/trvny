import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedIssueDate, parseHandoff, publishDigest, readHandoff } from './publish-digest.ts';

const now = new Date('2026-12-10T00:37:00Z');
const date = '2026-12-09';
const id = 'a1a1f12b-4f21-7063-9a00-1151b376a37f';
const meta = { date, title: 'CoCzyDziennik', description: 'Summary' };
const magazine = { sections: [{ kind: 'news', title: 'News', cards: [{ title: 'Story', body: 'Context' }] }] };
const edition = 'coczydziennik-v2\n' + JSON.stringify({ ...meta, magazine }) + '\n---\n## Overview\nText';
function raw(changes = {}) {
  return JSON.stringify({
    version: 1, status: 'ready', issue_date: date, completed_at: '2026-12-09T20:45:00Z',
    edition_markdown: edition, ...changes,
  });
}
function client(content = raw()) {
  return {
    call(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'read_file');
      assert.equal(args.file_id, 'a1a1f12b-4f21-7063-9a00-1151b376a37f');
      return Promise.resolve({ content });
    },
  };
}

void test('previous Warsaw calendar day, including summer and year rollover', function () {
  assert.equal(expectedIssueDate(now), date);
  assert.equal(expectedIssueDate(new Date('2026-07-06T23:37:00Z')), '2026-07-06');
  assert.equal(expectedIssueDate(new Date('2026-12-31T23:37:00Z')), '2026-12-31');
});

void test('v2 keeps magazine and markdown intact', function () {
  assert.deepEqual(parseHandoff(raw(), date, now), {
    format: 'v2', payload: { ...meta, magazine, markdown: '## Overview\nText' },
  });
});

void test('magazine-only v2 needs no duplicate Markdown', function () {
  const pure = 'coczydziennik-v2\n' + JSON.stringify({ ...meta, magazine }) + '\n---';
  for (const suffix of ['', '\n', '\n  ']) {
    const parsed = parseHandoff(raw({ edition_markdown: pure + suffix }), date, now);
    assert.equal(parsed.format, 'v2');
    assert.deepEqual(parsed.payload.magazine, magazine);
    assert.equal(Object.hasOwn(parsed.payload, 'markdown'), false);
  }
  const v1 = 'coczydziennik-v1\n' + JSON.stringify(meta) + '\n---';
  assert.throws(function () { return parseHandoff(raw({ edition_markdown: v1 }), date, now); }, /markdown_invalid/);
  const empty = 'coczydziennik-v2\n' + JSON.stringify({ ...meta, magazine: {} }) + '\n---';
  assert.throws(function () { return parseHandoff(raw({ edition_markdown: empty }), date, now); }, /markdown_invalid/);
});

void test('legacy front matter converts to API JSON without fabricated media', function () {
  const legacy = '---\ntitle: "CoCzyDziennik"\ndescription: "Summary"\ndate: ' + date + '\ndraft: false\n---\nText';
  assert.deepEqual(parseHandoff(raw({ edition_markdown: legacy }), date, now), {
    format: 'frontmatter', payload: { ...meta, markdown: 'Text' },
  });
  assert.throws(function () { return parseHandoff(raw({ edition_markdown: legacy.replace('draft: false', 'draft: true') }), date, now); }, /draft_not_publishable/);
});

void test('Mistral inline magazine converts to v2 and preserves known car facts', function () {
  const values = ['2025', '11 290 km', 'Hybryda plug-in, 217 KM', 'Skrzynia automatyczna'];
  const carMagazine = { sections: [{ kind: 'cars', title: 'Cars', cards: [{ title: 'Car', facts: values }] }] };
  const front = '---\ntitle: "CoCzyDziennik"\ndescription: "Summary"\ndate: "' + date +
    '"\ndraft: false\nmagazine: ' + JSON.stringify(carMagazine) + '\n---\nText';
  const parsed = parseHandoff(raw({ edition_markdown: front }), date, now);
  assert.deepEqual(parsed, {
    format: 'v2',
    payload: { ...meta, markdown: 'Text', magazine: { sections: [{ kind: 'cars', title: 'Cars', cards: [{
      title: 'Car', facts: [
        { label: 'Rok', value: values[0] }, { label: 'Przebieg', value: values[1] },
        { label: 'Napęd / moc', value: values[2] }, { label: 'Skrzynia / zasięg', value: values[3] },
      ],
    }] }] } },
  });
  const unrelated = front.replace(JSON.stringify(carMagazine), JSON.stringify({ sections: [{ kind: 'news', title: 'News', cards: [{ title: 'Card', facts: values }] }] }));
  assert.deepEqual(parseHandoff(raw({ edition_markdown: unrelated }), date, now).payload.magazine,
    { sections: [{ kind: 'news', title: 'News', cards: [{ title: 'Card', facts: values }] }] });
  for (const ambiguous of [
    values.slice(0, 3),
    ['2025', 'Zasięg 500 km', values[2], values[3]],
    ['2025', '1 2 3 km', values[2], values[3]],
    ['2025', '12 34 km', values[2], values[3]],
    ['2025', values[1], values[2], 'Automatyczne światła'],
    ['2025', values[1], 'Przegląd co 100 KM', values[3]],
  ]) {
    const input = { sections: [{ kind: 'cars', title: 'Cars', cards: [{ title: 'Car', facts: ambiguous }] }] };
    const unrecognized = front.replace(JSON.stringify(carMagazine), JSON.stringify(input));
    assert.deepEqual(parseHandoff(raw({ edition_markdown: unrecognized }), date, now).payload.magazine, input);
  }
  assert.throws(function () { return parseHandoff(raw({ edition_markdown: front.replace(JSON.stringify(carMagazine), '[]') }), date, now); }, /magazine_invalid/);
});

void test('reject stale, incomplete, mismatched and future handoffs', function () {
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
  ] as const) assert.throws(function () { return parseHandoff(raw(changes), date, now); }, { message: 'digest_' + code });
  assert.throws(function () { return parseHandoff(raw(), '2026-12-11', now); }, /expected_date_invalid/);
});

void test('publish authenticated JSON, validate receipt, verify permalink without token', async function () {
  const calls: string[] = [];
  const url = 'https://bartek.lol/przeglad/' + date + '/';
  const fetcher: typeof fetch = function (input, init) {
    calls.push(String(input));
    assert.equal(init?.redirect, 'manual');
    if (calls.length === 1) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer publish-key');
      assert.equal(JSON.parse(String(init?.body)).date, date);
      assert.deepEqual(JSON.parse(String(init?.body)).magazine, magazine);
      return Promise.resolve(Response.json({ ok: true, status: 'published', date, url, id }, { status: 201 }));
    }
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return Promise.resolve(new Response('published'));
  };
  assert.deepEqual(await publishDigest(client(), ' publish-key\n', date, fetcher, now), { date, format: 'v2', url });
  assert.deepEqual(calls, ['https://bartek.lol/api/przeglad/publish', url]);
});

void test('409 conflicts and stale handoffs never overwrite or retry', async function () {
  let calls = 0;
  const fetcher: typeof fetch = function () {
    calls++;
    return Promise.resolve(Response.json({ error: 'Conflict' }, { status: 409 }));
  };
  await assert.rejects(publishDigest(client(), 'publish-key', date, fetcher, now), /digest_publish_http_409/);
  assert.equal(calls, 1);
  await assert.rejects(publishDigest(client(raw({ issue_date: '2026-12-08' })), 'publish-key', date, fetcher, now), /handoff_date_mismatch/);
  assert.equal(calls, 1);
});

void test('accept all Anchor read result shapes; reject truncation', async function () {
  for (const result of [{ content: raw() }, { text: raw() }, JSON.parse(raw())]) {
    const read = await readHandoff({ call() { return Promise.resolve(result); } });
    assert.deepEqual(JSON.parse(read), JSON.parse(raw()));
  }
  await assert.rejects(readHandoff({ call() { return Promise.resolve({ content: raw(), truncated: true }); } }), /handoff_truncated/);
  const first = ['{', ...Array(1999).fill(' ')].join('\n');
  // Preserve page boundaries; JSON whitespace is insignificant.
  const second = raw().slice(1);
  let page = 0;
  const joined = await readHandoff({ call(_name, args) {
    assert.equal(args.max_lines, 2000);
    assert.equal(args.start_line, page === 0 ? 1 : 2001);
    return Promise.resolve(page++ === 0
      ? { content: first, truncated: true }
      : { content: second, truncated: false });
  } });
  await assert.rejects(readHandoff({ call() {
    return Promise.resolve({ edition_markdown: 'x'.repeat(800000) });
  } }), /handoff_too_large/);
  assert.deepEqual(JSON.parse(joined), JSON.parse(raw()));
});

void test('large valid envelope uses compact markdown request', async function () {
  const long = edition + '\n' + '"\\\n'.repeat(30000);
  const input = client(raw({ edition_markdown: long }));
  const fetcher: typeof fetch = function (url, init) {
    if (String(url).includes('/api/')) {
      assert.equal(new Headers(init?.headers).get('content-type'), 'text/markdown');
      assert.equal(init?.body, long);
      return Promise.resolve(Response.json({ ok: true, status: 'published', date, id, url: 'https://bartek.lol/przeglad/' + date + '/' }));
    }
    return Promise.resolve(new Response('published'));
  };
  await publishDigest(input, 'key', date, fetcher, now);
});

void test('reject false success and verify failure', async function () {
  const never: typeof fetch = function () { return Promise.reject(Error('unexpected network call')); };
  await assert.rejects(publishDigest(client(), '  ', date, never, now), /publish_token_missing/);
  const wrongUrl: typeof fetch = function () { return Promise.resolve(Response.json({ ok: true, status: 'published', date, id, url: 'https://example.com/' })); };
  await assert.rejects(publishDigest(client(), 'key', date, wrongUrl, now), /receipt_invalid/);
  const wrongId: typeof fetch = function () { return Promise.resolve(Response.json({ ok: true, status: 'published', date, url: 'https://bartek.lol/przeglad/' + date + '/' })); };
  await assert.rejects(publishDigest(client(), 'key', date, wrongId, now), /receipt_invalid/);
  const badReceipt: typeof fetch = function () { return Promise.resolve(Response.json({ ok: true, status: 'pending', date })); };
  await assert.rejects(publishDigest(client(), 'key', date, badReceipt, now), /receipt_invalid/);
  const fetcher: typeof fetch = function (input) {
    return Promise.resolve(String(input).includes('/api/')
      ? Response.json({ ok: true, status: 'published', date, id, url: 'https://bartek.lol/przeglad/' + date + '/' })
      : new Response(null, { status: 404 }));
  };
  await assert.rejects(publishDigest(client(), 'key', date, fetcher, now), /permalink_http_404/);
});
