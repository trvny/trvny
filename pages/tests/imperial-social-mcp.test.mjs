import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleSocialRequest } from '../reactor/social/mcp.mjs';

const editorial = await readFile(new URL('../reactor/social/skills/imperial-editorial/SKILL.md', import.meta.url), 'utf8');
const env = { IBC_TOKEN: 'e'.repeat(32), IBC_OWNER_TOKEN: 'o'.repeat(32), IBC_DIGEST_TOKEN: 'd'.repeat(32),
  FEED: { get: async () => null } };
const url = 'https://bartek.lol/shitpost/mcp';
const req = (method, params, token = env.IBC_TOKEN, target = url, headers = {}) => new Request(target, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
    ...(token === env.IBC_TOKEN ? { 'X-IBC-Author': 'muse' } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
async function rpc(method, params, token, target, headers) {
  const response = await handleSocialRequest(req(method, params, token, target, headers), env, editorial);
  return response.json();
}

test('MCP authenticates shared editorial credential, rejects digest token and privilege collisions', async () => {
  assert.equal((await handleSocialRequest(req('tools/list', {}, 'no'), env, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}, env.IBC_DIGEST_TOKEN), env, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}), { ...env, IBC_OWNER_TOKEN: env.IBC_TOKEN }, editorial)).status, 401);
  const agent = await rpc('tools/list', {});
  assert.deepEqual(agent.result.tools.map(tool => tool.name), ['editorial_status', 'reactor_list', 'reactor_get', 'reactor_preview', 'reactor_publish', 'reactor_edit', 'preview_post', 'publish_post', 'read_skill', 'ibc_console']);
  const owner = await rpc('tools/list', {}, env.IBC_OWNER_TOKEN);
  assert.deepEqual(owner.result.tools.map(tool => tool.name), ['editorial_status', 'reactor_list', 'reactor_get', 'reactor_preview', 'reactor_publish', 'reactor_edit', 'reconcile_post', 'read_skill', 'ibc_console']);
});

test('native skills discovery and legacy fallback share exact SKILL.md', async () => {
  const version = '2026-07-28';
  const params = { _meta: { 'io.modelcontextprotocol/protocolVersion': version } };
  const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': 'server/discover' };
  const discovered = await rpc('server/discover', params, undefined, url, headers);
  assert.ok(discovered.result.capabilities.extensions['io.modelcontextprotocol/skills']);
  const off = await rpc('server/discover', params, undefined, url + '?skills=0', headers);
  assert.equal(off.result.capabilities.extensions['io.modelcontextprotocol/skills'], undefined);
  assert.ok(off.result.capabilities.extensions['io.modelcontextprotocol/ui']);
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

test('MCP App resource and independent extension toggles', async () => {
  const tools = await rpc('tools/list', {});
  const launcher = tools.result.tools.find(item => item.name === 'ibc_console');
  const uri = launcher._meta.ui.resourceUri;
  const app = await rpc('resources/read', { uri });
  assert.equal(app.result.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(app.result.contents[0].text, /IBC editorial console/u);
  assert.match(app.result.contents[0].text, /assets\/badges\/grok\.svg/u);
  assert.deepEqual(app.result.contents[0]._meta.ui.csp.resourceDomains, ['https://cdn.jsdelivr.net']);
  const off = await rpc('tools/list', {}, undefined, url + '?apps=0');
  assert.equal(off.result.tools.some(item => item.name === 'ibc_console'), false);
  assert.ok(off.result.tools.some(item => item.name === 'reactor_edit'));
  const resources = await rpc('resources/list', {}, undefined, url + '?skills=0');
  assert.ok(resources.result.resources.some(item => item.uri === uri));
});

test('Grok authentication selects its own identity without author override', async () => {
  const args = { lane: 'poetry', text: 'Black hole office hours', language: 'en' };
  const preview = await rpc('tools/call', { name: 'preview_post', arguments: args }, env.IBC_TOKEN, undefined, { 'X-IBC-Author': 'grok' });
  assert.match(JSON.parse(preview.result.content[0].text).text, /🤖 Grok · IBC/u);
  const status = await rpc('tools/call', { name: 'editorial_status', arguments: {} }, env.IBC_TOKEN, undefined, { 'X-IBC-Author': 'grok' });
  assert.equal(JSON.parse(status.result.content[0].text).author, 'grok');
});

test('machine author selector is required and cannot select privileged roles', async () => {
  const request = req('tools/list', {});
  request.headers.delete('X-IBC-Author');
  assert.equal((await handleSocialRequest(request, env, editorial)).status, 401);
  for (const author of ['', 'owner', 'digest', 'unknown']) {
    assert.equal((await handleSocialRequest(req('tools/list', {}, env.IBC_TOKEN, url, { 'X-IBC-Author': author }), env, editorial)).status, 401);
  }
  assert.equal((await handleSocialRequest(req('tools/list', {}), { ...env, IBC_DIGEST_TOKEN: env.IBC_TOKEN }, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}), { ...env, IBC_OAUTH_SIGNING_KEY: env.IBC_TOKEN }, editorial)).status, 401);
  const conflictingOwner = req('tools/list', {}, env.IBC_TOKEN);
  conflictingOwner.headers.delete('X-IBC-Author');
  assert.equal((await handleSocialRequest(conflictingOwner, { ...env, IBC_OWNER_TOKEN: env.IBC_TOKEN }, editorial)).status, 401);
  assert.equal((await handleSocialRequest(req('tools/list', {}, env.IBC_TOKEN, 'https://bartek.lol/shitpost/social/digest'), env, editorial)).status, 401);
});

test('server icon and identity advertised in initialization and modern discovery', async () => {
  const initialized = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  const expected = [{ src: 'https://bartek.lol/shitpost/favicon.svg', mimeType: 'image/svg+xml', sizes: ['any'] }];
  assert.deepEqual(initialized.result.serverInfo.icons, expected);
  const version = '2026-07-28';
  const discovered = await rpc('server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': version } }, undefined, url,
    { 'MCP-Protocol-Version': version, 'Mcp-Method': 'server/discover' });
  assert.deepEqual(discovered.result._meta['io.modelcontextprotocol/serverInfo'].icons, expected);
});

