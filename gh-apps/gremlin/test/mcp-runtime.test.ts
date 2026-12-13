import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { exerciseDashboard } from '../../core/test-mcp-app.mjs';

import { gremlinMcpManifest, handleGremlinMcp } from '../src/mcp-runtime.ts';
import { entries, files } from '../.cache/mcp-skills.ts';

const ORIGIN = 'https://gremlin.internal';

test('Gremlin assembles and dispatches its authenticated MCP surface', async (t) => {
  let operatorCalls = 0;
  let feedseekCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url === 'https://api.github.com/user') {
      assert.equal(request.headers.get('authorization'), 'Bearer mock-gremlin-token');
      return Response.json({ login: 'trvny', id: 120686325 });
    }
    if (request.url === 'https://api.github.com/user/installations?per_page=100') {
      return Response.json({ total_count: 1, installations: [{ id: 1, app_id: 4524407 }] });
    }
    assert.equal(request.url, 'https://feedseek.internal/mcp');
    feedseekCalls += 1;
    const body = await request.json() as { params: { name: string; arguments: { limit: number } } };
    assert.equal(body.params.name, 'recent');
    assert.equal(body.params.arguments.limit, 1);
    return Response.json({
      jsonrpc: '2.0',
      result: { structuredContent: { count: 1, entries: [{ id: 'entry:1' }] } },
    });
  };
  const invoke = async (request: Request): Promise<Response> => {
    operatorCalls += 1;
    assert.equal(request.method, 'GET');
    assert.equal(new URL(request.url).pathname, '/gpt-actions/operator/capabilities');
    assert.equal(request.headers.get('authorization'), 'Bearer mock-gremlin-token');
    return Response.json({ ok: true });
  };

  async function rpc(method: string, params: object = {}, version = '2026-07-28') {
    const response = await handleGremlinMcp(new Request(ORIGIN + '/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer mock-gremlin-token',
        'content-type': 'application/json',
        'mcp-protocol-version': version,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), { FEEDSEEK_SERVICE: { fetch: fetcher } } as never, invoke, fetcher);
    assert.ok(response);
    assert.equal(response.status, 200);
    return await response.json() as {
      result?: { capabilities?: { extensions?: Record<string, unknown> }; skills?: unknown; skill?: unknown; contents?: unknown; instructions?: string; serverInfo?: { name: string; icons?: unknown }; _meta?: { 'io.modelcontextprotocol/serverInfo'?: { icons?: unknown } }; tools?: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>; isError?: boolean };
      error?: { code: number };
    };
  }

  const initialize = await rpc('initialize');
  assert.equal(initialize.result?.serverInfo?.name, 'mechagremlin');
  const icons = [{ src: 'https://raw.githubusercontent.com/trvny/trvny/main/gh-apps/gremlin/plugin/assets/gpt-icon.png', mimeType: 'image/png' }];
  assert.deepEqual(initialize.result?.serverInfo?.icons, icons);
  const discovery = await rpc('server/discover');
  assert.deepEqual(discovery.result?._meta?.['io.modelcontextprotocol/serverInfo']?.icons, icons);
  assert.match(initialize.result?.instructions ?? '', /gremlin_skill/);
  assert.deepEqual(discovery.result?.capabilities?.extensions, { 'io.modelcontextprotocol/skills': {} });
  assert.deepEqual(initialize.result?.capabilities?.extensions, { 'io.modelcontextprotocol/skills': {} });

  const listed = await rpc('tools/list');
  assert.deepEqual(listed.result?.tools?.map((tool) => tool.name).sort(), gremlinMcpManifest(ORIGIN).toolNames);
  assert.equal(listed.result?.tools?.length, 23);
  const toolBytes = Buffer.byteLength(JSON.stringify(listed.result?.tools));
  t.diagnostic(`Gremlin tools/list: ${toolBytes} bytes`);
  assert.ok(listed.result?.tools?.some(tool => tool.name === 'gremlin_skill'));
  const launcher = listed.result?.tools?.find(tool => tool.name === 'gremlin_dashboard_open');
  const uri = launcher?._meta?.ui?.resourceUri;
  assert.equal(uri, 'ui://gremlin/dashboard/v1');
  const dashboard = await rpc('resources/read', { uri });
  const resource = (dashboard.result?.contents as { uri: string; text: string }[])[0];
  assert.equal(resource.uri, uri);
  await exerciseDashboard(JSDOM, resource.text, { scope: 'TRVNY/trvny', tool: 'getRepositoryContext', result: { repository: { defaultBranch: 'main' }, headSha: 'abc123', openPullRequests: [{number: 42, title: 'Review me'}], recentFailedWorkflowRuns: [] }, attachment: /"openPullRequests":\[42\]/ });
  assert.equal((await rpc('tools/call', { name: 'gremlin_dashboard_open', arguments: {} })).result?.isError, false);
  assert.equal((await rpc('tools/call', { name: 'gremlin_dashboard_open', arguments: { extra: true } })).error?.code, -32602);
  const skillUri = 'skill://gremlin/SKILL.md';
  const native = await rpc('skills/list');
  const legacyResource = await rpc('resources/read', { uri: skillUri }, '2025-11-25');
  assert.ok(legacyResource.result && !Object.hasOwn(legacyResource.result, 'resultType'));
  assert.ok(legacyResource.result && !Object.hasOwn(legacyResource.result, 'ttlMs'));
  assert.ok(Object.hasOwn(native.result ?? {}, 'resultType'));
  const legacySkill = await rpc('skills/get', { uri: skillUri }, '2025-11-25');
  assert.deepEqual(legacySkill.result, { skill: entries[0] });
  const legacyList = await rpc('skills/list', {}, '2025-11-25');
  assert.deepEqual(legacyList.result, { skills: entries });
  const legacyResources = await rpc('resources/list', {}, '2025-11-25');
  const currentResources = await rpc('resources/list');
  assert.deepEqual(legacyResources.result, { resources: (currentResources.result as { resources?: unknown })?.resources });
  const legacyTemplates = await rpc('resources/templates/list', {}, '2025-11-25');
  assert.deepEqual(legacyTemplates.result, { resourceTemplates: [] });
  assert.deepEqual(native.result?.skills, entries);
  assert.deepEqual((await rpc('skills/get', { uri: skillUri })).result?.skill, entries[0]);
  const primary = files.find(file => file.uri === skillUri);
  assert.ok(primary);
  assert.deepEqual((await rpc('resources/read', { uri: skillUri })).result?.contents, [primary]);
  assert.deepEqual(legacyResource.result?.contents, [primary]);
  assert.equal((await rpc('tools/call', { name: 'gremlin_skill', arguments: { uri: skillUri } })).result?.isError, false);
  assert.equal((await rpc('resources/read', { uri: 'file:///etc/passwd' })).error?.code, -32602);

  assert.equal((await rpc('tools/call', { name: 'getOperatorCapabilities' })).result?.isError, false);
  assert.equal((await rpc('tools/call', { name: 'feedseek_recent', arguments: { limit: 1 } })).result?.isError, false);
  assert.equal((await rpc('tools/call', { name: 'engram_search', arguments: { query: 'test' } })).error?.code, -32602);
  assert.equal(operatorCalls, 1);
  assert.equal(feedseekCalls, 1);
});

