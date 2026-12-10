import assert from 'node:assert/strict';
import { grokRejectionDiagnostic, grokResponseState } from '../src/companion/xai-review-diagnostics.ts';
import test from 'node:test';

import { grokReviewRequest, requestGrokReview, requestGrokReviewOnce } from '../src/companion/xai-review-rpc.ts';

const review = {
  model: 'grok-4.7',
  messages: [
    { role: 'system', content: 'Review changed lines. Reply with JSON.' },
    { role: 'user', content: 'Changed code: fix.' },
  ],
  max_tokens: 36_864,
};

test('Grok RPC request uses bounded, structured, stateless Responses', () => {
  const request = grokReviewRequest(review)!;
  assert.equal(request.model, 'grok-4.7');
  assert.equal(request.store, false);
  assert.equal(request.prompt_cache_key, 'kanarek-paid-code-review-v1');
  assert.equal(request.max_output_tokens, 32_768);
  assert.deepEqual(request.reasoning, { effort: 'high' });
  assert.equal((request.text as { format: { type: string } }).format.type, 'json_schema');
  assert.equal(request.tools, undefined);
  assert.equal(grokReviewRequest({ ...review, model: 'other' }), null);
  assert.equal(grokReviewRequest({ ...review, stream: true }), null);
});

test('Grok RPC carries configured model, effort and paid output budget', () => {
  const configured = grokReviewRequest({
    ...review,
    model: 'grok-4.6',
    reasoning: { effort: 'xhigh' },
    max_tokens: 65_536,
  })!;
  assert.equal(configured.model, 'grok-4.6');
  assert.deepEqual(configured.reasoning, { effort: 'xhigh' });
  assert.equal(configured.max_output_tokens, 32_768);
  assert.equal(grokReviewRequest({ ...review, max_tokens: 512 })?.max_output_tokens, 512);
  for (const invalid of ['512', NaN, Infinity, null, 0, -1, 1.5]) {
    assert.equal(grokReviewRequest({ ...review, max_tokens: invalid }), null);
  }
  assert.equal(grokReviewRequest({ ...review, model: 'unknown' }), null);
  assert.deepEqual(grokReviewRequest({ ...review, reasoning: { effort: 'off' } })?.reasoning,
    { effort: 'high' });
});

test('Grok RPC maps completed Responses into Kanarek review', async () => {
  const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://api.x.ai/v1/responses');
    const outbound = JSON.parse(String(init?.body)) as { model: string };
    assert.equal(outbound.model, 'grok-4.7');
    return Response.json({
      status: 'completed',
      model: 'grok-4.7',
      usage: { input_tokens: 123, output_tokens: 45 },
      output: [{ content: [{ type: 'output_text',
        text: '{"summary":"No bugs","findings":[]}' }] }],
    });
  }) as typeof fetch;
  const response = await requestGrokReview(review, 'dummy', fetcher);
  assert.equal(response.status, 200);
  const first = (response.payload.choices as Array<{ message: { content: string } }>)[0];
  assert.equal(first.message.content, '{"summary":"No bugs","findings":[]}');
  assert.equal((response.payload.usage as { prompt_tokens: number }).prompt_tokens, 123);
});

test('Grok RPC hides upstream response bodies and rejects incomplete output', async () => {
  const denied = await requestGrokReview(review, 'dummy',
    (async () => Response.json({ error: { message: 'private upstream details' } },
      { status: 429 })) as typeof fetch);
  assert.equal(denied.status, 429);
  assert.equal(JSON.stringify(denied).includes('private upstream'), false);
  const incomplete = await requestGrokReview(review, 'dummy',
    (async () => Response.json({ status: 'incomplete', output: [] })) as typeof fetch);
  assert.equal(incomplete.status, 502);
  assert.equal((await requestGrokReview(review, '', fetch)).status, 503);
});

test('Grok RPC distinguishes timed-out calls without leaking upstream data', async () => {
  const timedOut = await requestGrokReview(review, 'dummy',
    (async () => { throw new DOMException('deadline exceeded', 'TimeoutError'); }) as typeof fetch);
  assert.equal(timedOut.status, 502);
  assert.equal((timedOut.payload.error as { code: string }).code, 'xai_timeout');
});

