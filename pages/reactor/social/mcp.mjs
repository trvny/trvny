import { machineIdentity } from './identity.mjs';
import { oauthIdentity, oauthChallenge } from './oauth.mjs';
import { handshakeReceipt } from './handshake.mjs';
import { boundedText, isObject } from '../../../gh-apps/core/http-response.ts';
import { complete, discoverResult, isModernRequest, modernRequestError, withoutModernFields, MODERN_MCP_VERSION } from '../../../gh-apps/core/mcp-modern.ts';
import { withMcpSkills, skillsForRequest, skillsCapabilities, skillsExtensionEnabled, InvalidToolArgumentsError } from '../../../gh-apps/core/mcp-skills.ts';
import { AUTHORS, LANES, preparePost, DAILY_LIMIT, MIN_INTERVAL_MS } from './policy.mjs';
import { imageDigest, MAX_IMAGE_BYTES } from './media.mjs';
import { eligibility, socialHistory, publishPost, reconcilePost } from './ledger.mjs';
import { relayDigest } from './relay.mjs';
import { canPublishDigest, canEditDigest, callDigestTool, DIGEST_READ_TOOLS, DIGEST_WRITE_TOOL, DIGEST_EDIT_TOOL } from './digest.mjs';
import { withMcpApp } from '../../../gh-apps/core/mcp-app.ts';
import { consoleHtml } from './console.mjs';
import { BADGE_ORIGIN } from './authors.mjs';
import { reactorList, reactorGet, reactorPreview, reactorWrite } from './reactor-admin.mjs';
import { MEME_TEMPLATES } from '../templates.mjs';
import { OUTPUT_LANGUAGES } from '../languages.mjs';

const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const VERSIONS = [MODERN_MCP_VERSION, ...LEGACY];
const SERVER = { name: 'imperial-social', title: 'Imperial Broadcasting Corporation', version: '0.2.0',
  description: 'Editorial desk for Reactor and Bluesky.', websiteUrl: 'https://bartek.lol/shitpost/',
  icons: [{ src: 'https://bartek.lol/shitpost/favicon.svg', mimeType: 'image/svg+xml', sizes: ['any'] }] };
const INSTRUCTIONS = 'Read imperial-editorial skill. No visible genre labels; sign only via publisher. Preview then publish identical draft; skip weak ideas.';
const CAPABILITIES = { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };
const APP_URI = 'ui://ibc/console/v1';
const appsEnabled = url => !['0', 'false', 'off', 'no'].includes(new URL(url).searchParams.get('apps')?.trim().toLowerCase());
const MAX_BODY = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 16_384;
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
const encoder = new TextEncoder();
const schema = {
  type: 'object', additionalProperties: false, required: ['lane', 'text', 'language'],
  properties: { lane: { type: 'string', enum: LANES, description: 'Internal policy only; never add a category label to public text.' }, text: { type: 'string', maxLength: 4096 },
    language: { type: 'string' }, source: { type: 'string', maxLength: 1024 },
    image: { type: 'object', required: ['mimeType', 'base64', 'alt'], additionalProperties: false,
      properties: { mimeType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
        base64: { type: 'string', maxLength: Math.ceil(MAX_IMAGE_BYTES / 3) * 4 },
        alt: { type: 'string', maxLength: 1000 } } } },
};
const empty = { type: 'object', properties: {}, additionalProperties: false };
function tool(name, description, inputSchema, readOnlyHint) {
  return { name, title: name.replaceAll('_', ' '), description, inputSchema,
    annotations: { readOnlyHint, destructiveHint: false, idempotentHint: readOnlyHint, openWorldHint: !readOnlyHint } };
}
const contentSchema = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['kind', 'text'], properties: {
    kind: { type: 'string', const: 'text' }, title: { type: 'string', maxLength: 120 }, text: { type: 'string', maxLength: 2400 } } },
  { type: 'object', additionalProperties: false, required: ['kind', 'template', 'top_text', 'bottom_text'], properties: {
    kind: { type: 'string', const: 'meme' }, title: { type: 'string', maxLength: 120 },
    template: { type: 'string', enum: MEME_TEMPLATES.map(item => item.id) },
    top_text: { type: 'string', maxLength: 220 }, bottom_text: { type: 'string', maxLength: 220 },
    font: { type: 'string', enum: ['impact', 'notosans', 'kalam', 'titilliumweb'] }, color: { type: 'string', enum: ['white,black', 'yellow,black', 'black,white'] },
    layout: { type: 'string', enum: ['default', 'top'] } } },
] };
const hubSchema = { type: 'object', additionalProperties: false, required: ['content', 'language'], properties: {
  content: contentSchema, language: { type: 'string', enum: OUTPUT_LANGUAGES.map(item => item.code) },
  id: { type: 'string' }, revision: { type: 'string' },
} };
const READ = [
  tool('editorial_status', 'Publication status and limits.', empty, true),
  tool('reactor_list', 'Browse published Hub posts.', { type: 'object', additionalProperties: false, properties: {
    limit: { type: 'integer', minimum: 1, maximum: 20 }, cursor: { type: 'string' } } }, true),
  tool('reactor_get', 'Read post and edit revision.', { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } }, true),
  tool('reactor_preview', 'Preview Hub post or edit.', hubSchema, true),
  { ...tool('reactor_publish', 'Publish previewed Hub post.', { ...hubSchema,
    required: [...hubSchema.required, 'preview_digest'], properties: { content: contentSchema, language: hubSchema.properties.language, preview_digest: { type: 'string' } } }, false),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
  { ...tool('reactor_edit', 'Replace previewed Hub post revision.', { ...hubSchema,
    required: [...hubSchema.required, 'id', 'revision', 'preview_digest'], properties: { ...hubSchema.properties, preview_digest: { type: 'string' } } }, false),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } },
];
const WRITE = [tool('preview_post', 'Validate and sign draft.', schema, true),
  tool('publish_post', 'Publish the previewed draft publicly.', { ...schema,
    required: [...schema.required, 'preview_digest'], properties: { ...schema.properties, preview_digest: { type: 'string' } } }, false)];