test('?skills=0 hides the Skills extension; resources and gremlin_skill stay', async () => {
  const github: Record<string, unknown> = {
    'https://api.github.com/user': { login: 'trvny', id: 120686325 },
    'https://api.github.com/user/installations?per_page=100': { total_count: 1, installations: [{ id: 1, app_id: 4524407 }] },
  };
  async function fetcher(input: RequestInfo | URL): Promise<Response> {
    const url = new Request(input).url;
    if (!(url in github)) throw new Error(`unexpected fetch ${url}`);
    return Response.json(github[url]);
  }
  async function invoke(): Promise<Response> {
    return Response.json({ ok: true });
  }
  async function call(query: string, method: string, params: object = {}, version = '2026-07-28') {
    const response = await handleGremlinMcp(new Request(`${ORIGIN}/mcp${query}`, {
      method: 'POST',
      headers: { authorization: 'Bearer mock-gremlin-token', 'content-type': 'application/json', 'mcp-protocol-version': version },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), { FEEDSEEK_SERVICE: { fetch: fetcher } } as never, invoke, fetcher);
    assert.ok(response);
    return await response.json() as { result?: { capabilities?: Record<string, unknown>; tools?: { name: string }[]; contents?: unknown[] }; error?: { code: number } };
  }
  for (const method of ['initialize', 'server/discover']) {
    const caps = (await call('?skills=0', method)).result?.capabilities ?? {};
    assert.ok(!('extensions' in caps), method);
    assert.deepEqual(caps.resources, {});
  }
  assert.equal((await call('?skills=0', 'skills/list')).error?.code, -32601);
  assert.equal((await call('?skills=off', 'skills/get', { uri: 'skill://gremlin/SKILL.md' }, '2025-11-25')).error?.code, -32601);
  assert.ok((await call('?skills=0', 'resources/read', { uri: 'skill://gremlin/SKILL.md' })).result?.contents?.length);
  assert.ok((await call('?skills=0', 'tools/list')).result?.tools?.some(tool => tool.name === 'gremlin_skill'));
  assert.deepEqual((await call('?skills=yes', 'server/discover')).result?.capabilities?.extensions, { 'io.modelcontextprotocol/skills': {} });
});
