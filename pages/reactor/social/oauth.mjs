// Origin issuer (Claudiusz/Gremlin convention); legacy path issuer remains compatible.
// Same signer, grants and author credentials; no separate Worker/KV.
import { b64url, sign, verify } from '../../../gh-apps/core/signed-token.ts';
import { boundedText, isObject } from '../../../gh-apps/core/http-response.ts';
import { timingSafeEqual } from '../../../gh-apps/core/auth.ts';
import { HUB_ORIGIN, HUB_REACTOR_PATH } from '../urls.mjs';
import { EDITORS, acceptsCredential, credentialFor } from './identity.mjs';
import { AUTHORS, AUTHOR_LABELS } from './authors.mjs';
import { handshakeReceipt } from './handshake.mjs';

const ROOT = '/oauth';
const LEGACY_ROOT = HUB_REACTOR_PATH + ROOT;
const ISSUER = HUB_ORIGIN;
const LEGACY_ISSUER = HUB_ORIGIN + LEGACY_ROOT;
const RESOURCE = HUB_ORIGIN + HUB_REACTOR_PATH + '/mcp';
const PRM_ROOT = '/.well-known/oauth-protected-resource';
const PRM = PRM_ROOT + HUB_REACTOR_PATH + '/mcp';
const AS_META = '/.well-known/oauth-authorization-server';
const LEGACY_AS_META = AS_META + LEGACY_ROOT;
const oauthRoutes = new Set([PRM_ROOT, PRM, AS_META, LEGACY_AS_META,
  ...[ROOT, LEGACY_ROOT].flatMap(root => ['/register', '/authorize', '/token'].map(path => root + path))]);
const SCOPE = 'mcp';
const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 86400;
const CODE_TTL = 300;
const FORM_TTL = 600;
const MAX_BODY = 32768;
const MAX_GRANTS = 64;
const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const random = () => b64url(crypto.getRandomValues(new Uint8Array(24)));
const json = (value, status = 200) => Response.json(value, { status, headers: {
  'Cache-Control': 'no-store', 'Pragma': 'no-cache', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff',
} });
const error = (code, status = 400, description) => json({ error: code, ...(description ? { error_description: description } : {}) }, status);
const prefix = (kind, author) => 'ibc_' + kind + '_' + author;

function master(env) {
  const key = env.IBC_OAUTH_SIGNING_KEY;
  return typeof key === 'string' && key.length >= 32 && env.FEED ? key : null;
}

export function oauthChallenge(env) {
  return master(env) ? 'Bearer resource_metadata="' + HUB_ORIGIN + PRM + '", scope="' + SCOPE + '"' : 'Bearer';
}

export function isOAuthRoute(path) {
  return oauthRoutes.has(path);
}

// Author-bound keys; shared credential rotation revokes all editorial tokens.
// Owner authorization retains a separate credential and key.
async function roleKey(env, author) {
  const secret = master(env);
  const credential = EDITORS.includes(author) ? credentialFor(env, author) : null;
  if (!secret || !credential) return null;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify(['ibc', author, credential])))));
}

function validResource(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.origin !== HUB_ORIGIN || url.pathname !== HUB_REACTOR_PATH + '/mcp' || url.hash ||
        !url.href.startsWith(HUB_ORIGIN + '/')) return false;
    // Query toggles affect discovery only, not the protected resource or privileges.
    return [...url.searchParams].every(([key, val]) =>
      ['skills', 'apps'].includes(key) && ['0', 'false', 'off', 'no', '1', 'true', 'on', 'yes'].includes(val));
  } catch { return false; }
}

function validRedirect(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.hash || !url.href.startsWith(url.origin + '/')) return false;
    return url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch { return false; }
}

async function timed(value, kind, key) {
  if (typeof value !== 'string' || value.length > 24000 || !key) return null;
  const claims = await verify(value, kind, key);
  return claims && Number.isSafeInteger(claims.exp) && claims.exp > now() ? claims : null;
}

