import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import worker, { type Env } from '../src/index.ts';

const TOKEN = 'a'.repeat(32);
const env: Env = { CLAUDIUSZ_APP_ID: '4454097', ALLOWED_OWNERS: 'trvny,travnie', CLAUDIUSZ_MCP_TOKEN: TOKEN };
const URI = 'skill://claudiusz/SKILL.md';

interface Skill {
  uri: string;
  frontmatter: { name: string };
  resources: { uri: string; size: number; digest: string }[];
}
interface Text {
  text: string;
}
interface ToolResult {
  isError: boolean;
  content: Text[];
}
interface Tool {
  name: string;
  description: string;
  annotations: { readOnlyHint: boolean };
}
interface Rpc<T> {
  status: number;
  body: { result: T; error: { code: number } };
}

async function rpc<T = Record<string, unknown>>(method: string, params?: unknown, token = TOKEN): Promise<Rpc<T>> {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: (await response.json()) as Rpc<T>['body'] };
}

test('initialize advertises skills and short instructions', async () => {
  const { result } = (
    await rpc<{ capabilities: { extensions: unknown; resources: unknown }; instructions: string }>('initialize', {
      protocolVersion: '2025-11-25',
    })
  ).body;
  assert.deepEqual(result.capabilities.extensions, { 'io.modelcontextprotocol/skills': {} });
  assert.deepEqual(result.capabilities.resources, {});
  assert.match(result.instructions, /skill claudiusz/);
  assert.ok(result.instructions.length < 300);
});

test('native skill manifest matches served bytes and the canonical file', async () => {
  const list = (await rpc<{ skills: Skill[]; _meta: unknown }>('skills/list', {})).body.result;
  assert.ok(!('resultType' in list) && !('ttlMs' in list) && !('cacheScope' in list));
  assert.deepEqual(list.skills.map((skill) => skill.uri), [URI]);
  const [skill] = list.skills;
  assert.equal(skill.frontmatter.name, 'claudiusz');
  assert.deepEqual((await rpc('skills/get', { uri: URI })).body.result, { skill, _meta: list._meta });
  assert.ok(skill.resources.some((entry) => entry.uri === URI));
  for (const entry of skill.resources) {
    const { contents } = (await rpc<{ contents: Text[] }>('resources/read', { uri: entry.uri })).body.result;
    const canonical = readFileSync(new URL(`../skills/${entry.uri.slice(8)}`, import.meta.url));
    assert.deepEqual(Buffer.from(contents[0].text), canonical);
    assert.equal(canonical.length, entry.size);
    assert.equal(`sha256:${createHash('sha256').update(canonical).digest('hex')}`, entry.digest);
  }
});

test('skill content stays small', () => {
  assert.ok(readFileSync(new URL('../skills/claudiusz/SKILL.md', import.meta.url)).length < 4096);
});

test('fallback tool returns the same SKILL.md', async () => {
  const tools = (await rpc<{ tools: Tool[] }>('tools/list')).body.result.tools;
  const descriptor = tools.find((tool) => tool.name === 'skill');
  assert.equal(descriptor?.annotations.readOnlyHint, true);
  const direct = (await rpc<{ contents: Text[] }>('resources/read', { uri: URI })).body.result.contents[0].text;
  const fallback = (await rpc<ToolResult>('tools/call', { name: 'skill', arguments: { uri: URI } })).body.result;
  assert.equal(fallback.isError, false);
  assert.equal(fallback.content[0].text, direct);
  const catalog = (await rpc<ToolResult>('tools/call', { name: 'skill', arguments: {} })).body.result;
  assert.equal(JSON.parse(catalog.content[0].text)[0].uri, URI);
});

test('skill boundaries fail closed', async () => {
  assert.equal((await rpc('skills/list', {}, 'wrong')).status, 401);
  for (const uri of ['skill://claudiusz/../x', 'file:///etc/passwd', 'skill://claudiusz/missing.md']) {
    assert.equal((await rpc('resources/read', { uri })).body.error.code, -32602);
  }
  assert.equal((await rpc('skills/get', { uri: 'skill://other/SKILL.md' })).body.error.code, -32602);
  assert.equal((await rpc('skills/list', { cursor: 'x' })).body.error.code, -32602);
  for (const args of [{ uri: 'file:///etc/passwd' }, { uri: 7 }, { uri: URI, extra: true }]) {
    const bad = (await rpc<ToolResult>('tools/call', { name: 'skill', arguments: args })).body.result;
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /^invalid skill arguments/);
  }
});

test('tool list stays lean', async () => {
  const listed = (await rpc<{ tools: (Tool & { icons?: unknown })[] }>('tools/list')).body.result.tools;
  const tools = listed.map(({ icons: _icons, ...tool }) => tool);
  for (const tool of tools) assert.ok(tool.description.length <= 120, tool.name);
  assert.ok(JSON.stringify(tools).length < 4200);
});

async function rpcAt<T = Record<string, unknown>>(query: string, method: string, params?: unknown): Promise<Rpc<T>> {
  const request = new Request(`https://claudiusz-mcp.test/mcp${query}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: (await response.json()) as Rpc<T>['body'] };
}

test('?skills=0 hides the Skills extension but keeps resources and the skill tool', async () => {
  for (const query of ['?skills=0', '?skills=false', '?skills=OFF']) {
    const init = (await rpcAt<{ capabilities: Record<string, unknown> }>(query, 'initialize', { protocolVersion: '2025-11-25' })).body;
    assert.ok(!('extensions' in init.result.capabilities), query);
    assert.deepEqual(init.result.capabilities.resources, {});
    assert.equal((await rpcAt(query, 'skills/list', {})).body.error.code, -32601);
    assert.equal((await rpcAt(query, 'skills/get', { uri: URI })).body.error.code, -32601);
    const read = (await rpcAt<{ contents: Text[] }>(query, 'resources/read', { uri: URI })).body.result;
    assert.match(read.contents[0].text, /name: claudiusz/);
    const tools = (await rpcAt<{ tools: Tool[] }>(query, 'tools/list')).body.result.tools;
    assert.ok(tools.some((tool) => tool.name === 'skill'));
  }
});

test('skills stay on by default and for other values', async () => {
  for (const query of ['', '?skills=1', '?skills=']) {
    const init = (await rpcAt<{ capabilities: { extensions: unknown } }>(query, 'initialize', { protocolVersion: '2025-11-25' })).body;
    assert.deepEqual(init.result.capabilities.extensions, { 'io.modelcontextprotocol/skills': {} }, query);
    assert.ok(Array.isArray((await rpcAt<{ skills: unknown[] }>(query, 'skills/list', {})).body.result.skills));
  }
});
