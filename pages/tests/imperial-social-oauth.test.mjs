import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleOAuth, oauthIdentity } from '../reactor/social/oauth.mjs';
import { handleSocialRequest } from '../reactor/social/mcp.mjs';
import { b64url } from '../../gh-apps/core/signed-token.ts';
import { AUTHORS } from '../reactor/social/authors.mjs';

const origin = 'https://bartek.lol';
const resource = origin + '/shitpost/mcp';
const issuer = origin + '/shitpost/oauth';
const redirect = 'https://client.example/callback';
const editorial = await readFile(new URL('../reactor/social/skills/imperial-editorial/SKILL.md', import.meta.url), 'utf8');
const verifier = 'v'.repeat(43);
const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

function fixture() {
  const map = new Map();
  let rev = 0;
  return { IBC_OAUTH_SIGNING_KEY: 's'.repeat(48), IBC_TOKEN: 'e'.repeat(48),
    IBC_OWNER_TOKEN: 'o'.repeat(48), IBC_DIGEST_TOKEN: 'd'.repeat(48), FEED: {
      async get(key) {
        const value = map.get(key);
        return value ? { etag: value.etag, json: async () => JSON.parse(value.body) } : null;
      },
      async put(key, body, options) {
        const prev = map.get(key);
        if (options.onlyIf && (prev ? options.onlyIf.etagMatches !== prev.etag : options.onlyIf.etagDoesNotMatch !== '*')) return null;
        map.set(key, { etag: String(++rev), body });
        return {};
      },
    } };
}
const form = (url, values, headers = {}) => new Request(url, { method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(values) });
async function register(env) {
  const r = await handleOAuth(new Request(issuer + '/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect] }) }), env);
  assert.equal(r.status, 201);
  return (await r.json()).client_id;
}
async function authorize(env, clientId, accessCode = env.IBC_TOKEN, author = 'grok') {
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', resource, state: 'test-state' });
  const page = await handleOAuth(new Request(issuer + '/authorize?' + params), env);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Referrer-Policy'), 'same-origin');
  const html = await page.text();
  for (const id of AUTHORS) assert.ok(html.includes('value="' + id + '"'));
  const nonce = /name="nonce" value="([^"]+)"/u.exec(html)[1];
  const result = await handleOAuth(form(issuer + '/authorize', { nonce, author, access_code: accessCode }, { Origin: origin }), env);
  if (result.status !== 303) return result;
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  const location = new URL(result.headers.get('Location'));
  assert.equal(location.origin + location.pathname, redirect);
  assert.equal(location.searchParams.get('iss'), issuer);
  assert.equal(location.searchParams.get('state'), 'test-state');
  return location.searchParams.get('code');
}
const token = (env, fields) => handleOAuth(form(issuer + '/token', fields), env);
const bearer = value => new Request(resource, { headers: { Authorization: 'Bearer ' + value } });
function codeArgs(client_id, code) {
  return { grant_type: 'authorization_code', client_id, code, redirect_uri: redirect, code_verifier: verifier, resource };
}
test('origin issuer discovery, legacy metadata and unauthorized MCP challenge', async () => {
  const env = fixture();
  const missing = await handleSocialRequest(new Request(resource), env, editorial);
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('WWW-Authenticate'), /oauth-protected-resource\/shitpost\/mcp/u);
  const prm = await (await handleOAuth(new Request(origin + '/.well-known/oauth-protected-resource/shitpost/mcp'), env)).json();
  assert.equal(prm.resource, resource);
  assert.deepEqual(prm.authorization_servers, [origin]);
  const rootPrm = await (await handleOAuth(new Request(origin + '/.well-known/oauth-protected-resource'), env)).json();
  assert.deepEqual(rootPrm, prm);
  const rootMeta = await (await handleOAuth(new Request(origin + '/.well-known/oauth-authorization-server'), env)).json();
  assert.equal(rootMeta.issuer, origin);
  assert.equal(rootMeta.authorization_endpoint, origin + '/oauth/authorize');
  assert.equal(rootMeta.token_endpoint, origin + '/oauth/token');
  assert.equal(rootMeta.registration_endpoint, origin + '/oauth/register');
  assert.equal(rootMeta.client_id_metadata_document_supported, false);
  const meta = await (await handleOAuth(new Request(origin + '/.well-known/oauth-authorization-server/shitpost/oauth'), env)).json();
  assert.equal(meta.issuer, issuer);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  assert.equal((await handleOAuth(new Request(origin + '/.well-known/oauth-authorization-server/shitpost/oauth'), {})).status, 503);
});
test('Grok OAuth: PKCE, one-time code, rotating refresh, role-bound identity and revocation', async () => {
  const env = fixture(), client_id = await register(env), code = await authorize(env, client_id);
  const args = codeArgs(client_id, code);
  assert.equal((await token(env, { ...args, code_verifier: 'x'.repeat(43) })).status, 400);
  const exchanges = await Promise.all([token(env, args), token(env, args)]);
  assert.equal(exchanges.filter(r => r.status === 200).length, 1);
  const tokens = await exchanges.find(r => r.status === 200).json();
  assert.equal(await oauthIdentity(bearer(tokens.access_token), env), 'grok');
  assert.equal(await oauthIdentity(bearer(tokens.refresh_token), env), null);
  const mcp = await handleSocialRequest(new Request(resource, { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens.access_token,
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_post',
    arguments: { lane: 'poetry', language: 'en', text: 'Dark matter desk shift' } } }) }), env, editorial);
  assert.match(JSON.parse((await mcp.json()).result.content[0].text).text, /Grok · IBC/u);
  const refresh = { grant_type: 'refresh_token', client_id, refresh_token: tokens.refresh_token, resource };
  const next = await (await token(env, refresh)).json();
  assert.ok(next.access_token);
  assert.equal(await oauthIdentity(bearer(next.access_token), env), 'grok');
  assert.equal((await token(env, refresh)).status, 400);
  assert.equal(await oauthIdentity(bearer(next.access_token), { ...env, IBC_TOKEN: 'n'.repeat(48) }), null);
  assert.equal(await oauthIdentity(bearer(next.access_token), { ...env, IBC_OWNER_TOKEN: env.IBC_TOKEN }), null);
  assert.equal((await authorize(env, client_id, env.IBC_DIGEST_TOKEN)).status, 401);
});
test('authorization refuses unregistered callback, foreign resource and missing PKCE', async () => {
  const env = fixture(), client_id = await register(env);
  const p = { client_id, redirect_uri: redirect, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', resource };
  for (const change of [{ redirect_uri: 'https://evil.example/callback' }, { resource: 'https://evil.example/mcp' }, { code_challenge_method: 'plain' }]) {
    const result = await handleOAuth(new Request(issuer + '/authorize?' + new URLSearchParams({ ...p, ...change })), env);
    assert.equal(result.status, 400);
  }
});

test('one password selects every AI author; administrator remains separate', async () => {
  const env = fixture(), client_id = await register(env);
  for (const author of AUTHORS) {
    const code = await authorize(env, client_id, env.IBC_TOKEN, author);
    const response = await token(env, codeArgs(client_id, code));
    assert.equal(response.status, 200);
    const tokens = await response.json();
    assert.equal(await oauthIdentity(bearer(tokens.access_token), env), author);
    assert.equal(await oauthIdentity(bearer(tokens.access_token), { ...env, IBC_TOKEN: 'r'.repeat(48) }), null);
    const header = new Request(resource, { headers: { Authorization: 'Bearer ' + tokens.access_token, 'X-IBC-Author': 'owner' } });
    assert.equal(await oauthIdentity(header, env), author);
    const elevated = await handleSocialRequest(new Request(resource, { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens.access_token, 'X-IBC-Author': 'owner',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) }), env, editorial);
    const names = (await elevated.json()).result.tools.map(tool => tool.name);
    assert.ok(!names.includes('reconcile_post'));
  }
  for (const [author, credential] of [['owner', env.IBC_TOKEN], ['digest', env.IBC_TOKEN], ['digest', env.IBC_DIGEST_TOKEN],
    ['muse', env.IBC_OWNER_TOKEN], ['', env.IBC_TOKEN], ['unknown', env.IBC_TOKEN]]) {
    assert.equal((await authorize(env, client_id, credential, author)).status, 401);
  }
  const ownerCode = await authorize(env, client_id, env.IBC_OWNER_TOKEN, 'owner');
  const owner = await (await token(env, codeArgs(client_id, ownerCode))).json();
  assert.equal(await oauthIdentity(bearer(owner.access_token), env), 'owner');
  assert.equal(await oauthIdentity(bearer(owner.access_token), { ...env, IBC_TOKEN: 'r'.repeat(48) }), 'owner');
  assert.equal((await authorize({ ...env, IBC_OWNER_TOKEN: env.IBC_TOKEN }, client_id, env.IBC_TOKEN, 'owner')).status, 401);
});
test('editorial OAuth works with exactly two secrets, no administrator or digest credential', async () => {
  const env = fixture();
  delete env.IBC_OWNER_TOKEN;
  delete env.IBC_DIGEST_TOKEN;
  const client_id = await register(env);
  const code = await authorize(env, client_id, env.IBC_TOKEN, 'gptomek');
  const response = await token(env, codeArgs(client_id, code));
  assert.equal(response.status, 200);
  assert.equal(await oauthIdentity(bearer((await response.json()).access_token), env), 'gptomek');
  assert.equal((await authorize(env, client_id, env.IBC_TOKEN, 'owner')).status, 401);
});

