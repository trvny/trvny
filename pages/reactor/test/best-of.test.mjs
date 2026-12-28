import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  DEFAULT_MODEL, EDITOR_MODEL, generateEditedShitpost, parseContent,
  isOnBrief, isTrim, parseEditorVerdict, parseDraftForRun, buildMessages, resolveGenerationPlan,
} from '../generate.mjs';

const textDraft = (text) => JSON.stringify({ kind: 'text', text });
const pick = (index, trim = null) => JSON.stringify({ why: 'sharper turn', pick: index, trim: trim && { kind: 'text', text: trim } });
const parse = (content) => parseContent(content, { mode: 'text' });

function routerFake(responses) {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const response = responses[calls.length];
    calls.push({ model: body.model, messages: body.messages, exclude: init.headers['x-kanarek-review-exclude-provider'] || '' });
    if (!response) throw Error('unexpected_call');
    if (response instanceof Error) throw response;
    if (response.status) return new Response('router exhausted', { status: response.status });
    return new Response(JSON.stringify({
      model: response.model || 'm-' + response.provider,
      choices: [{ message: { content: response.content } }],
    }), { headers: { 'x-kanarek-review-provider': response.provider } });
  };
  return { calls, fetchImpl };
}
const author = { provider: 'aihubmix', content: textDraft('first draft') };
const rival = { provider: 'openrouter', content: textDraft('second draft') };
const editor = (content, provider = 'groq') => ({ provider, content });
// Seed order: 'a' presents [author, rival], 'b' the reverse; both are asserted below.
const ordered = ['a', 'b', 'c', 'd', 'e', 'f'];
const run = (fake, options = {}) => generateEditedShitpost({
  endpoint: 'https://example.test', token: 't', messages: [], parse,
  fetchImpl: fake.fetchImpl, sleepImpl: async () => {}, log: () => {}, ...options,
});

test('two distinct authors compete and a third provider picks', async () => {
  const seen = new Set();
  for (const seed of ordered) {
    for (const index of [0, 1]) {
      const fake = routerFake([author, rival, editor(pick(index))]);
      const result = await run(fake, { seed });
      assert.deepEqual(fake.calls.map(({ model }) => model), [DEFAULT_MODEL, DEFAULT_MODEL, EDITOR_MODEL]);
      assert.equal(fake.calls[1].exclude, 'aihubmix');
      assert.deepEqual(fake.calls[2].exclude.split(',').sort(), ['aihubmix', 'openrouter']);
      const winner = result.editorial.candidates[index];
      assert.equal(result.content.text, winner.content.text);
      assert.equal(result.provider, winner.provider);
      assert.equal(result.editorial.pick, index);
      assert.equal(result.editorial.revised, false);
      assert.equal(result.editorial.judge.provider, 'groq');
      seen.add(result.editorial.candidates[0].provider);
    }
  }
  assert.deepEqual([...seen].sort(), ['aihubmix', 'openrouter']);
});

test('the editor may delete words but never rewrite', async () => {
  const long = { ...author, content: textDraft('The cat, frankly, filed a very long complaint.') };
  const longRival = { ...rival, content: textDraft('The cat, frankly, filed a very long complaint.') };
  const trimmed = await run(routerFake([long, longRival, editor(pick(0, 'The cat filed a complaint.'))]));
  assert.equal(trimmed.content.text, 'The cat filed a complaint.');
  assert.equal(trimmed.editorial.revised, true);
  assert.notEqual(trimmed.provider, 'groq');
  const rewritten = await run(routerFake([long, longRival, editor(pick(0, 'A dog filed a complaint.'))]));
  assert.equal(rewritten.content.text, 'The cat, frankly, filed a very long complaint.');
  assert.equal(rewritten.editorial.revised, false);
  assert.equal(isTrim({ kind: 'text', text: '猫提交了一份很长的投诉。' }, { kind: 'text', text: '猫提交了投诉。' }), true);
  assert.equal(isTrim({ kind: 'text', text: 'The cat sat on the mat.' }, { kind: 'text', text: 'The cat ate.' }), false);
  const trims = (from, to) => isTrim({ kind: 'text', text: from }, { kind: 'text', text: to });
  assert.equal(trims('The cat ate fish today.', 'The cat ate fish 💣'), false);
  assert.equal(trims("I can't go there.", 'I can go there.'), false);
  assert.equal(trims("The cat's toy.", 'The cat toy.'), false);
  assert.equal(trims('one two\nthree four\nfive six', 'one\ntwo three\nfive six'), false);
  assert.equal(trims('one two\nthree four\nfive six', 'one\nthree four\nfive six'), true);
  assert.equal(trims('one two\nthree four\nfive six', 'one two\nfive six'), true);
  assert.equal(isTrim({ kind: 'text', text: 'same' }, { kind: 'text', text: 'same!' }), false);
});

