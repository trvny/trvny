import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import worker, { type Env } from '../src/index.ts';

const TOKEN = 'a'.repeat(32);
const env: Env = { CLAUDIUSZ_APP_ID: '4454097', ALLOWED_OWNERS: 'trvny,travnie', CLAUDIUSZ_MCP_TOKEN: TOKEN };
const URI = 'skill://claudiusz/SKILL.md';

async function rpc(method: string, params?: unknown, token = TOKEN) {
  const request = new Request('https://claudiusz-mcp.test/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: (await response.json()) as any };
}

test('initialize advertises skills and short instructions', async () => {
  const { result } = (await rpc('initialize', { protocolVersion: '2025-11-25' })).body;
  assert.deepEqual(result.capabilities.extensions, { 'io.modelcontextprotocol/skills': {} });
  assert.deepEqual(result.capabilities.resources, {});
  assert.match(result.instructions, /skill claudiusz/);
  assert.ok(result.instructions.length < 300);
});

test('native skill manifest matches served bytes and the canonical file', async () => {
  const list = (await rpc('skills/list', {})).body.result;
  assert.ok(!('resultType' in list) && !('ttlMs' in list) && !('cacheScope' in list));
  assert.deepEqual(list.skills.map((skill: { uri: string }) => skill.uri), [URI]);
  const [skill] = list.skills;
  assert.equal(skill.frontmatter.name, 'claudiusz');
  assert.deepEqual((await rpc('skills/get', { uri: URI })).body.result, { skill, _meta: list._meta });
  assert.ok(skill.resources.some((entry: { uri: string }) => entry.uri === URI));
  for (const entry of skill.resources) {
    const { contents } = (await rpc('resources/read', { uri: entry.uri })).body.result;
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
  const tools = (await rpc('tools/list')).body.result.tools;
  const descriptor = tools.find((tool: { name: string }) => tool.name === 'skill');
  assert.equal(descriptor.annotations.readOnlyHint, true);
  const direct = (await rpc('resources/read', { uri: URI })).body.result.contents[0].text;
  const fallback = (await rpc('tools/call', { name: 'skill', arguments: { uri: URI } })).body.result;
  assert.equal(fallback.isError, false);
  assert.equal(fallback.content[0].text, direct);
  const catalog = (await rpc('tools/call', { name: 'skill', arguments: {} })).body.result;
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
    const bad = (await rpc('tools/call', { name: 'skill', arguments: args })).body.result;
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /^invalid skill arguments/);
  }
});

test('tool list stays lean', async () => {
  const tools = (await rpc('tools/list')).body.result.tools.map(({ icons: _icons, ...tool }: Record<string, unknown>) => tool);
  for (const tool of tools) assert.ok(String(tool.description).length <= 120, String(tool.name));
  assert.ok(JSON.stringify(tools).length < 4200);
});