const OWNER = [tool('reconcile_post', 'Resolve uncertain publication against Bluesky.', {
  type: 'object', required: ['rkey'], properties: { rkey: { type: 'string' } }, additionalProperties: false,
}, false)];

function draftArgs(input, publishing = false) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(schema.properties, key) && !(publishing && key === 'preview_digest'))) throw new Error('invalid_draft');
  const { lane, text, language, source, image } = input;
  let media;
  if (image !== undefined) {
    if (!isObject(image) || Object.keys(image).some(key => !['mimeType', 'base64', 'alt'].includes(key)) ||
        typeof image.base64 !== 'string' || image.base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.base64) || image.base64.length % 4 !== 0) throw new Error('invalid_image');
    media = { mimeType: image.mimeType, alt: image.alt, bytes: Uint8Array.from(atob(image.base64), char => char.charCodeAt(0)) };
  }
  return { lane, text, language, ...(source === undefined ? {} : { source }), ...(media ? { image: media } : {}) };
}
async function previewDigest(post) {
  return hash(encoder.encode(JSON.stringify({
    author: post.author, lane: post.lane, text: post.text, langs: post.langs,
    image: post.image ? { digest: await imageDigest(post.image), mimeType: post.image.mimeType, alt: post.image.alt } : null,
  })));
}

function result(value) { return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false }; }
function failure(error) {
  const code = error instanceof Error && /^[a-z][a-z0-9_]{2,80}$/u.test(error.message) ? error.message : 'social_operation_failed';
  const content = [{ type: 'text', text: code }];
  if (code === 'publication_failed_before_write' && error.reason) content.push({ type: 'text', text: 'reason: ' + error.reason });
  return { content, isError: true };
}

async function skillManifest(text) {
  const match = /^---\r?\nname: (imperial-editorial)\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n/u.exec(text);
  if (!match) throw new Error('invalid_editorial_skill');
  const uri = 'skill://imperial-editorial/SKILL.md';
  const bytes = encoder.encode(text);
  return { entries: [{ uri, frontmatter: { name: match[1], description: match[2] },
    resources: [{ uri, digest: 'sha256:' + await hash(bytes), size: bytes.length }] }],
    files: [{ uri, mimeType: 'text/markdown', text }] };
}

