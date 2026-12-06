import assert from 'node:assert/strict';
import test from 'node:test';
import { probeRequest, runXaiProbe } from '../scripts/xai-probe.ts';

test('xAI probe stages add only one feature at a time', () => {
  assert.deepEqual(probeRequest('models'), { path: '/models', body: undefined });
  const plain = probeRequest('text').body!;
  assert.equal(plain.store, false);
  assert.deepEqual(plain.reasoning, { effort: 'low' });
  assert.equal(plain.max_output_tokens, 1024);
  assert.equal('text' in plain, false);
  assert.equal('tools' in plain, false);
  const json = probeRequest('json').body!;
  const review = probeRequest('review').body!;
  assert.equal(json.text?.format.name, 'probe');
  assert.equal(review.text?.format.name, 'kanarek_code_review');
  assert.equal(review.max_output_tokens, 2048);
  assert.equal('tools' in review, false);
});

test('missing probe key prevents network access', async () => {
  const result = await runXaiProbe('text', '', async () => { throw new Error('unexpected network'); });
  assert.deepEqual(result, { stage: 'text', ok: false, reason: 'key_missing' });
});

test('probe measures usage even when output is incomplete; never retries', async () => {
  let calls = 0;
  const result = await runXaiProbe('text', 'test-key', async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.x.ai/v1/responses');
    assert.equal(init?.redirect, 'error');
    return Response.json({ status: 'incomplete', usage: { input_tokens: 32, output_tokens: 1024,
      output_tokens_details: { reasoning_tokens: 1000 }, cost_in_usd_ticks: 1000 } });
  });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.usage?.reasoningTokens, 1000);
  assert.equal(result.usage?.costInUsdTicks, 1000);
});

test('probe detects the known fixture and rejects hidden server tool use', async () => {
  const output = [{ content: [{ type: 'output_text', text: JSON.stringify({
    summary: '', findings: [{ path: 'math.js', line: 2, existing_code: 'return n - 1;' }],
  }) }] }];
  const fetcher = (serverTools: number) => async () => Response.json({
    status: 'completed', output, usage: { num_server_side_tools_used: serverTools },
  });
  assert.equal((await runXaiProbe('review', 'test-key', fetcher(0))).ok, true);
  assert.equal((await runXaiProbe('review', 'test-key', fetcher(1))).ok, false);
});