test('Grok tool-mode 403 never triggers a second paid submission', async () => {
  const sha = 'a'.repeat(40);
  const scoped = {
    ...review,
    messages: [
      review.messages[0],
      { role: 'user', content: JSON.stringify({
        review_scope: { repository: 'trvny/trvny', head_sha: sha },
        pull_request: { number: 17 }, diff: 'changed line',
      }) },
    ],
  };
  const calls: Record<string, unknown>[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return Promise.resolve(new Response(null, { status: 403 }));
  };
  const result = await requestGrokReview(
    scoped, 'dummy', fetcher, Date.now() + 60_000,
    async () => ({
      read: async (path: string) => path.includes('/files?')
        ? [] : { state: 'open', head: { sha }, changed_files: 0 },
    }),
  );
  assert.equal(result.status, 403);
  assert.equal(result.billed, true);
  assert.equal(calls.length, 1);
  assert.ok(Array.isArray(calls[0].tools));
});

test('Grok does not double-charge or retry an agent result that may be billed', async () => {
  const sha = 'a'.repeat(40);
  const scoped = {
    ...review,
    messages: [review.messages[0], { role: 'user', content: JSON.stringify({
      review_scope: { repository: 'trvny/trvny', head_sha: sha },
      pull_request: { number: 17 },
    }) }],
  };
  let calls = 0;
  const result = await requestGrokReview(
    scoped, 'dummy', (async () => {
      calls++;
      return Response.json({ status: 'incomplete', output: [] });
    }) as typeof fetch, Date.now() + 60_000,
    async () => ({
      read: async (path: string) => path.includes('/files?')
        ? [] : { state: 'open', head: { sha }, changed_files: 0 },
    }),
  );
  assert.equal(result.status, 502);
  assert.equal(calls, 1);
});
 
test('Grok does not fall back after a tool-mode 403 in a later, billed round', async () => {
  const sha = 'a'.repeat(40);
  const scoped = {
    ...review,
    messages: [review.messages[0], { role: 'user', content: JSON.stringify({
      review_scope: { repository: 'trvny/trvny', head_sha: sha },
      pull_request: { number: 17 },
    }) }],
  };
  let calls = 0;
  const result = await requestGrokReview(
    scoped, 'dummy', (async () => {
      calls++;
      if (calls === 1) return Response.json({
        status: 'completed',
        usage: { input_tokens: 10, output_tokens: 5 },
        output: [{ type: 'function_call', name: 'read_pr', call_id: 'c1', arguments: '{}' }],
      });
      return new Response(null, { status: 403 });
    }) as typeof fetch, Date.now() + 60_000,
    async () => ({
      read: async (path: string) => path.includes('/files?')
        ? [] : { state: 'open', head: { sha }, changed_files: 0 },
    }),
  );
  assert.equal(result.status, 403);
  assert.equal(result.billed, true);
  assert.equal(calls, 2);
});

test('Grok agent failures are billed only once xAI was actually called', async () => {
  const sha = 'a'.repeat(40);
  const scoped = {
    ...review,
    messages: [review.messages[0], { role: 'user', content: JSON.stringify({
      review_scope: { repository: 'trvny/trvny', head_sha: sha },
      pull_request: { number: 17 },
    }) }],
  };
  const gateway = async () => ({
    read: async (path: string) => path.includes('/files?')
      ? [] : { state: 'open', head: { sha }, changed_files: 0 },
  });
  const code = (result: { payload: Record<string, unknown> }) =>
    (result.payload.error as { code: string }).code;
  let calls = 0;
  const setup = await requestGrokReview(
    scoped, 'dummy', (async () => { calls++; return new Response(null); }) as typeof fetch,
    Date.now() + 60_000, async () => { throw new Error('github rejected'); },
  );
  assert.equal(code(setup), 'xai_agent_setup_failed');
  const late = await requestGrokReview(
    scoped, 'dummy', (async () => { calls++; return new Response(null); }) as typeof fetch,
    Date.now() + 10_000, gateway,
  );
  assert.equal(code(late), 'agent_setup_deadline');
  assert.equal(calls, 0);
  const first = await requestGrokReview(
    scoped, 'dummy', (async () => new Response(null, { status: 429 })) as typeof fetch,
    Date.now() + 60_000, gateway,
  );
  assert.equal(first.status, 429);
  assert.equal(first.billed, undefined);
});