async function makeSurface(env, author, editorial, url, fetcher) {
  const digestTools = DIGEST_READ_TOOLS.map(([name, description, inputSchema]) => tool(name, description, inputSchema, true));
  if (canPublishDigest(env, author)) {
    const [name, description, inputSchema] = DIGEST_WRITE_TOOL;
    digestTools.push({ ...tool(name, description, inputSchema, false),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } });
  }
  if (canEditDigest(env, author)) {
    const [name, description, inputSchema] = DIGEST_EDIT_TOOL;
    digestTools.push({ ...tool(name, description, inputSchema, false),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } });
  }
  const tools = [...READ, ...(author === 'owner' ? OWNER : WRITE), ...digestTools];
  const manifest = await skillManifest(editorial);
  const surface = {
    serverInfo: SERVER, instructions: INSTRUCTIONS, tools: () => tools,
    hasTool: name => tools.some(item => item.name === name),
    async callTool(name, input) {
      try {
        if (name === 'editorial_status') {
          if (input !== undefined && (!isObject(input) || Object.keys(input).length)) throw new Error('invalid_arguments');
          return result({ author, enabled: env.BLUESKY_PUBLISH_ENABLED === 'true',
            maxPer24h: DAILY_LIMIT, minimumIntervalMs: MIN_INTERVAL_MS,
            hubPublishEnabled: env.IBC_HUB_PUBLISH_ENABLED === 'true', hubEditEnabled: env.IBC_HUB_EDIT_ENABLED === 'true',
            digestPublishEnabled: canPublishDigest(env, author), digestEditEnabled: canEditDigest(env, author),
            recent: await socialHistory(env.FEED, author === 'owner') });
        }
        if (name.startsWith('digest_')) {
          const value = await callDigestTool(env, author, name, input, fetcher);
          return { ...result(value), isError: value.ok === false };
        }
        if (name === 'reactor_list') return result(await reactorList(env, author, input));
        if (name === 'reactor_get') return result(await reactorGet(env, author, input));
        if (name === 'reactor_preview') return result(await reactorPreview(env, author, input, editorial));
        if (name === 'reactor_publish' || name === 'reactor_edit') {
          if (!isObject(input) || (name === 'reactor_edit') !== (input.id !== undefined)) throw new Error('invalid_arguments');
          return result(await reactorWrite(env, author, input, editorial));
        }
        if (name === 'reconcile_post' && author === 'owner') {
          if (!isObject(input) || Object.keys(input).length !== 1 || typeof input.rkey !== 'string' ||
              !/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/u.test(input.rkey)) throw new Error('invalid_arguments');
          return result(await reconcilePost(env, input.rkey, fetcher));
        }
        if (!AUTHORS.includes(author) || !['preview_post', 'publish_post'].includes(name)) throw new Error('unknown_tool');
        const publishing = name === 'publish_post';
        const post = preparePost(author, draftArgs(input, publishing));
        const digest = await previewDigest(post);
        if (!publishing) return result({ text: post.text, image: post.image ? { mimeType: post.image.mimeType, alt: post.image.alt } : null,
          digest, enabled: env.BLUESKY_PUBLISH_ENABLED === 'true', blocked: await eligibility(env.FEED, post) });
        if (input.preview_digest !== digest) throw new Error('preview_digest_mismatch');
        return result(await publishPost(env, post, fetcher));
      } catch (error) { return failure(error); }
    },
  };
  const skilled = withMcpSkills(surface, 'read_skill', manifest.entries, manifest.files);
  const enhanced = appsEnabled(url) ? withMcpApp(skilled, {
    name: 'ibc_console', uri: APP_URI, title: 'IBC editorial console', description: 'Open the editorial console.',
    modelLauncher: true, readTools: ['editorial_status', 'reactor_list', 'reactor_get', 'reactor_preview'],
    writeTools: ['reactor_publish', 'reactor_edit'], resourceDomains: [BADGE_ORIGIN], html: consoleHtml(),
  }) : skilled;
  return skillsForRequest(enhanced, url);
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}

