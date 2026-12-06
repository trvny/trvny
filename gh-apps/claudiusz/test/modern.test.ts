import assert from 'node:assert/strict';
import test from 'node:test';

import worker, { type Env } from '../src/index.ts';

const TOKEN = 'b'.repeat(32);
const env: Env = { CLAUDIUSZ_APP_ID: '4454097', ALLOWED_OWNERS: 'trvny,travnie', CLAUDIUSZ_MCP_TOKEN: TOKEN };
const VERSION = '2026-07-28';
const URI = 'skill://claudiusz/SKILL.md';

interface Body {
  result: Record<string, unknown> & { resultType?: string };
  error: { code: number; data?: { supported: string[]; requested: string } };
}

function meta(version = VERSION) {
  return {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
}

async function modern(
  method: string,
  params: Record<string, unknown> = {},
  { headers = {}, version = VERSION }: { headers?: Record<string, string>; version?: string } = {},
) {
  const name = method === 'resources/read' ? params.uri : method === 'tools/call' ? params.name : undefined;
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'MCP-Protocol-Version': version,
      'Mcp-Method': method,
      ...(typeof name === 'string' ? { 'Mcp-Name': name } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta(version) } }),
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: (await response.json()) as Body };
}

test('server/discover advertises both eras, skills and instructions', async () => {
  const { status, body } = await modern('server/discover');
  assert.equal(status, 200);
  const result = body.result as Body['result'] & {
    supportedVersions: string[];
    capabilities: { extensions: Record<string, unknown> };
    instructions: string;
    _meta: Record<string, { name: string }>;
  };
  assert.equal(result.resultType, 'complete');
  assert.deepEqual(result.supportedVersions, [VERSION, '2025-11-25', '2025-06-18', '2025-03-26']);
  assert.deepEqual(result.capabilities.extensions, { 'io.modelcontextprotocol/skills': {} });
  assert.match(result.instructions, /skill claudiusz/);
  assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'claudiusz-mcp');
});

test('modern results carry resultType; skill cache fields stay', async () => {
  assert.equal((await modern('tools/list')).body.result.resultType, 'complete');
  assert.equal((await modern('ping')).body.result.resultType, 'complete');
  const skills = (await modern('skills/list')).body.result;
  assert.equal(skills.resultType, 'complete');
  assert.equal(skills.cacheScope, 'private');
  const read = (await modern('resources/read', { uri: URI })).body.result;
  assert.equal(read.resultType, 'complete');
  const tool = (await modern('tools/call', { name: 'skill', arguments: { uri: URI } })).body.result;
  assert.equal(tool.resultType, 'complete');
  assert.equal(tool.isError, false);
});

test('Mcp-Name accepts the base64 sentinel', async () => {
  const encoded = `=?base64?${btoa(URI)}?=`;
  const { status, body } = await modern('resources/read', { uri: URI }, { headers: { 'Mcp-Name': encoded } });
  assert.equal(status, 200);
  assert.equal(body.result.resultType, 'complete');
});

test('header mismatches fail with 400 / -32020', async () => {
  const cases: [string, Record<string, unknown>, Record<string, string>][] = [
    ['tools/list', {}, { 'Mcp-Method': 'tools/call' }],
    ['resources/read', { uri: URI }, { 'Mcp-Name': 'skill://claudiusz/other.md' }],
    ['tools/call', { name: 'skill', arguments: {} }, { 'Mcp-Name': 'comment' }],
    ['tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' }],
  ];
  for (const [method, params, headers] of cases) {
    const { status, body } = await modern(method, params, { headers });
    assert.equal(status, 400, method);
    assert.equal(body.error.code, -32020, method);
  }
});

test('unsupported modern version lists supported ones', async () => {
  const { status, body } = await modern('tools/list', {}, { version: '2099-01-01' });
  assert.equal(status, 400);
  assert.equal(body.error.code, -32022);
  assert.deepEqual(body.error.data, {
    supported: [VERSION, '2025-11-25', '2025-06-18', '2025-03-26'],
    requested: '2099-01-01',
  });
});

test('unknown modern method is 404 / -32601; initialize always takes the legacy path', async () => {
  for (const method of ['prompts/list', 'initialize']) {
    const request = new Request('https://claudiusz-mcp.test/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'MCP-Protocol-Version': VERSION, 'Mcp-Method': method },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: meta() } }),
    });
    const response = await worker.fetch(request, env);
    if (method === 'initialize') {
      assert.equal(response.status, 200);
      const result = ((await response.json()) as Body).result;
      assert.equal(result.protocolVersion, '2025-11-25');
      assert.ok(!('resultType' in result));
      continue;
    }
    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as Body).error.code, -32601);
  }
});

async function legacyCall(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await (await worker.fetch(request, env)).json()) as Body;
}

test('legacy initialize and results stay unchanged', async () => {
  const init = (await legacyCall('initialize', { protocolVersion: '2025-11-25' })).result;
  assert.equal(init.protocolVersion, '2025-11-25');
  const tools = (await legacyCall('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' })).result;
  assert.ok(!('resultType' in tools));
});

test('batches with modern entries are rejected', async () => {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'MCP-Protocol-Version': VERSION, 'Mcp-Method': 'ping' },
    body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: meta() } }]),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 400);
  assert.match(((await response.json()) as { error: { message: string } }).error.message, /Batch not supported/);
});

test('malformed batch entries get invalid-request replies, not a crash', async () => {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify([null, 7, { jsonrpc: '2.0', id: 2, method: 'ping' }]),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  const replies = (await response.json()) as { id: unknown; error?: { code: number } }[];
  assert.deepEqual(
    replies.map((reply) => reply.error?.code ?? 'ok'),
    [-32600, -32600, 'ok'],
  );
});

test('modern replies echo the protocol version; envelopes need jsonrpc 2.0', async () => {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'MCP-Protocol-Version': VERSION, 'Mcp-Method': 'ping' },
    body: JSON.stringify({ id: 1, method: 'ping', params: { _meta: meta() } }),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.headers.get('MCP-Protocol-Version'), VERSION);
  assert.equal(((await response.json()) as Body).error.code, -32600);
});

test('notifications get 202 and never run tools', async () => {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'MCP-Protocol-Version': VERSION,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'comment',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'comment', arguments: { owner: 'trvny', repo: 'trvny', number: 1, body: 'x' }, _meta: meta() },
    }),
  });
  const realFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = (() => {
    upstreamCalls += 1;
    return Promise.resolve(new Response('{}'));
  }) as typeof fetch;
  try {
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 202);
    assert.equal(await response.text(), '');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(upstreamCalls, 0);
});

test('modern notifications skip header validation and get 202', async () => {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'MCP-Protocol-Version': VERSION, 'Mcp-Method': 'other' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: meta() } }),
  });
  assert.equal((await worker.fetch(request, env)).status, 202);
});

test('legacy version in _meta stays legacy with a matching or absent header', async () => {
  for (const headers of [{ 'MCP-Protocol-Version': '2025-11-25' }, {}]) {
    const request = new Request('https://claudiusz-mcp.test/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta('2025-11-25') } }),
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const { result } = (await response.json()) as Body;
    assert.ok(!('resultType' in result));
    assert.equal(response.headers.get('MCP-Protocol-Version'), null);
  }
});
