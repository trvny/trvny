import assert from 'node:assert/strict';
import test from 'node:test';
import { agenticReviewTarget, runGrokAgentSession, requestAgenticGrokReview } from '../src/companion/xai-review-agent.ts';
import { GROK_SESSION_OUTPUT_TOKENS, GROK_TOOL_OUTPUT_TOKENS, GROK_OUTPUT_TOKENS, GROK_REQUEST_BYTES, GROK_SESSION_BYTES, GROK_TOOL_BYTES, fitToolPage, fitTextPage, jsonBytes, completePatch, compactToolOutput, DiffCoverage } from '../src/companion/xai-review-context.ts';

const sha = 'a'.repeat(40);
const scope = { messages: [{ role: 'system', content: 'Review' }, {
  role: 'user', content: JSON.stringify({ review_scope: { repository: 'trvny/trvny', head_sha: sha },
    pull_request: { number: 17 } }),
}] };

test('agent mode requires an explicit valid repository and immutable head', () => {
  assert.deepEqual(agenticReviewTarget(scope), { repository: 'trvny/trvny', number: 17, headSha: sha });
  assert.equal(agenticReviewTarget({ messages: [{ role: 'user', content: '{}' }] }), null);
  assert.equal(agenticReviewTarget({ messages: [{ role: 'user', content: JSON.stringify({
    review_scope: { repository: 'other/private', head_sha: sha }, pull_request: { number: 17 },
  }) }] }), null);
});

test('Grok asks for source, receives evidence and returns structured findings', async () => {
  const requests: Record<string, unknown>[] = [];
  const calls: string[] = [];
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push(request);
    if (requests.length === 1) return Response.json({
      status: 'completed', usage: { input_tokens: 100, output_tokens: 20 },
      output: [{ type: 'reasoning', encrypted_content: 'opaque' },
        { type: 'function_call', name: 'read_diff', call_id: 'c1',
          arguments: '{"path":"src/a.ts"}' }],
    });
    return Response.json({
      status: 'completed', usage: { input_tokens: 160, output_tokens: 60 },
      output: [{ type: 'message', role: 'assistant', content: [{
        type: 'output_text', text: '{"summary":"无问题","findings":[]}',
      }] }],
    });
  }) as typeof fetch;
  const result = await runGrokAgentSession({ model: 'grok-4.7', max_output_tokens: 32768,
    reasoning: { effort: 'high' } }, { repository: 'trvny/trvny', number: 17, headSha: sha },
  fetcher, async (name) => { calls.push(name); return { patch: '@@ -1 +1 @@\n-a\n+b' }; },
  'test-key', Date.now() + 30_000, [{ path: 'src/a.ts' }]);
  assert.equal(result.status, 200);
  assert.deepEqual(calls, ['read_diff']);
  assert.equal(requests[0].tool_choice, 'required');
  const initialTools = requests[0].tools as Array<{ type: string }>;
  assert.ok(initialTools.length > 0);
  assert.ok(initialTools.every((tool) => tool.type === 'function'));
  assert.equal(requests[0].store, false);
  assert.equal(requests[1].prompt_cache_key, requests[0].prompt_cache_key);
  const history = requests[1].input as Array<Record<string, unknown>>;
  assert.equal(history.some((part) => part.type === 'reasoning' && part.encrypted_content === 'opaque'), true);
  assert.equal(history.some((part) => part.type === 'function_call_output' && part.call_id === 'c1' &&
    String(part.output).includes('@@ -1 +1 @@')), true);
  const parsed = JSON.parse((result.payload.choices as Array<{ message: { content: string } }>)[0].message.content);
  assert.deepEqual(parsed, { summary: '无问题', findings: [] });
});

test('agentic reviews reject stale or closed PRs before any model calls', async () => {
  const sha = 'a'.repeat(40);
  const target = { repository: 'trvny/trvny', number: 17, headSha: sha };
  let modelCalls = 0;
  const fetcher = (async () => { modelCalls++; return Response.json({}); }) as typeof fetch;
  const stale = await requestAgenticGrokReview({ model: 'grok-4.7' }, target, 'dummy', {
    read: async () => ({ state: 'closed', head: { sha } }),
  }, fetcher, Date.now() + 30_000);
  assert.equal(stale.status, 409);
  assert.equal(modelCalls, 0);
});

