import { ToolError, type GitHubEnv } from './github.ts';
import { TOOLS, callTool } from './tools.ts';
import { MCP_PATH, challenge, handleOAuth, validAccessToken } from './oauth.ts';
import { InvalidToolArgumentsError, withMcpSkills } from '../../core/mcp-skills.ts';
import { entries, files } from '../.cache/mcp-skills.ts';

export interface Env extends GitHubEnv {
  // Shared secret: the OAuth access code and token-signing key, plus legacy
  // auth as the URL path or `Authorization: Bearer`.
  // Unset means every POST is rejected — this endpoint writes to GitHub.
  CLAUDIUSZ_MCP_TOKEN?: string;
}

interface RpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 16;
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SERVER_INFO = {
  name: 'claudiusz-mcp',
  title: 'Claudiusz69',
  version: '1.0.0',
  description: 'Comments, reactions and reviews on GitHub as claudiusz69[bot].',
};
const SKILL_TOOL = 'skill';
const INSTRUCTIONS =
  'GitHub comments, reactions, review replies, reviews, thread resolve and discussions as claudiusz69[bot]; ' +
  'commits and PRs are not here. Load skill claudiusz first (fallback: skill tool).';
const CAPABILITIES = { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };

// Shared SEP-2640 surface (gh-apps/core): native skills/* + resources/*, and the
// `skill` tool for hosts without native skill support. Only tool metadata is
// used here; GitHub tool calls stay in tools.ts.
const SKILLS = withMcpSkills(
  {
    serverInfo: {},
    instructions: INSTRUCTIONS,
    tools: () => [...TOOLS],
    hasTool: (name) => TOOLS.some((tool) => tool.name === name),
    callTool: () => Promise.reject(new Error('GitHub tools are dispatched by tools.ts')),
  },
  SKILL_TOOL,
  entries,
  files,
);

// Only legacy revisions are negotiated here (no server/discover), so the
// 2026-07-28 cache envelope never applies.
function legacyResult(result: unknown): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const { resultType: _type, ttlMs: _ttl, cacheScope: _scope, ...rest } = result as Record<string, unknown>;
  return rest;
}

function iconUrl(appId: string, size: number): string {
  return `https://avatars.githubusercontent.com/in/${encodeURIComponent(appId)}?s=${size}&v=4`;
}
const ICON_PATH = '/icon.png';
const FAVICON_PATH = '/favicon.ico';
const ICON_TTL_SECONDS = 86_400;
const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function serverIcons(origin: string, appId: string) {
  return [
    { src: iconUrl(appId, 120), sizes: ['120x120'] },
    { src: `${origin}${ICON_PATH}`, sizes: ['460x460'] },
  ];
}

function serverInfo(origin: string, appId: string) {
  return { ...SERVER_INFO, icons: serverIcons(origin, appId) };
}

function withServerMeta(result: unknown, origin: string, appId: string): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const record = result as Record<string, unknown>;
  const currentMeta =
    record._meta && typeof record._meta === 'object' && !Array.isArray(record._meta)
      ? (record._meta as Record<string, unknown>)
      : {};
  return {
    ...record,
    _meta: {
      ...currentMeta,
      'io.modelcontextprotocol/serverInfo': serverInfo(origin, appId),
    },
  };
}

const ok = (id: RpcRequest['id'], result: unknown, origin: string, appId: string) => ({
  jsonrpc: '2.0' as const,
  id: id ?? null,
  result: withServerMeta(result, origin, appId),
});
const err = (id: RpcRequest['id'], code: number, message: string) => ({
  jsonrpc: '2.0' as const,
  id: id ?? null,
  error: { code, message },
});

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