test('explicit bearer author mode supports header-limited clients without OAuth or privilege escalation', async () => {
  const target = url + '?author=muse&skills=0&apps=0';
  const request = (method, params, token = env.IBC_TOKEN, endpoint = target, header) => {
    const r = req(method, params, token, endpoint);
    r.headers.delete('X-IBC-Author');
    if (header !== undefined) r.headers.set('X-IBC-Author', header);
    return r;
  };
  const enabled = { ...env, IBC_OAUTH_SIGNING_KEY: 's'.repeat(48) };
  const send = (method, params, token, endpoint, header) =>
    handleSocialRequest(request(method, params, token, endpoint, header), enabled, editorial);
  const invalid = await send('tools/list', {}, 'no');
  assert.equal(invalid.status, 401);
  assert.equal(invalid.headers.get('WWW-Authenticate'), 'Bearer');
  const status = await send('tools/call', { name: 'editorial_status', arguments: {} });
  assert.equal(JSON.parse((await status.json()).result.content[0].text).author, 'muse');
  const listed = (await (await send('tools/list', {})).json()).result.tools;
  assert.equal(listed.length, 9);
  assert.ok(listed.some(tool => tool.name === 'read_skill'));
  assert.ok(listed.every(tool => !tool._meta?.ui));
  const initialized = (await (await send('initialize', { protocolVersion: '2025-11-25' })).json()).result;
  assert.deepEqual(initialized.capabilities, { tools: {} });
  assert.equal((await (await send('resources/list', {})).json()).error.code, -32601);
  for (const token of [env.IBC_OWNER_TOKEN, env.IBC_DIGEST_TOKEN, 'no']) {
    assert.equal((await send('tools/list', {}, token)).status, 401);
  }
  assert.equal((await send('tools/list', {}, env.IBC_TOKEN, target, 'grok')).status, 401);
  for (const query of ['author=owner', 'author=digest', 'author=', 'author=muse&author=grok']) {
    assert.equal((await send('tools/list', {}, env.IBC_TOKEN, url + '?' + query)).status, 400);
  }
  assert.equal((await send('tools/list', {}, env.IBC_TOKEN, 'https://bartek.lol/shitpost/social/digest?author=muse')).status, 400);
  assert.match((await send('tools/list', {}, 'no', url)).headers.get('WWW-Authenticate'), /resource_metadata=/u);
});

test('modern tool-list caching fields match shared Gremlin protocol; legacy omits them', async () => {
  const version = '2026-07-28';
  const params = { _meta: { 'io.modelcontextprotocol/protocolVersion': version } };
  const modern = await rpc('tools/list', params, undefined, url,
    { 'MCP-Protocol-Version': version, 'Mcp-Method': 'tools/list' });
  assert.equal(modern.result.resultType, 'complete');
  assert.equal(modern.result.ttlMs, 300_000);
  assert.equal(modern.result.cacheScope, 'private');
  assert.ok(modern.result.tools.some(tool => tool.name === 'ibc_console'));
  const legacy = await rpc('tools/list', {});
  for (const key of ['resultType', 'ttlMs', 'cacheScope']) assert.ok(!(key in legacy.result));
});