test('educational editing prioritizes fact fidelity and cannot trim the factual anchor', async () => {
  const text = 'Venus takes 243 Earth days to spin once. My alarm clock resigned.';
  const first = { ...author, content: textDraft(text) };
  const second = { ...rival, content: textDraft(text) };
  const fake = routerFake([first, second, editor(pick(0, 'My alarm clock resigned.'))]);
  const logs = [];
  const result = await run(fake, { educational: true, log: (line) => logs.push(line) });
  assert.equal(result.content.text, text);
  assert.ok(logs.includes('reactor_duet:picked'));
  assert.ok(!logs.includes('reactor_duet:picked_trimmed'));
  assert.equal(result.editorial.revised, false);
  assert.match(fake.calls[2].messages[0].content, /Prioritize fidelity/);
});

test('failed second author publishes the first without an editor', async () => {
  for (const response of [
    { status: 429 },
    { ...rival, content: 'bad json' },
    { ...rival, provider: 'aihubmix' },
    { ...rival, provider: 'unknown' },
  ]) {
    const fake = routerFake([author, response]);
    const result = await run(fake);
    assert.equal(result.content.text, 'first draft');
    assert.equal(result.editorial.candidates.length, 1);
    assert.equal(fake.calls.length, 2);
  }
});

test('unusable editor falls back to the first author', async () => {
  for (const response of [
    editor('invalid json'), editor(pick(2)), editor('null'), editor(pick(0), 'openrouter'),
    editor(pick(0), 'unknown'), { status: 429 },
  ]) {
    for (const seed of ordered) {
      const result = await run(routerFake([author, rival, response]), { seed });
      assert.equal(result.content.text, 'first draft');
      assert.equal(result.provider, 'aihubmix');
      assert.equal(result.editorial.judge, null);
      assert.equal(result.editorial.candidates.length, 2);
    }
  }
});

test('unknown author identity skips optional editor', async () => {
  const fake = routerFake([{ ...author, provider: 'unknown' }]);
  assert.equal((await run(fake)).content.text, 'first draft');
  assert.equal(fake.calls.length, 1);
});

test('invalid author consumes second stage for rescue, never invokes editor', async () => {
  const fake = routerFake([{ ...author, content: 'bad json' }, editor(textDraft('rescue'))]);
  const result = await run(fake);
  assert.equal(result.content.text, 'rescue');
  assert.deepEqual(fake.calls.map(({ model, exclude }) => [model, exclude]), [
    [DEFAULT_MODEL, ''], [DEFAULT_MODEL, 'aihubmix'],
  ]);
  assert.equal(result.editorial.candidates.length, 1);
});

test('no valid author preserves router error for Bacon fallback', async () => {
  const fake = routerFake([{ status: 429 }]);
  await assert.rejects(run(fake), /router_failed:429:/);
  assert.equal(fake.calls.length, 1);
});

test('scheduled limerick author and editor receive the same form and source context', async () => {
  const { mode, form } = Array.from({ length: 20 }, (_, i) =>
    resolveGenerationPlan('auto', 'seed', String(i + 1))).find((plan) => plan.form === 'limerick');
  assert.equal(form, 'limerick');
  const parse = (raw) => parseContent(raw, { mode, form });
  const body = 'A cat found a chair\nThe chair filed a prayer\nA clerk with a pen\nDeclared it a hen\nAnd taxed the remaining air';
  const messages = buildMessages('# style', 'local headline', 'seed', mode, null, { form });
  const fake = routerFake([{ ...author, content: textDraft(body) }, { ...rival, content: textDraft(body) }, editor(pick(0, 'A cat'))]);
  const result = await run(fake, { messages, parse, form });
  assert.match(fake.calls[0].messages[0].content, /AABBA/);
  assert.match(fake.calls[2].messages[0].content, /AABBA/);
  assert.match(fake.calls[2].messages[1].content, /local headline/);
  assert.equal(result.content.text, body);
  assert.equal(result.editorial.revised, false);
});