test('Grok never retries paid agent HTTP 502 or 504', async () => {
  const sha = 'a'.repeat(40);
  const scoped = {
    ...review,
    messages: [review.messages[0], { role: 'user', content: JSON.stringify({
      review_scope: { repository: 'trvny/trvny', head_sha: sha },
      pull_request: { number: 17 },
    }) }],
  };
  for (const status of [502, 504]) {
    let calls = 0;
    const result = await requestGrokReview(
      scoped, 'dummy', (async () => {
        calls++;
        return new Response(null, { status });
      }) as typeof fetch, Date.now() + 60_000,
      async () => ({
        read: async (path: string) => path.includes('/files?')
          ? [] : { state: 'open', head: { sha }, changed_files: 0 },
      }),
    );
    assert.equal(result.status, status);
    assert.equal(calls, 1);
  }
});

test('single paid Grok RPC bypasses tool mode and never retries a rejection', async () => {
  const scoped = { ...review, messages: [review.messages[0], { role: 'user', content: JSON.stringify({
    review_scope: { repository: 'trvny/trvny', head_sha: 'a'.repeat(40) },
    pull_request: { number: 17 }, diff: 'changed line',
  }) }] };
  let calls = 0;
  const result = await requestGrokReviewOnce(scoped, 'dummy', async (_url, init) => {
    calls += 1;
    assert.equal(init?.redirect, 'error');
    assert.equal(JSON.parse(String(init?.body)).tools, undefined);
    return new Response(null, { status: 403 });
  });
  assert.equal(result.status, 403);
  assert.equal(result.billed, true);
  assert.equal(calls, 1);
});

test('Grok diagnostics keep only allowlisted metadata, never upstream message', async () => {
  const privateText = 'private repository contents and sk-secret';
  const diagnostic = await grokRejectionDiagnostic(Response.json({
    error: { code: 'invalid_request_error', param: 'tool_choice',
      message: `tool_choice is unsupported: ${privateText}` },
  }, { status: 400, headers: { 'x-request-id': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } }));
  assert.deepEqual(diagnostic, {
    status: 400, code: 'invalid_request_error', field: 'tool_choice',
    reason: 'unsupported_or_incompatible', requestId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  });
  assert.equal(JSON.stringify(diagnostic).includes(privateText), false);
});

test('Grok diagnostics classify flat upstream errors and quota failures', async () => {
  const flat = await grokRejectionDiagnostic(Response.json({
    code: 'Client specified an invalid argument', error: 'Invalid max_output_tokens',
  }, { status: 400 }));
  assert.equal(flat.field, 'max_output_tokens');
  assert.equal(flat.code, 'Client specified an invalid argument');
  const quota = await grokRejectionDiagnostic(Response.json({
    code: 'resource-exhausted', error: 'Exceeded quota',
  }, { status: 429 }));
  assert.equal(quota.reason, 'billing_or_quota');
  assert.equal(quota.code, 'resource-exhausted');
});


test('Grok diagnostics discard oversized or unrecognized metadata', async () => {
  const privateText = 'private repository contents and sk-secret';
  const unknown = await grokRejectionDiagnostic(Response.json({
    error: { code: privateText, param: privateText, message: privateText },
  }, { status: 403, headers: { 'x-request-id': 'private-text' } }));
  assert.deepEqual(unknown, { status: 403, code: null, field: null, reason: 'unknown', requestId: null });
  const oversized = await grokRejectionDiagnostic(Response.json({
    code: 'invalid-argument', error: `Invalid model: ${'x'.repeat(20_000)}`,
  }, { status: 400 }));
  assert.equal(oversized.reason, 'unknown');
  assert.equal(oversized.code, null);
});


