import assert from 'node:assert/strict';
import test from 'node:test';
import { GROK_PAID_MODEL, GROK_REVIEW_SCHEMA } from '../../core/xai-review.ts';
import { probeRequest, runXaiProbe } from '../scripts/xai-probe.ts';

test('xAI probe stages add only one feature at a time', () => {
  assert.deepEqual(probeRequest('models'), { path: '/models', body: undefined });
  const plain = probeRequest('text').body;
  assert.ok(plain);
  assert.equal(plain.store, false);
  assert.deepEqual(plain.reasoning, { effort: 'low' });
  assert.equal(plain.max_output_tokens, 1024);
  assert.equal('text' in plain, false);
  assert.equal('tools' in plain, false);
});

test('structured probes require the actual strict schemas', () => {
  const json = probeRequest('json').body;
  const review = probeRequest('review').body;
  assert.ok(json && review);
  assert.deepEqual(json.text?.format, { name: 'probe', type: 'json_schema', strict: true,
    schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } } });
  assert.deepEqual(review.text?.format, { name: 'kanarek_code_review', type: 'json_schema',
    strict: true, schema: GROK_REVIEW_SCHEMA });
  assert.equal(review.max_output_tokens, 2048);
  assert.equal('tools' in review, false);
});

test('missing probe key prevents network access', async () => {
  const result = await runXaiProbe('text', '', () => Promise.reject(new Error('unexpected network')));
  assert.deepEqual(result, { stage: 'text', ok: false, reason: 'key_missing' });
});

function answer(text: string, serverTools = 0, status = 'completed') {
  return {
    status,
    output: [{ content: [{ type: 'output_text', text }] }],
    usage: { num_server_side_tools_used: serverTools },
  };
}

function reply(payload: unknown): typeof fetch {
  return () => Promise.resolve(Response.json(payload));
}

test('probe measures usage even when otherwise valid output is incomplete; never retries', async () => {
  const requests: { url: RequestInfo | URL; init?: RequestInit }[] = [];
  const result = await runXaiProbe('text', ' test-key ', (url, init) => {
    requests.push({ url, init });
    return Promise.resolve(Response.json({ ...answer('OK', 0, 'incomplete'),
      incomplete_details: { reason: 'max_output_tokens' },
      usage: { input_tokens: 32, output_tokens: 1024, num_server_side_tools_used: 0,
        output_tokens_details: { reasoning_tokens: 1000 }, cost_in_usd_ticks: 1000 } }));
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.x.ai/v1/responses');
  assert.equal(requests[0].init?.redirect, 'error');
  assert.equal(new Headers(requests[0].init?.headers).get('authorization'), 'Bearer test-key');
  assert.equal(result.ok, false);
  assert.equal(result.responseStatus, 'incomplete');
  assert.equal(result.incompleteReason, 'max_output_tokens');
  assert.equal(result.usage?.reasoningTokens, 1000);
  assert.equal(result.usage?.costInUsdTicks, 1000);
});

test('model, text and JSON positive and negative gates', async () => {
  assert.equal((await runXaiProbe('models', 'test-key', reply({ data: [{ id: GROK_PAID_MODEL }] }))).ok, true);
  assert.equal((await runXaiProbe('models', 'test-key', reply({ data: [] }))).ok, false);
  assert.equal((await runXaiProbe('text', 'test-key', reply(answer('OK')))).ok, true);
  assert.equal((await runXaiProbe('text', 'test-key', reply(answer('not OK')))).ok, false);
  assert.equal((await runXaiProbe('json', 'test-key', reply(answer('{"ok":true}')))).ok, true);
  assert.equal((await runXaiProbe('json', 'test-key', reply(answer('{"ok":true,"extra":1}')))).ok, false);
});

const finding = {
  severity: 'high', path: 'math.js', line: 2, existing_code: 'return n - 1;',
  title: 'Wrong operator', body: 'Subtracts instead of adding.',
};
const review = JSON.stringify({ summary: '', findings: [finding] });

test('probe detects the known fixture and rejects hidden server tool use', async () => {
  assert.equal((await runXaiProbe('review', 'test-key', reply(answer(review)))).ok, true);
  assert.equal((await runXaiProbe('review', 'test-key', reply(answer(review, 1)))).ok, false);
  assert.equal((await runXaiProbe('review', 'test-key', reply({ ...answer(review), usage: {} }))).ok, false);
});

test('probe rejects wrong, missing, duplicate and malformed review findings', async () => {
  for (const findings of [[], [finding, finding], [{ ...finding, line: 3 }],
    [{ path: finding.path, line: finding.line, existing_code: finding.existing_code }]]) {
    const text = JSON.stringify({ summary: '', findings });
    assert.equal((await runXaiProbe('review', 'test-key', reply(answer(text)))).ok, false);
  }
});