test('browser authorization accepts opaque Origin only with valid form state and credentials', async () => {
  const env = fixture(), client_id = await register(env);
  const params = new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', resource });
  const page = await handleOAuth(new Request(issuer + '/authorize?' + params), env);
  assert.equal(page.headers.get('Referrer-Policy'), 'same-origin');
  const nonce = /name="nonce" value="([^"]+)"/u.exec(await page.text())[1];
  const fields = { nonce, author: 'mistral', access_code: env.IBC_TOKEN };
  const csp = page.headers.get('Content-Security-Policy');
  assert.match(csp, /default-src 'none'/u);
  assert.match(csp, /base-uri 'none'/u);
  assert.match(csp, /frame-ancestors 'none'/u);
  assert.doesNotMatch(csp, /form-action/u);
  for (const foreign of ['https://other.example', 'https://bartek.lol.evil.example']) {
    const rejected = await handleOAuth(form(issuer + '/authorize', fields, { Origin: foreign }), env);
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).error, 'invalid_origin');
  }
  const expired = await handleOAuth(form(issuer + '/authorize', { ...fields, nonce: 'invalid' }, { Origin: origin }), env);
  assert.equal(expired.status, 400);
  assert.equal((await expired.json()).error, 'expired_or_invalid_authorization');
  for (const browserOrigin of [origin, 'null']) {
    const accepted = await handleOAuth(form(issuer + '/authorize', fields, { Origin: browserOrigin }), env);
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get('Referrer-Policy'), 'no-referrer');
  }
  const opaqueInvalid = await handleOAuth(form(issuer + '/authorize', { ...fields, nonce: 'invalid' }, { Origin: 'null' }), env);
  assert.equal(opaqueInvalid.status, 400);
  const opaqueBadCode = await handleOAuth(form(issuer + '/authorize', { ...fields, access_code: 'wrong' }, { Origin: 'null' }), env);
  assert.equal(opaqueBadCode.status, 401);
  const opaqueOwner = await handleOAuth(form(issuer + '/authorize', { ...fields, author: 'owner' }, { Origin: 'null' }), env);
  assert.equal(opaqueOwner.status, 401);
  assert.equal(opaqueBadCode.headers.get('Content-Security-Policy'), page.headers.get('Content-Security-Policy'));
});

