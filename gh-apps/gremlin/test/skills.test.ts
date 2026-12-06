import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { withMcpSkills } from '../../core/mcp-skills.ts';
import { entries, files } from '../.cache/mcp-skills.ts';

test('native skill manifest matches every canonical resource byte', async () => {
  const surface = withMcpSkills({
    serverInfo: {}, instructions: '', tools: () => [], hasTool: () => false,
    callTool() { return Promise.reject(new Error('unexpected operation')); },
  }, 'gremlin_skill', entries, files);
  const skills = surface.skills;
  assert.ok(skills);
  const rpc = (method: string, args?: unknown) => skills.rpc(method, args);
  assert.deepEqual(rpc('skills/list')?.result, { resultType: 'complete', ttlMs: 300_000, cacheScope: 'private', skills: entries });
  assert.equal(entries.length, 1);
  const skill = entries[0];
  assert.deepEqual(rpc('skills/get', { uri: skill.uri })?.result, { resultType: 'complete', ttlMs: 300_000, cacheScope: 'private', skill });
  const resources = (rpc('resources/list')?.result as { resources: { uri: string }[] }).resources;
  assert.deepEqual(resources.map(r => r.uri).sort(), skill.resources.map(r => r.uri).sort());
  for (const r of skill.resources) {
    const file = (rpc('resources/read', { uri: r.uri })?.result as { contents: { text: string }[] }).contents[0];
    const bytes = Buffer.from(file.text);
    assert.deepEqual(bytes, readFileSync(new URL(`../plugin/skills/${r.uri.slice(8)}`, import.meta.url)));
    assert.equal(bytes.length, r.size);
    assert.equal(`sha256:${createHash('sha256').update(bytes).digest('hex')}`, r.digest);
  }
  for (const bad of [null, [], 1, 'bad', { cursor: 'bad' }]) assert.equal((rpc('skills/list', bad)?.error as { code: number }).code, -32602);
  assert.equal((rpc('resources/read', { uri: 'skill://gremlin/../private' })?.error as { code: number }).code, -32602);
  const fallback = await surface.callTool('gremlin_skill', { uri: skill.uri });
  const primary = files.find(file => file.uri === skill.uri);
  assert.ok(primary);
  assert.deepEqual(fallback.content, [{ type: 'text', text: primary.text }]);
  assert.ok(!Object.hasOwn(fallback, 'structuredContent'));
  const catalog = await surface.callTool('gremlin_skill', {});
  assert.deepEqual(catalog.content, [{ type: 'text', text: JSON.stringify([{ uri: skill.uri, name: skill.frontmatter.name, description: skill.frontmatter.description }]) }]);
  assert.ok(JSON.stringify(catalog).length < 512);
  await assert.rejects(surface.callTool('gremlin_skill', { uri: 'file:///etc/passwd' }));
});

test('binary resource fallback preserves exact resource content', async () => {
  const file = { uri: 'skill://test/asset.png', mimeType: 'image/png', blob: 'AP8B' };
  const surface = withMcpSkills({
    serverInfo: {}, instructions: '', tools: () => [], hasTool: () => false,
    callTool() { return Promise.reject(new Error('unexpected operation')); },
  }, 'gremlin_skill', [], [file]);
  const result = await surface.callTool('gremlin_skill', { uri: file.uri });
  assert.deepEqual(result.content, [{ type: 'resource', resource: file }]);
  assert.deepEqual(surface.skills?.rpc('resources/read', { uri: file.uri })?.result, {
    resultType: 'complete', ttlMs: 300_000, cacheScope: 'private', contents: [file],
  });
});