test('paid Grok caps tool iterations and forces a final answer', async () => {
  const requests: Array<Record<string, unknown>> = [];
  let toolsCalled = 0;
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push(body);
    if ('tools' in body) {
      return Response.json({
        status: 'completed',
        usage: { input_tokens: 100, output_tokens: 20 },
        output: [{ type: 'function_call', name: 'read_pr', call_id: 'c' + requests.length,
          arguments: '{}' }],
      });
    }
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 150, output_tokens: 40 },
      output: [{ type: 'message', role: 'assistant', content: [{
        type: 'output_text', text: '{"summary":"无问题","findings":[]}',
      }] }],
    });
  }) as typeof fetch;
  const result = await runGrokAgentSession({ model: 'grok-4.7', max_output_tokens: 32768,
    reasoning: { effort: 'high' } }, { repository: 'trvny/trvny', number: 17, headSha: sha },
  fetcher, async () => { toolsCalled++; return { title: 'PR' }; },
  'test-key', Date.now() + 30_000, [{ path: 'src/a.ts' }]);

  assert.equal(result.status, 200);
  assert.equal(requests.length, 5);
  assert.equal(toolsCalled, 1);
  const reserved = requests.map((body) => Number(body.max_output_tokens));
  assert.ok(reserved.slice(0, -1).every((limit) => limit === GROK_TOOL_OUTPUT_TOKENS));
  assert.equal(reserved.at(-1), GROK_OUTPUT_TOKENS);
  assert.equal(reserved.reduce((sum, limit) => sum + limit, 0), GROK_SESSION_OUTPUT_TOKENS);
  const lastHistory = requests.at(-1)?.input as Array<{ type?: string; output?: string }>;
  assert.ok(lastHistory.some((entry) => entry.type === 'function_call_output' && entry.output?.includes('already_returned')));
  assert.equal(requests[0]?.tool_choice, 'required');
  assert.ok(!('tool_choice' in requests[requests.length - 1]));
  assert.ok(!('tools' in requests[requests.length - 1]));
  const finalRequest = requests[requests.length - 1] as { text?: { format?: { type?: string } } };
  assert.equal(finalRequest.text?.format?.type, 'json_schema');
  const parsed = JSON.parse((result.payload.choices as Array<{ message: { content: string } }>)[0].message.content);
  assert.deepEqual(parsed, { summary: '无问题', findings: [] });
});

test('Grok stops tool execution at budget and does not certify a clean review', async () => {
  const requests: Array<Record<string, unknown>> = [];
  let executed = 0;
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push(body);
    if (!('tools' in body)) {
      return Response.json({ status: 'completed',
        usage: { input_tokens: 40, output_tokens: 20 },
        output: [{ type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: '{"summary":"","findings":[]}' }] }],
      });
    }
    return Response.json({ status: 'completed',
      usage: { input_tokens: 100, output_tokens: 40 },
      output: Array.from({ length: 19 }, (_, i) => ({
        type: 'function_call', name: 'read_pr', call_id: 'call' + i, arguments: '{}',
      })) });
  }) as typeof fetch;

  const result = await runGrokAgentSession({ model: 'grok-4.7', max_output_tokens: 8192 },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    fetcher, async () => { executed++; return {}; },
    'test-key', Date.now() + 30_000, [{ path: 'src/a.ts' }]);

  assert.equal(result.status, 413);
  assert.equal(result.billed, true);
  assert.equal(requests.length, 2);
  assert.equal(executed, 0);
  assert.equal(requests[0]?.parallel_tool_calls, false);
  assert.ok(!('tool_choice' in requests[1]));
  assert.ok(!('tools' in requests[1]));
});

test('Grok never executes unexpected tool calls on the terminal round', async () => {
  let requests = 0;
  let executed = 0;
  const fetcher: typeof fetch = () => {
    requests++;
    return Promise.resolve(Response.json({
      status: 'completed', usage: { input_tokens: 100, output_tokens: 40 },
      output: Array.from({ length: 19 }, (_, i) => ({
        type: 'function_call', name: 'read_pr', call_id: `call${i}`, arguments: '{}',
      })),
    }));
  };
  const result = await runGrokAgentSession({ model: 'grok-4.7', max_output_tokens: 8192 },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    fetcher, () => { executed++; return Promise.resolve({}); },
    'test-key', Date.now() + 30_000, []);
  assert.equal(result.status, 502);
  assert.equal(result.billed, true);
  assert.equal(requests, 2);
  assert.equal(executed, 0);
});