test('onboarding receipts identify successful authorize, exchange and discovery without credentials', async () => {
  const env = fixture();
  env.IBC_AUTH_DIAGNOSTICS = 'true';
  const client_id = await register(env);
  const code = await authorize(env, client_id, env.IBC_TOKEN, 'muse');
  const root = 'social/private/oauth-diagnostics/muse/';
  const receipt = async (stage, status) => {
    const value = await (await env.FEED.get(root + stage + '.json')).json();
    assert.deepEqual(Object.keys(value).sort(), stage === 'tools-list' ? ['at', 'status', 'toolCount'] : ['at', 'status']);
    if (stage === 'tools-list') assert.equal(value.toolCount, 10);
    assert.ok(Number.isFinite(Date.parse(value.at)));
    assert.equal(value.status, status);
  };
  await receipt('authorize', 303);
  assert.equal(await env.FEED.get(root + 'token.json'), null);
  const exchanged = await token(env, { ...codeArgs(client_id, code), scope: '' });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.headers.get('Pragma'), 'no-cache');
  await receipt('token', 200);
  const { access_token } = await exchanged.json();
  const rpc = (method, params, headers = {}) => handleSocialRequest(new Request(resource, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access_token, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }), env, editorial);
  const initialized = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal((await initialized.json()).result.protocolVersion, '2025-06-18');
  await receipt('initialize', 200);
  const listed = await rpc('tools/list', {}, { 'MCP-Protocol-Version': '2025-06-18' });
  assert.ok((await listed.json()).result.tools.some(item => item.name === 'editorial_status'));
  await receipt('tools-list', 200);
  const foreign = await rpc('tools/list', {}, { Origin: 'https://foreign.example' });
  assert.equal(foreign.status, 403);
  await receipt('rejected', 403);
});