async function roleClaims(env, token, kind) {
  if (typeof token !== 'string' || token.length > 24000) return null;
  const author = EDITORS.find(id => token.startsWith(prefix(kind, id) + '.'));
  if (!author) return null;
  const key = await roleKey(env, author);
  const claims = await timed(token, prefix(kind, author), key);
  if (!claims || claims.sub !== author || claims.aud !== RESOURCE || claims.scope !== SCOPE) return null;
  return { claims, key, author };
}

export async function oauthIdentity(request, env) {
  if (!master(env)) return null;
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return null;
  const auth = await roleClaims(env, match[1].trim(), 'at');
  return auth?.author ?? null;
}

async function body(request, type) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type) throw Error('invalid_request');
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) throw Error('invalid_request');
  return boundedText(new Response(request.body), MAX_BODY, 'invalid_request');
}

async function client(value, secret) {
  if (typeof value !== 'string' || value.length > 16000) return null;
  const claims = await verify(value, 'ibc_client', secret);
  return claims && Array.isArray(claims.redirect_uris) ? claims : null;
}

async function register(request, secret) {
  if (request.method !== 'POST') return error('invalid_request', 405);
  const input = JSON.parse(await body(request, 'application/json'));
  if (!isObject(input) || !Array.isArray(input.redirect_uris) ||
      input.redirect_uris.length < 1 || input.redirect_uris.length > 4 ||
      !input.redirect_uris.every(validRedirect)) return error('invalid_redirect_uri');
  if ((input.token_endpoint_auth_method ?? 'none') !== 'none' ||
      (input.grant_types !== undefined && (!Array.isArray(input.grant_types) ||
        input.grant_types.some(value => !['authorization_code', 'refresh_token'].includes(value)))) ||
      (input.response_types !== undefined && (!Array.isArray(input.response_types) ||
        input.response_types.some(value => value !== 'code')))) return error('invalid_client_metadata');
  const redirect_uris = [...new Set(input.redirect_uris)];
  const iat = now();
  const client_id = await sign('ibc_client', { redirect_uris, iat, jti: random() }, secret);
  return json({ client_id, client_id_issued_at: iat, redirect_uris, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201);
}

const escape = text => String(text).replace(/[&<>"']/g, char => '&#' + char.charCodeAt(0) + ';');
function login(env, pending, nonce, endpointRoot, failed = false, selected = '') {
  const callback = new URL(pending.redirect);
  const choices = [...AUTHORS, ...(credentialFor(env, 'owner') ? ['owner'] : [])];
  const options = choices.map(author => '<option value="' + escape(author) + '"' +
    (author === selected ? ' selected' : '') + '>' + escape(author === 'owner' ? 'Administrator' : AUTHOR_LABELS[author]) + '</option>').join('');
  return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize IBC</title><style>body{font:16px system-ui;max-width:36rem;margin:10vh auto;padding:1rem;color-scheme:light dark}input,button,select{box-sizing:border-box;font:inherit;width:100%;padding:.75rem;margin:.5rem 0}</style><h1>Authorize IBC</h1><p>Connect editorial tools to ' +
    escape(callback.origin) + '. Select the intended author and enter the editorial access code. Administrator requires a separate code.</p>' +
    (failed ? '<p role="alert">Invalid access code.</p>' : '') +
    '<form method="post" action="' + endpointRoot + '/authorize" autocomplete="off"><input type="hidden" name="nonce" value="' +
    escape(nonce) + '"><label>Author<select name="author" required><option value="">Choose author</option>' + options +
    '</select></label><label>Access code<input type="password" name="access_code" required autocomplete="off"></label><button>Authorize</button></form></html>', {
    status: failed ? 401 : 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      // Chromium can enforce form-action across the entire client callback chain.
      // Fixed same-origin form target, escaped content, no scripts/base/frames.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      // Preserve same-origin where supported; privacy clients may still send an opaque Origin.
      'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' },
  });
}

function scopeValid(value) { return value === null || value.trim() === '' || value.trim() === SCOPE; }
async function authorization(request, env, secret, endpointRoot) {
  const issuer = endpointRoot === ROOT ? ISSUER : LEGACY_ISSUER;
  if (request.method === 'GET') {
    const p = new URL(request.url).searchParams;
    const clientId = p.get('client_id'), redirect = p.get('redirect_uri'), challenge = p.get('code_challenge');
    const resource = p.get('resource') ?? RESOURCE, state = p.get('state');
    const registered = await client(clientId, secret);
    if (!registered) return error('invalid_client', 400, 'Unknown client ID. Register a public PKCE client first.');
    if (!registered.redirect_uris.includes(redirect) || !validRedirect(redirect)) return error('invalid_client', 400, 'Redirect URI does not match the client registration.');
    if (p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256' ||
        !/^[A-Za-z0-9_-]{43}$/u.test(challenge ?? '') || !scopeValid(p.get('scope')) ||
        !validResource(resource) || (state !== null && state.length > 1024)) return error('invalid_request');
    const pending = { clientId, redirect, challenge, resource, state, issuer, exp: now() + FORM_TTL };
    return login(env, pending, await sign('ibc_form', pending, secret), endpointRoot);
  }
  if (request.method !== 'POST') return error('invalid_request', 405);
  const origin = request.headers.get('origin');
  // No cookie/session authority: signed, expiring form state + explicit access code + PKCE.
  // Privacy browsers can send Origin: null. Reject concrete foreign origins.
  if (origin && origin !== 'null' && origin !== HUB_ORIGIN) return error('invalid_origin', 403);
  const p = new URLSearchParams(await body(request, 'application/x-www-form-urlencoded'));
  const nonce = p.get('nonce');
  const pending = await timed(nonce, 'ibc_form', secret);
  if (!pending || !validRedirect(pending.redirect) || (pending.issuer ?? LEGACY_ISSUER) !== issuer) return error('expired_or_invalid_authorization');
  const author = p.get('author');
  if (!EDITORS.includes(author) || !acceptsCredential(env, author, p.get('access_code'))) return login(env, pending, nonce, endpointRoot, true, author);
  const key = await roleKey(env, author);
  if (!key) return login(env, pending, nonce, endpointRoot, true, author);
  // State belongs in the callback, not the signed code. Keep code payload compact.
  const { clientId, redirect: redirectUri, challenge, resource } = pending;
  const code = await sign(prefix('code', author), { clientId, redirect: redirectUri, challenge, resource,
    sub: author, aud: RESOURCE, scope: SCOPE, issuer, grant: random(), exp: now() + CODE_TTL }, key);
  const redirect = new URL(pending.redirect);
  redirect.searchParams.set('code', code);
  redirect.searchParams.set('iss', issuer);
  if (pending.state !== null) redirect.searchParams.set('state', pending.state);
  await handshakeReceipt(env, author, 'authorize', 303);
  // 303 guarantees a GET to the callback, never forwards the password POST.
  return new Response(null, { status: 303, headers: { Location: redirect.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

// Bounded, per-author CAS registry: one-time code exchange and rotating refresh.
// Expired grants discarded on exchange; no cleanup cron or new binding.
async function rotateGrant(env, auth, fromCode) {
  const { author, claims, key } = auth;
  const name = 'social/private/oauth/' + author + '.json';
  const stored = await env.FEED.get(name);
  const raw = stored ? await stored.json() : [];
  if (!Array.isArray(raw) || raw.length > MAX_GRANTS) throw Error('server_error');
  const entries = raw.filter(entry => entry.exp > now());
  const index = entries.findIndex(entry => entry.grant === claims.grant);
  if (fromCode ? index !== -1 : index < 0 || !timingSafeEqual(entries[index].jti, claims.jti)) return error('invalid_grant');
  if (fromCode && entries.length >= MAX_GRANTS) return error('temporarily_unavailable', 503);
  const iat = now(), exp = iat + REFRESH_TTL, jti = random();
  const common = { sub: author, aud: RESOURCE, scope: SCOPE, clientId: claims.clientId, grant: claims.grant, iat };
  const tokens = {
    access_token: await sign(prefix('at', author), { ...common, exp: iat + ACCESS_TTL }, key),
    refresh_token: await sign(prefix('rt', author), { ...common, jti, exp }, key),
    token_type: 'Bearer', expires_in: ACCESS_TTL, scope: SCOPE,
  };
  const entry = { grant: claims.grant, jti, exp };
  if (fromCode) entries.push(entry); else entries[index] = entry;
  const saved = await env.FEED.put(name, JSON.stringify(entries), {
    onlyIf: stored ? { etagMatches: stored.etag } : { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/json' },
  });
  if (!saved) return error('temporarily_unavailable', 503);
  if (fromCode) await handshakeReceipt(env, author, 'token', 200);
  return json(tokens);
}

async function exchange(request, env, secret, endpointRoot) {
  if (request.method !== 'POST') return error('invalid_request', 405);
  const p = new URLSearchParams(await body(request, 'application/x-www-form-urlencoded'));
  const clientId = p.get('client_id');
  if (!await client(clientId, secret)) return error('invalid_client', 401, 'Unknown client ID at token exchange.');
  if (!validResource(p.get('resource') ?? RESOURCE) || !scopeValid(p.get('scope'))) return error('invalid_target');
  const fromCode = p.get('grant_type') === 'authorization_code';
  if (!fromCode && p.get('grant_type') !== 'refresh_token') return error('unsupported_grant_type');
  const auth = await roleClaims(env, p.get(fromCode ? 'code' : 'refresh_token'), fromCode ? 'code' : 'rt');
  if (!auth || auth.claims.clientId !== clientId) return error('invalid_grant');
  if (fromCode) {
    const verifier = p.get('code_verifier') ?? '';
    if ((auth.claims.issuer ?? LEGACY_ISSUER) !== (endpointRoot === ROOT ? ISSUER : LEGACY_ISSUER) ||
        auth.claims.redirect !== p.get('redirect_uri') ||
        auth.claims.resource !== (p.get('resource') ?? auth.claims.resource) ||
        !/^[A-Za-z0-9._~-]{43,128}$/u.test(verifier) ||
        !timingSafeEqual(b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)))), auth.claims.challenge)) return error('invalid_grant');
  }
  return rotateGrant(env, auth, fromCode);
}

export async function handleOAuth(request, env) {
  const url = new URL(request.url);
  if (url.origin !== HUB_ORIGIN || !isOAuthRoute(url.pathname)) return error('invalid_request', 404);
  const secret = master(env);
  if (!secret) return error('temporarily_unavailable', 503);
  if ([PRM_ROOT, PRM, AS_META, LEGACY_AS_META].includes(url.pathname)) {
    if (request.method !== 'GET') return error('invalid_request', 405);
    if (url.pathname === PRM || url.pathname === PRM_ROOT) return json({
      resource: RESOURCE, resource_name: 'IBC editorial MCP', authorization_servers: [ISSUER],
      scopes_supported: [SCOPE], bearer_methods_supported: ['header'],
    });
    const legacy = url.pathname === LEGACY_AS_META;
    const issuer = legacy ? LEGACY_ISSUER : ISSUER;
    const endpoint = HUB_ORIGIN + (legacy ? LEGACY_ROOT : ROOT);
    return json({
      issuer, authorization_endpoint: endpoint + '/authorize', token_endpoint: endpoint + '/token',
      registration_endpoint: endpoint + '/register', scopes_supported: [SCOPE],
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: false,
    });
  }
  const endpointRoot = url.pathname.startsWith(LEGACY_ROOT + '/') ? LEGACY_ROOT : ROOT;
  try {
    if (url.pathname === endpointRoot + '/register') return await register(request, secret);
    if (url.pathname === endpointRoot + '/authorize') return await authorization(request, env, secret, endpointRoot);
    return await exchange(request, env, secret, endpointRoot);
  } catch {
    return error('invalid_request');
  }
}