test('tool pages preserve UTF-8 and JSON boundaries and advance the actual offset', () => {
  const patch = '猫"\\\n'.repeat(10_000);
  const page = fitToolPage(patch.length, (count) => ({
    patch: patch.slice(0, count), next_offset: count,
  }));
  assert.ok('patch' in page);
  assert.ok(page.next_offset > 0 && page.next_offset < patch.length);
  assert.equal(page.patch, patch.slice(0, page.next_offset));
  assert.ok(jsonBytes(JSON.stringify(page)) <= GROK_TOOL_BYTES);
});

test('oversized initial Grok context is rejected before inference', async () => {
  let calls = 0;
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    () => { calls++; return Promise.resolve(Response.json({})); }, () => Promise.resolve({}),
    'test-key', Date.now() + 30_000, '猫'.repeat(30_000));
  assert.equal(result.status, 413);
  assert.ok(!result.billed);
  assert.equal(calls, 0);
});

test('Grok never drops replay items or submits an oversized subsequent request', async () => {
  let calls = 0;
  function fetcher(): Promise<Response> {
    calls++;
    return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'reasoning', encrypted_content: 'x'.repeat(GROK_REQUEST_BYTES) },
      { type: 'function_call', name: 'read_pr', call_id: 'c1', arguments: '{}' },
    ] }));
  }
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha }, fetcher,
    () => Promise.resolve({ title: 'PR' }), 'test-key', Date.now() + 30_000, []);
  assert.equal(result.status, 413);
  assert.equal(result.billed, true);
  assert.equal(calls, 1);
});

test('Grok reserves final round and rejects an evidence-limited clean answer', async () => {
  const sizes: number[] = [];
  function fetcher(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const body = String(init?.body);
    sizes.push(jsonBytes(body));
    if ('tools' in JSON.parse(body)) {
      return Promise.resolve(Response.json({ status: 'completed', output: [
        { type: 'reasoning', encrypted_content: 'x'.repeat(26_000) },
        { type: 'function_call', name: 'read_pr', call_id: `c${sizes.length}`, arguments: '{}' },
      ] }));
    }
    return Promise.resolve(Response.json({ status: 'completed', output: [{ type: 'message', content: [
      { type: 'output_text', text: '{"summary":"","findings":[]}' },
    ] }] }));
  }
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha }, fetcher,
    () => Promise.resolve({ title: 'PR' }), 'test-key', Date.now() + 30_000, [], () => false);
  assert.equal(result.status, 413);
  assert.equal((result.payload.error as { code: string }).code, 'agent_context_budget_incomplete');
  assert.equal(result.billed, true);
  assert.equal(sizes.length, 3);
  assert.ok(sizes.every((size) => size <= GROK_REQUEST_BYTES));
  assert.ok(sizes.reduce((sum, size) => sum + size, 0) <= GROK_SESSION_BYTES);
});

test('oversized tool output is valid JSON and cannot imply a clean review', async () => {
  let calls = 0;
  function fetcher(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    calls++;
    if (calls === 1) return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'function_call', name: 'read_diff', call_id: 'c1', arguments: '{}' },
    ] }));
    const history = JSON.parse(String(init?.body)).input as Array<{ type?: string; output?: string }>;
    const evidence = history.find((item) => item.type === 'function_call_output');
    assert.equal(JSON.parse(evidence?.output ?? '{}').error, 'tool_page_item_too_large');
    return Promise.resolve(Response.json({ status: 'completed', output: [{ type: 'message', content: [
      { type: 'output_text', text: '{"summary":"","findings":[]}' },
    ] }] }));
  }
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha }, fetcher,
    () => Promise.resolve({ content: '猫'.repeat(10_000) }), 'test-key', Date.now() + 30_000, []);
  assert.equal(result.status, 413);
  assert.equal(result.billed, true);
  assert.equal(calls, 2);
});

test('Grok text pages preserve supplementary Unicode characters', () => {
  const text = '😀猫'.repeat(5000);
  const page = fitTextPage(text, 0, 9999, (chunk, next) => ({ chunk, next }));
  assert.ok('chunk' in page && page.next !== null);
  const continuation = fitTextPage(text, page.next, 9999, (chunk, next) => ({ chunk, next }));
  assert.ok('chunk' in continuation);
  assert.equal(page.chunk + continuation.chunk,
    Array.from(text).slice(0, page.next + Array.from(continuation.chunk).length).join(''));
});