test('root-issuer public PKCE flow uses full MCP discovery and preserves old client IDs', async () => {
  const env = fixture();
  const oldClient = await register(env);
  const meta = await (await handleOAuth(new Request(origin + '/.well-known/oauth-authorization-server'), env)).json();
  const reg = await handleOAuth(new Request(meta.registration_endpoint, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: 'none' }) }), env);
  assert.equal(reg.status, 201);
  const newClient = (await reg.json()).client_id;
  for (const client_id of [oldClient, newClient]) {
    const params = new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code',
      code_challenge: challenge, code_challenge_method: 'S256', resource, state: 'test-state' });
    const page = await handleOAuth(new Request(meta.authorization_endpoint + '?' + params), env);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /action="\/oauth\/authorize"/u);
    const nonce = /name="nonce" value="([^"]+)"/u.exec(html)[1];
    const fields = { nonce, author: 'muse', access_code: env.IBC_TOKEN };
    assert.equal((await handleOAuth(form(issuer + '/authorize', fields), env)).status, 400);
    const approved = await handleOAuth(form(meta.authorization_endpoint, fields), env);
    assert.equal(approved.status, 303);
    const callback = new URL(approved.headers.get('Location'));
    assert.equal(callback.searchParams.get('iss'), origin);
    assert.equal(callback.searchParams.get('state'), 'test-state');
    const args = codeArgs(client_id, callback.searchParams.get('code'));
    assert.equal((await token(env, args)).status, 400);
    const exchange = await handleOAuth(form(meta.token_endpoint, args), env);
    assert.equal(exchange.status, 200);
    const { access_token } = await exchange.json();
    assert.equal(await oauthIdentity(bearer(access_token), env), 'muse');
    const version = '2026-07-28';
    const rpc = (method, params = {}) => handleSocialRequest(new Request(resource, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access_token,
        'MCP-Protocol-Version': version, 'Mcp-Method': method },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params,
        _meta: { 'io.modelcontextprotocol/protocolVersion': version } } }) }), env, editorial);
    const discover = (await (await rpc('server/discover')).json()).result;
    assert.ok(discover.capabilities.extensions['io.modelcontextprotocol/skills']);
    assert.ok(discover.capabilities.extensions['io.modelcontextprotocol/ui']);
    const listed = (await (await rpc('tools/list')).json()).result;
    assert.equal(listed.resultType, 'complete');
    assert.equal(listed.ttlMs, 300_000);
    assert.equal(listed.cacheScope, 'private');
    assert.equal(listed.tools.length, 10);
    assert.ok(listed.tools.some(tool => tool.name === 'ibc_console'));
  }
});
