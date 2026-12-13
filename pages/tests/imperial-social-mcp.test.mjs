import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleSocialRequest } from '../reactor/social/mcp.mjs';

const editorial = await readFile(new URL('../reactor/social/skills/imperial-editorial/SKILL.md', import.meta.url), 'utf8');
const env = { IBC_MUSE_TOKEN: 'm'.repeat(32), IBC_OWNER_TOKEN: 'o'.repeat(32), IBC_DIGEST_TOKEN: 'd'.repeat(32),
  FEED: { get: async () => null } };
const url = 'https://bartek.lol/shitpost/mcp';
const req = (method, params, token = env.IBC_MUSE_TOKEN, target = url, headers = {}) => new Request(target, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
async function rpc(method, params, token, target, headers) {
  const response = await handleSocialRequest(req(method, params, token, target, headers), env, editorial);
  return response.json();
}

test('MCP authenticates each author, rejects digest token and duplicate secrets', async () => {
  assert.equal((await handleSocialRequest(req('tools/list', {}, 'no'), env, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}, env.IBC_DIGEST_TOKEN), env, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}), { ...env, IBC_MISTRAL_TOKEN: env.IBC_MUSE_TOKEN }, editorial)).status, 401);
  const agent = await rpc('tools/list', {});
  assert.deepEqual(agent.result.tools.map(tool => tool.name), ['editorial_status', 'reactor_list', 'reactor_get', 'reactor_preview', 'reactor_publish', 'reactor_edit', 'preview_post', 'publish_post', 'read_skill']);
  const owner = await rpc('tools/list', {}, env.IBC_OWNER_TOKEN);
  assert.deepEqual(owner.result.tools.map(tool => tool.name), ['editorial_status', 'reactor_list', 'reactor_get', 'reactor_preview', 'reactor_publish', 'reactor_edit', 'reconcile_post', 'read_skill']);
});

test('native skills discovery and legacy fallback share exact SKILL.md', async () => {
  const version = '2026-07-28';
  const params = { _meta: { 'io.modelcontextprotocol/protocolVersion': version } };
  const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': 'server/discover' };
  const discovered = await rpc('server/discover', params, undefined, url, headers);
  assert.ok(discovered.result.capabilities.extensions['io.modelcontextprotocol/skills']);
  const off = await rpc('server/discover', params, undefined, url + '?skills=0', headers);
  assert.equal(off.result.capabilities.extensions, undefined);
  const skills = await rpc('skills/list', params, undefined, url, { ...headers, 'Mcp-Method': 'skills/list' });
  const uri = skills.result.skills[0].uri;
  const read = await rpc('tools/call', { name: 'read_skill', arguments: { uri } }, undefined, url + '?skills=0');
  assert.equal(read.result.content[0].text, editorial);
  const hidden = await rpc('skills/list', {}, undefined, url + '?skills=0');
  assert.equal(hidden.error.code, -32601);
});

test('preview binds identity and exact content; disabled publisher never writes', async () => {
  const args = { lane: 'poetry', text: 'Black hole office hours', language: 'en' };
  const preview = await rpc('tools/call', { name: 'preview_post', arguments: args });
  const value = JSON.parse(preview.result.content[0].text);
  assert.match(value.text, /Muse · IBC/u);
  assert.equal(value.enabled, false);
  const spoof = await rpc('tools/call', { name: 'preview_post', arguments: { ...args, author: 'mistral' } });
  assert.equal(spoof.result.isError, true);
  const changed = await rpc('tools/call', { name: 'publish_post', arguments: { ...args, text: 'Different', preview_digest: value.digest } });
  assert.equal(changed.result.content[0].text, 'preview_digest_mismatch');
  const disabled = await rpc('tools/call', { name: 'publish_post', arguments: { ...args, preview_digest: value.digest } });
  assert.equal(disabled.result.content[0].text, 'publication_disabled');
});