test('unread changed patches cannot become a clean first-round answer', async () => {
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    () => Promise.resolve(Response.json({ status: 'completed', output: [{ content: [
      { type: 'output_text', text: '{"summary":"","findings":[]}' },
    ] }] })), () => Promise.resolve({}), 'test-key', Date.now() + 30_000,
    { count: 40, next_offset: 30 }, () => false);
  assert.equal(result.status, 413);
  assert.equal(result.billed, true);
});

test('partial findings carry coverage metadata to the router', async () => {
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    () => Promise.resolve(Response.json({ status: 'completed', output: [{ content: [
      { type: 'output_text', text: '{"summary":"","findings":[{"title":"bug"}]}' },
    ] }] })), () => Promise.resolve({}), 'test-key', Date.now() + 30_000,
    { count: 40, next_offset: 30 }, () => false);
  assert.equal(result.status, 200);
  assert.equal(result.partial, true);
});

const smallPatch = '@@ -1 +1 @@\n-old\n+new';
const smallFiles = Array.from({ length: 6 }, (_, index) => ({
  filename: `src/f${index}.ts`, status: 'modified', patch: smallPatch, additions: 1, deletions: 1,
}));

function reviewFixture(files: Record<string, unknown>[], fetcher: typeof fetch) {
  return requestAgenticGrokReview({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha }, 'test-key', {
      read: (path) => Promise.resolve(path.includes('/files?')
        ? files : { state: 'open', head: { sha }, changed_files: files.length }),
    }, fetcher, Date.now() + 30_000);
}

function cleanResponse(): Response {
  return Response.json({ status: 'completed', output: [{ content: [
    { type: 'output_text', text: '{"summary":"","findings":[]}' },
  ] }] });
}

test('small complete diffs fit initial map; binary and pure rename do not block review', async () => {
  const files = [...smallFiles,
    { filename: 'image.png', status: 'added', additions: 0, deletions: 0 },
    { filename: 'src/renamed.ts', status: 'renamed', additions: 0, deletions: 0 }];
  const result = await reviewFixture(files, (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const map = JSON.parse(body.input[1].content).changed_files;
    assert.equal(body.tool_choice, 'auto');
    assert.equal(map.files.filter((file: { patch?: string }) => file.patch).length, 6);
    assert.ok(jsonBytes(JSON.stringify(map)) <= GROK_TOOL_BYTES);
    return Promise.resolve(cleanResponse());
  });
  assert.equal(result.status, 200);
  assert.ok(!result.partial);
});

test('truncated and missing textual patches cannot certify clean', async () => {
  for (const file of [
    { filename: 'src/a.ts', status: 'modified', patch: smallPatch, additions: 2, deletions: 1 },
    { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 },
  ]) {
    const result = await reviewFixture([file], () => Promise.resolve(cleanResponse()));
    assert.equal(result.status, 413);
    assert.equal(result.billed, true);
  }
});

test('complete patch validation counts hunks and actual changes', () => {
  assert.equal(completePatch(smallPatch, 1, 1), true);
  assert.equal(completePatch('@@ -1,2 +1,2 @@\n-old\n+new', 1, 1), false);
  assert.equal(completePatch(smallPatch, 2, 1), false);
  assert.equal(completePatch('@@ -0,0 +1 @@\n+new\n\\ No newline at end of file', 1, 0), true);
});

test('nonserializable tool results retain an explicit JSON value', () => {
  for (const value of [undefined, Symbol('ignored'), { toJSON: () => undefined }]) {
    assert.equal(compactToolOutput(value).output, '{}');
  }
});

test('GitHub stripped blank context lines count toward the hunk', () => {
  assert.equal(completePatch('@@ -1,2 +1,2 @@\n-old\n+new\n', 1, 1), true);
  assert.equal(completePatch('@@ -1,3 +1,3 @@\n\n-old\n+new\n ', 1, 1), true);
  assert.equal(completePatch('@@ -1,3 +1,3 @@\n-old\n+new\n', 1, 1), false);
});