async function handleMcp(request, env, editorial, author, payload, fetcher) {
  if (!isObject(payload) || payload.jsonrpc !== '2.0' || typeof payload.method !== 'string' ||
      (payload.id !== undefined && typeof payload.id !== 'string' && !Number.isInteger(payload.id)) ||
      (payload.params !== undefined && !isObject(payload.params))) return json(rpcError(null, -32600, 'Invalid request'), 400);
  const { id, method, params } = payload;
  if (id === undefined) {
    if (method.startsWith('notifications/')) return new Response(null, { status: 202 });
    return json(rpcError(null, -32600, 'Request ID required'), 400);
  }
  const modern = isModernRequest(request, payload, LEGACY);
  if (modern) {
    const error = modernRequestError(request, payload, [MODERN_MCP_VERSION], VERSIONS);
    if (error) return json(rpcError(id, error.code, error.message, error.data), error.status);
  }
  const requested = params?.protocolVersion;
  const version = modern ? MODERN_MCP_VERSION : method === 'initialize' ?
    (VERSIONS.includes(requested) ? requested : LEGACY[0]) : request.headers.get('mcp-protocol-version') || LEGACY[0];
  const send = value => json({ jsonrpc: '2.0', id, result: modern ? complete(value) : withoutModernFields(value) }, 200,
    { 'MCP-Protocol-Version': version });
  const capabilities = skillsCapabilities({ ...CAPABILITIES, extensions: { ...CAPABILITIES.extensions,
    ...(appsEnabled(request.url) ? { 'io.modelcontextprotocol/ui': {} } : {}) } }, skillsExtensionEnabled(request.url));
  if (method === 'initialize') return send({ protocolVersion: version, capabilities, serverInfo: SERVER, instructions: INSTRUCTIONS });
  if (method === 'server/discover') return send(discoverResult({ supportedVersions: VERSIONS, capabilities, serverInfo: SERVER, instructions: INSTRUCTIONS }));
  if (method === 'ping') return send({});
  const surface = await makeSurface(env, author, editorial, request.url, fetcher);
  if (method === 'tools/list') {
    const tools = surface.tools();
    await handshakeReceipt(env, author, 'tools-list', 200, tools.length);
    return send({ tools, ttlMs: 300_000, cacheScope: 'private' });
  }
  if (method === 'tools/call') {
    if (typeof params?.name !== 'string' || !surface.hasTool(params.name)) return json(rpcError(id, -32602, 'Unknown tool'));
    try {
      const result = await surface.callTool(params.name, params.arguments);
      if (params.name === 'editorial_status' && result.isError !== true) await handshakeReceipt(env, author, 'editorial-status', 200);
      return send(result);
    }
    catch (error) {
      return error instanceof InvalidToolArgumentsError ? json(rpcError(id, -32602, 'Invalid arguments')) : send(failure(error));
    }
  }
  const skill = surface.skills?.rpc(method, params);
  if (skill) return skill.error ? json({ jsonrpc: '2.0', id, ...skill }) : send(skill.result);
  return json(rpcError(id, -32601, 'Method not found'));
}

export async function handleSocialRequest(request, env, editorial, fetcher = fetch) {
  const url = new URL(request.url);
  const digest = url.pathname === '/shitpost/social/digest';
  if (url.origin !== 'https://bartek.lol') return json({ error: 'forbidden' }, 403);
  const author = machineIdentity(request, env) ?? (digest ? null : await oauthIdentity(request, env));
  if (request.headers.has('origin') && request.headers.get('origin') !== url.origin) {
    if (!digest) await handshakeReceipt(env, author, 'rejected', 403);
    return json({ error: 'forbidden' }, 403);
  }
  if (!author || (digest ? author !== 'digest' : author === 'digest')) return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': digest ? 'Bearer' : oauthChallenge(env) });
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
  if (!env.FEED) return json({ error: 'storage_unavailable' }, 503);
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers.get('Content-Type') || '')) return json({ error: 'unsupported_media_type' }, 415);
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY) return json({ error: 'request_too_large' }, 413);
  let payload;
  try { payload = JSON.parse(await boundedText(new Response(request.body), digest ? 16_384 : MAX_BODY, 'request_too_large')); }
  catch (error) {
    return error.code === 'request_too_large' ? json({ error: 'request_too_large' }, 413) :
      digest ? json({ error: 'invalid_json' }, 400) : json(rpcError(null, -32700, 'Parse error'), 400);
  }
  try {
    if (digest) {
      if (!isObject(payload) || Object.keys(payload).some(key => key !== 'date')) return json({ error: 'invalid_digest' }, 400);
      return json(await relayDigest(env, payload.date, fetcher));
    }
    const response = await handleMcp(request, env, editorial, author, payload, fetcher);
    const stage = payload?.method === 'initialize' ? 'initialize' :
      payload?.method === 'server/discover' ? 'discover' :
      payload?.method === 'tools/list' && response.status !== 200 ? 'tools-list' : null;
    if (stage) await handshakeReceipt(env, author, stage, response.status);
    return response;
  } catch (error) {
    return digest ? json({ error: failure(error).content[0].text }, 409) : json(rpcError(payload?.id, -32603, 'Internal error'), 500);
  }
}