// Constant-time for equal lengths; the token has a fixed length, so leaking
// length says nothing.
export function secretsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Legacy auth: the token as the URL path (old tokenized connector URL;
// invocation logs are off in wrangler.jsonc for that reason) or as Bearer for
// curl. OAuth clients use /mcp with an access token instead (src/oauth.ts).
export function authorized(request: Request, env: Env): boolean {
  const expected = env.CLAUDIUSZ_MCP_TOKEN;
  if (!expected) return false;
  const header = request.headers.get('Authorization') ?? '';
  if (header.startsWith('Bearer ') && secretsMatch(header.slice(7), expected)) return true;
  let path = new URL(request.url).pathname.slice(1);
  try {
    path = decodeURIComponent(path);
  } catch {
    return false;
  }
  return secretsMatch(path, expected);
}

// Same-origin icon for the connector list, proxied from the app's own avatar
// so it follows the app instead of living as a binary in the repo.
async function icon(appId: string): Promise<Response> {
  const upstream = await fetch(iconUrl(appId, 460), {
    cf: { cacheTtl: ICON_TTL_SECONDS, cacheEverything: true },
  });
  if (!upstream.ok) return new Response('icon unavailable\n', { status: 502 });
  return new Response(upstream.body, {
    headers: {
      'Content-Type': upstream.headers.get('Content-Type') ?? 'image/png',
      'Cache-Control': `public, max-age=${ICON_TTL_SECONDS}`,
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function handleRpc(req: RpcRequest, env: Env, origin: string): Promise<object | null> {
  if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
    return err(null, -32600, 'Invalid request');
  }
  switch (req.method) {
    case 'initialize': {
      const requested = req.params?.protocolVersion;
      const protocolVersion =
        typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return ok(
        req.id,
        {
          protocolVersion,
          capabilities: CAPABILITIES,
          serverInfo: serverInfo(origin, env.CLAUDIUSZ_APP_ID),
          instructions: INSTRUCTIONS,
        },
        origin,
        env.CLAUDIUSZ_APP_ID,
      );
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return ok(req.id, {}, origin, env.CLAUDIUSZ_APP_ID);
    case 'tools/list':
      return ok(
        req.id,
        { tools: SKILLS.tools().map((tool) => ({ ...tool, icons: serverIcons(origin, env.CLAUDIUSZ_APP_ID) })) },
        origin,
        env.CLAUDIUSZ_APP_ID,
      );
    case 'tools/call': {
      const name = typeof req.params?.name === 'string' ? req.params.name : '';
      if (!SKILLS.hasTool(name)) return err(req.id, -32602, `Unknown tool: ${name}`);
      const rawArgs = req.params?.arguments;
      if (name === SKILL_TOOL) {
        try {
          return ok(req.id, await SKILLS.callTool(name, rawArgs), origin, env.CLAUDIUSZ_APP_ID);
        } catch (error) {
          if (!(error instanceof InvalidToolArgumentsError)) console.error(JSON.stringify({ tool: name, error: String(error) }));
          const text =
            error instanceof InvalidToolArgumentsError ? 'invalid skill arguments: uri must be a listed skill file' : 'internal error';
          return ok(req.id, { content: [{ type: 'text', text }], isError: true }, origin, env.CLAUDIUSZ_APP_ID);
        }
      }
      const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
      try {
        const result = await callTool(env, name, args);
        return ok(
          req.id,
          {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          },
          origin,
          env.CLAUDIUSZ_APP_ID,
        );
      } catch (error) {
        const message = error instanceof ToolError ? error.message : `internal error: ${String(error)}`;
        if (!(error instanceof ToolError)) console.error(JSON.stringify({ tool: name, error: String(error) }));
        return ok(
          req.id,
          { content: [{ type: 'text', text: message }], isError: true },
          origin,
          env.CLAUDIUSZ_APP_ID,
        );
      }
    }
    default: {
      const skill = SKILLS.skills?.rpc(req.method, req.params);
      if (skill && req.id !== undefined) {
        if ('error' in skill) {
          const error = skill.error as { code: number; message: string };
          return err(req.id, error.code, error.message);
        }
        return ok(req.id, legacyResult(skill.result), origin, env.CLAUDIUSZ_APP_ID);
      }
      return req.id === undefined ? null : err(req.id, -32601, `Method not found: ${req.method}`);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    const oauth = await handleOAuth(request, env.CLAUDIUSZ_MCP_TOKEN);
    if (oauth) return oauth;

    if (request.method === 'GET' || request.method === 'HEAD') {
      // Unauthenticated on purpose: connector lists fetch the icon anonymously.
      const pathname = new URL(request.url).pathname;
      if (pathname === ICON_PATH || pathname === FAVICON_PATH) return icon(env.CLAUDIUSZ_APP_ID);
      return new Response('claudiusz-mcp. MCP endpoint: POST /mcp (OAuth).\n', {
        headers: { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' },
      });
    }
    if (request.method !== 'POST') return json(err(null, -32600, 'Method not allowed'), 405);

    const url = new URL(request.url);
    const origin = url.origin;
    if (url.pathname === MCP_PATH) {
      const allowed =
        authorized(request, env) || (await validAccessToken(request, env.CLAUDIUSZ_MCP_TOKEN, origin));
      if (!allowed) return challenge(origin);
    } else if (!authorized(request, env)) {
      return json(err(null, -32001, 'Unauthorized'), 401, { 'WWW-Authenticate': 'Bearer realm="claudiusz-mcp"' });
    }

    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return json(err(null, -32600, 'Request too large'), 413);

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return json(err(null, -32700, 'Parse error'));
    }

    if (Array.isArray(payload)) {
      if (payload.length > MAX_BATCH) return json(err(null, -32600, 'Batch too large'), 413);
      const responses = (await Promise.all(payload.map((entry) => handleRpc(entry as RpcRequest, env, origin)))).filter(
        (entry): entry is object => entry !== null,
      );
      return responses.length ? json(responses) : new Response(null, { status: 202, headers: JSON_HEADERS });
    }

    const response = await handleRpc(payload as RpcRequest, env, origin);
    return response ? json(response) : new Response(null, { status: 202, headers: JSON_HEADERS });
  },
} satisfies ExportedHandler<Env>;