test('Grok diagnostics return promptly even when reading or cancelling stalls', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
    cancel() { cancelled = true; return new Promise<void>(() => { /* Simulate stalled cancellation. */ }); },
  });
  const start = Date.now();
  const result = await grokRejectionDiagnostic(new Response(stream, { status: 429 }));
  assert.equal(result.status, 429);
  assert.equal(result.reason, 'unknown');
  assert.ok(Date.now() - start < 2_000);
  assert.equal(cancelled, true);
});

test('single paid Grok RPC rejects oversized direct context without a submission', async () => {
  let calls = 0;
  const result = await requestGrokReviewOnce({ ...review, messages: [
    { role: 'user', content: '猫'.repeat(30_000) },
  ] }, 'dummy', () => { calls++; return Promise.resolve(Response.json({})); });
  assert.equal(result.status, 413);
  assert.equal((result.payload.error as { code: string }).code, 'xai_context_budget');
  assert.equal(calls, 0);
});

test('Grok tool-mode denial stops even with oversized direct context', async () => {
  let calls = 0;
  const scoped = { ...review, messages: [{ role: 'user', content: JSON.stringify({
    review_scope: { repository: 'trvny/trvny', head_sha: 'a'.repeat(40) },
    pull_request: { number: 17 }, noise: '猫'.repeat(30_000),
  }) }] };
  const result = await requestGrokReview(scoped, 'dummy', () => {
    calls++;
    return Promise.resolve(new Response(null, { status: 403 }));
  }, Date.now() + 60_000, () => Promise.resolve({
    read: (path) => Promise.resolve(path.includes('/files?')
      ? [] : { state: 'open', head: { sha: 'a'.repeat(40) }, changed_files: 0 }),
  }));
  assert.equal(result.status, 403);
  assert.equal(result.billed, true);
  assert.equal(calls, 1);
});

test('Grok records reported usage on an incomplete response', async (context) => {
  const info = context.mock.method(console, 'info', () => {});
  const result = await requestGrokReview(review, 'dummy', () => Promise.resolve(Response.json({
    status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' },
    usage: { input_tokens: 123, output_tokens: 8192, cost_in_usd_ticks: 1000,
      output_tokens_details: { reasoning_tokens: 7000 } },
  })));
  assert.equal(result.status, 502);
  assert.equal(result.billed, true);
  const log = JSON.parse(String(info.mock.calls[0]?.arguments[0]));
  assert.equal(log.responseStatus, 'incomplete');
  assert.equal(log.incompleteReason, 'max_output_tokens');
  assert.equal(log.outputTokens, 8192);
  assert.equal(log.reasoningTokens, 7000);
  assert.equal(log.costInUsdTicks, 1000);
});

test('unreadable successful Grok response carries billed marker', async () => {
  const result = await requestGrokReview(review, 'dummy', () =>
    Promise.resolve(new Response('invalid json', { status: 200 })));
  assert.equal(result.status, 502);
  assert.equal(result.billed, true);
});

test('empty Grok response is billed and never logged as completed', async (context) => {
  const info = context.mock.method(console, 'info', () => {});
  const result = await requestGrokReview(review, 'dummy', () => Promise.resolve(Response.json({
    status: 'completed', model: 'grok-4.7-actual', output: [],
    usage: { input_tokens: 100, output_tokens: 200 },
  })));
  assert.equal(result.status, 502);
  assert.equal(result.billed, true);
  assert.equal(info.mock.calls.length, 1);
  const log = JSON.parse(String(info.mock.calls[0]?.arguments[0]));
  assert.equal(log.kanarekXaiReview, 'empty_response_usage');
  assert.equal(log.model, 'grok-4.7-actual');
  assert.equal(log.outputTokens, 200);
});

test('Grok diagnostics preserve known truncation reasons only', () => {
  for (const reason of ['max_prompt_tokens', 'max_time_limit', 'max_output_tokens']) {
    assert.equal(grokResponseState({ status: 'incomplete', incomplete_details: { reason } }).incompleteReason, reason);
  }
  assert.equal(grokResponseState({ incomplete_details: { reason: 'private upstream text' } }).incompleteReason, null);
});