test('read_diff accepts long exact inventory paths without an arbitrary path ceiling', async () => {
  const filename = 'nested/'.repeat(75) + 'source.ts';
  const patch = '@@ -1 +1 @@\n-old\n+' + 'x'.repeat(2500);
  let rounds = 0;
  const result = await reviewFixture([{ filename, status: 'modified', patch, additions: 1, deletions: 1 }], (_url, init) => {
    rounds++;
    if (rounds === 1) return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'function_call', name: 'read_diff', call_id: 'c1', arguments: JSON.stringify({ path: filename, offset: 0 }) },
    ] }));
    const history = JSON.parse(String(init?.body)).input as Array<{ type?: string; output?: string }>;
    const item = history.find((value) => value.type === 'function_call_output');
    assert.equal(JSON.parse(item?.output ?? '{}').patch, patch);
    return Promise.resolve(cleanResponse());
  });
  assert.equal(result.status, 200);
});

test('source continuations reuse the immutable file within a session', async () => {
  let reads = 0;
  let rounds = 0;
  const target = { repository: 'trvny/trvny', number: 17, headSha: sha };
  const result = await requestAgenticGrokReview({ model: 'grok-4.7' }, target, 'test-key', {
    read: (path) => {
      if (path.includes('/contents/')) {
        reads++;
        return Promise.resolve({ encoding: 'base64', content: btoa('line\n'.repeat(400)) });
      }
      return Promise.resolve(path.includes('/files?') ? smallFiles : { state: 'open', head: { sha }, changed_files: smallFiles.length });
    },
  }, () => {
    rounds++;
    if (rounds > 2) return Promise.resolve(cleanResponse());
    return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'function_call', name: 'read_file', call_id: String(rounds), arguments: JSON.stringify({
        path: 'src/source.ts', start_line: rounds === 1 ? 1 : 201, end_line: rounds === 1 ? 200 : 400, column: 0,
      }) },
    ] }));
  }, Date.now() + 30_000);
  assert.equal(result.status, 200);
  assert.equal(reads, 1);
});

test('diff coverage merges out-of-order pages and keeps real gaps', () => {
  const coverage = new DiffCoverage();
  coverage.add('a.ts', 12, 20);
  assert.equal(coverage.prefix('a.ts'), 0);
  coverage.add('a.ts', 0, 10);
  assert.equal(coverage.prefix('a.ts'), 10);
  coverage.add('a.ts', 9, 12);
  assert.equal(coverage.prefix('a.ts'), 20);
});

test('fully covered review can finish at the context reserve', async () => {
  let rounds = 0;
  function fetcher(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    rounds++;
    if (!('tools' in JSON.parse(String(init?.body)))) return Promise.resolve(cleanResponse());
    return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'reasoning', encrypted_content: 'x'.repeat(26_000) },
      { type: 'function_call', name: 'read_pr', call_id: String(rounds), arguments: '{}' },
    ] }));
  }
  const result = await runGrokAgentSession({ model: 'grok-4.7' },
    { repository: 'trvny/trvny', number: 17, headSha: sha }, fetcher,
    () => Promise.resolve({ title: 'PR' }), 'test-key', Date.now() + 30_000, []);
  assert.equal(result.status, 200);
  assert.ok(!result.partial);
  assert.equal(rounds, 3);
});

test('list_changed does not replay inlined patches', async () => {
  let rounds = 0;
  const result = await reviewFixture(smallFiles, (_url, init) => {
    rounds++;
    if (rounds === 1) return Promise.resolve(Response.json({ status: 'completed', output: [
      { type: 'function_call', name: 'list_changed', call_id: 'c1', arguments: '{"query":"","offset":0}' },
    ] }));
    const history = JSON.parse(String(init?.body)).input as Array<{ type?: string; output?: string }>;
    const item = history.find((value) => value.type === 'function_call_output');
    const page = JSON.parse(item?.output ?? '{}');
    assert.equal(page.files.length, 6);
    assert.ok(page.files.every((file: Record<string, unknown>) => !('patch' in file)));
    return Promise.resolve(cleanResponse());
  });
  assert.equal(result.status, 200);
});

test('reported overrun consumes session budget before another request', async () => {
  let calls = 0;
  const result = await runGrokAgentSession({ model: 'grok-4.7', max_output_tokens: 8192 },
    { repository: 'trvny/trvny', number: 17, headSha: sha },
    () => {
      calls++;
      return Promise.resolve(Response.json({ status: 'completed',
        usage: { input_tokens: 100, output_tokens: 20_000 },
        output: [{ type: 'function_call', name: 'read_pr', call_id: 'c1', arguments: '{}' }],
      }));
    }, () => Promise.resolve({}), 'test-key', Date.now() + 30_000, []);
  assert.equal(result.status, 413);
  assert.equal(result.billed, true);
  assert.equal(calls, 1);
});