test('editor cannot change meme template or output kind', () => {
  const drafts = [{ content: { kind: 'meme', template: 'bad', top_text: 'a b', bottom_text: 'c' } }];
  const parse = (raw) => parseContent(raw, { mode: 'meme' });
  const verdict = (trim) => parseEditorVerdict(JSON.stringify({ pick: 0, trim }), drafts, parse);
  assert.equal(verdict({ kind: 'meme', template: 'rollsafe', top_text: 'a', bottom_text: 'c' }).trim, null);
  assert.equal(verdict({ kind: 'text', text: 'a' }).trim, null);
  assert.equal(verdict({ kind: 'meme', template: 'bad', top_text: 'a', bottom_text: 'c' }).trim.top_text, 'a');
});

test('invalid rescue preserves the original content failure, but auth errors propagate', async () => {
  const parse = (raw) => parseDraftForRun(raw, { mode: 'meme', form: 'meme', seed: 'test' });
  const invalid = { ...author, content: textDraft('wrong kind') };
  const brokenMeme = editor(JSON.stringify({ kind: 'meme', template: 'nonexistent', top_text: 'a', bottom_text: 'b' }));
  await assert.rejects(run(routerFake([invalid, brokenMeme]), { parse }), /content_unexpected_kind/);
  await assert.rejects(run(routerFake([invalid, { status: 401 }]), { parse }), /router_failed:401:/);
});

test('a readable meme on a fresh template beats an off-brief one without an editor call', async () => {
  const parse = (raw) => parseDraftForRun(raw, { mode: 'meme', form: 'meme', seed: 'test' });
  const meme = (change) => JSON.stringify({ kind: 'meme', template: 'bad', top_text: 'a', bottom_text: 'b', ...change });
  const good = { ...rival, content: meme({ top_text: 'good' }) };
  for (const change of [{ template: 'rollsafe' }, { top_text: 'x'.repeat(61) }]) {
    const fake = routerFake([{ ...author, content: meme(change) }, good]);
    const result = await run(fake, { parse, blockedTemplates: ['rollsafe'] });
    assert.equal(result.content.top_text, 'good');
    assert.equal(result.provider, 'openrouter');
    assert.equal(fake.calls.length, 2);
  }
  // A cut punchline is off brief even when the fitted caption is short.
  const hooked = (raw, hooks) => parseDraftForRun(raw, { ...hooks, mode: 'meme', form: 'meme', seed: 'test' });
  const cut = await run(routerFake([{ ...author, content: meme({ top_text: '猫'.repeat(40) }) }, good]), { parse: hooked });
  assert.equal(cut.content.top_text, 'good');
  const ru = { code: 'ru' };
  assert.equal(isOnBrief(parse(meme({ top_text: 'ж'.repeat(28) })), [], ru), true);
  assert.equal(isOnBrief(parse(meme({ top_text: 'ж'.repeat(29) })), [], ru), false);
  const padded = parseEditorVerdict(JSON.stringify({ pick: 0, trim: JSON.parse(meme({ top_text: 'a' + '%'.repeat(150) })) }),
    [{ content: parse(meme({ top_text: 'a b' })) }], hooked);
  assert.equal(padded.trim, null);
  // Both off brief: still a post, not the Bacon fallback.
  const worn = meme({ template: 'rollsafe' });
  const result = await run(routerFake([{ ...author, content: worn }, { ...rival, content: worn }, editor(pick(1))]),
    { parse, blockedTemplates: ['rollsafe'] });
  assert.equal(result.content.template, 'rollsafe');
  assert.equal(isOnBrief({ kind: 'text', text: 'x'.repeat(400) }, ['rollsafe']), true);
});

test('truncated title normalization is idempotent', () => {
  const parse = (raw) => parseDraftForRun(raw, { mode: 'meme', form: 'meme', seed: 'test' });
  const original = parse(JSON.stringify({ kind: 'meme', template: 'bad', top_text: 'a', bottom_text: 'b', title: 'x'.repeat(119) + ' more' }));
  assert.equal(original.title, 'x'.repeat(119));
  assert.deepEqual(parse(JSON.stringify(original)), original);
});
