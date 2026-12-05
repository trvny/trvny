import {
  addAccountAttentionOpenApi,
  handleAccountAttentionAction,
} from './specialists/account-attention.ts';
import {
  addAgentGuidanceOpenApi,
  handleAgentGuidanceAction,
} from './specialists/agents-guidance-actions.ts';
import {
  ANCHOR_OPENAPI_PATH,
  anchorStorageOpenApi,
  handleAnchorStorageAction,
  type AnchorStorageEnv,
} from './specialists/anchor-storage.ts';
import { addContext7OpenApi, handleContext7Action } from './specialists/context7-actions.ts';
import { addDocsOpenApi, handleDocsAction } from './specialists/docs-actions.ts';
import { addEngramOpenApi, handleEngramAction } from './specialists/engram-actions.ts';
import { addFeedseekOpenApi, handleFeedseekAction } from './specialists/feedseek-actions.ts';
import { handleSpecialistMcp, mcpManifest, MCP_PATH } from './specialists/mcp-adapter.ts';
import {
  addPackageIntelligenceOpenApi,
  handlePackageIntelligenceAction,
} from './specialists/package-intelligence.ts';
import { ReviewProviderCooldownStore } from '../../core/review-cooldown-store.ts';
import {
  handleReviewRouterViaService,
  type ReviewServiceEnv,
} from './companion/review-service.ts';
import type companion from './index.ts';
import { CommentProbeLock } from './index.ts';
import {
  actionFetch,
  customGptOpenApi,
  OperatorCheckpointStore,
  type GremlinRouterEnv,
} from './operator/gremlin-router.ts';
import type { Route } from './route.ts';
import { isObject, type JsonObject } from './tools/common.ts';
import { GithubActionError, githubGateway } from './gptomek/github-gateway.ts';
import { authorizeOperator } from './action-auth.ts';
import { json } from './json-response.ts';
import { CAPABILITY_PATH, HEALTH_PATH, OPENAPI_PATH, SMOKE_PATH } from './paths.ts';

export {
  actionFetch,
  CommentProbeLock,
  OperatorCheckpointStore,
  ReviewProviderCooldownStore,
};

// Env of the operator + companion segments below the gateway.
export type OperatorEnv = Parameters<typeof companion.fetch>[1] & GremlinRouterEnv;

interface WorkerVersionMetadataLike {
  id?: string;
  tag?: string;
  timestamp?: string;
}

export type GatewayEnv = OperatorEnv & ReviewServiceEnv & AnchorStorageEnv & {
  CF_VERSION_METADATA?: WorkerVersionMetadataLike;
  CONTEXT7_API_KEY?: string;
  ENGRAM_API_KEY?: string;
  FEEDSEEK_SERVICE?: { fetch: typeof fetch };
};

const RUNTIME_ROLE = 'shared-automation-worker';
const RUNTIME_SUBSYSTEMS = [
  'kanarek-companion',
  'gptomek-bridge',
  'gremlin-operator',
  'specialist-intelligence',
  'gremlin-storage',
] as const;
const SMOKE_REPOSITORY = 'trvny/trvny';
const REQUIRED_SMOKE_OPERATIONS = [
  'getOperatorBootstrap',
  'getOperatorCapabilities',
  'getCloudflareOverview',
  'searchDocs',
  'getDoc',
  'inspectPackage',
  'searchEngramMemory',
  'searchContext7Docs',
  'searchFeedseek',
  'fetchFeedseekEntry',
  'getRecentFeedseekEntries',
  'runOperatorAutopilot',
  'runOperatorSmokeTest',
  'orchestrateRelease',
] as const;

export function addCapabilityOpenApi(document: JsonObject): void {
  if (!isObject(document.paths)) document.paths = {};
  const paths = document.paths as JsonObject;
  paths[CAPABILITY_PATH] = {
    get: {
      operationId: 'getOperatorCapabilities',
      summary: 'Inspect the capabilities of the live Gremlin gateway',
      description:
        'Returns the serving Cloudflare Worker version plus operation IDs derived from this exact deployment OpenAPI. Use before long workflows when deployment state matters.',
      responses: {
        '200': {
          description: 'Live gateway capability manifest',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {},
              },
            },
          },
        },
      },
    },
  };
  paths[SMOKE_PATH] = {
    post: {
      operationId: 'runOperatorSmokeTest',
      summary: 'Run a harmless authenticated smoke test against the live operator',
      description:
        'Verifies trvny/GPTomek identity, private operator bootstrap, live capability metadata and a harmless trvny/trvny repository read. Performs no mutations.',
      responses: {
        '200': {
          description: 'Operator smoke test passed',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {},
              },
            },
          },
        },
      },
    },
  };
}

export function gatewayOpenApi(origin: string): JsonObject {
  const document = customGptOpenApi(origin);
  addDocsOpenApi(document);
  addEngramOpenApi(document);
  addContext7OpenApi(document);
  addFeedseekOpenApi(document);
  addPackageIntelligenceOpenApi(document);
  addCapabilityOpenApi(document);
  addAccountAttentionOpenApi(document);
  addAgentGuidanceOpenApi(document);
  return document;
}

export function operationIds(document: JsonObject): string[] {
  if (!isObject(document.paths)) return [];
  const ids = new Set<string>();
  for (const pathItem of Object.values(document.paths)) {
    if (!isObject(pathItem)) continue;
    for (const operation of Object.values(pathItem)) {
      if (!isObject(operation) || typeof operation.operationId !== 'string') continue;
      ids.add(operation.operationId);
    }
  }
  return [...ids].sort();
}

function workerVersion(metadata: WorkerVersionMetadataLike | undefined): JsonObject {
  return {
    id: typeof metadata?.id === 'string' ? metadata.id : null,
    tag: typeof metadata?.tag === 'string' ? metadata.tag : null,
    timestamp: typeof metadata?.timestamp === 'string' ? metadata.timestamp : null,
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function gatewayManifest(
  document: JsonObject,
  metadata: WorkerVersionMetadataLike | undefined,
): Promise<JsonObject> {
  const ids = operationIds(document);
  const info = isObject(document.info) ? document.info : {};
  return {
    manifestVersion: 1,
    service: 'kanarek-companion',
    runtimeRole: RUNTIME_ROLE,
    subsystems: [...RUNTIME_SUBSYSTEMS],
    workerVersion: workerVersion(metadata),
    openApi: {
      title: typeof info.title === 'string' ? info.title : null,
      version: typeof info.version === 'string' ? info.version : null,
      operationCount: ids.length,
      operationIds: ids,
      capabilityDigest: `sha256:${await sha256(ids.join('\n'))}`,
    },
    anchorAction: {
      path: ANCHOR_OPENAPI_PATH,
      operationIds: operationIds(anchorStorageOpenApi('https://example.invalid')),
      authentication: 'anchor-oauth',
    },
    mcp: mcpManifest(),
  };
}

function internalActionRequest(
  source: Request,
  pathname: string,
  method: 'GET' | 'POST',
  body?: JsonObject,
): Request {
  const url = new URL(source.url);
  url.pathname = pathname;
  url.search = '';
  const headers = new Headers(source.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new Request(url, {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
}

async function responseObject(response: Response): Promise<JsonObject | null> {
  try {
    const value = await response.clone().json();
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function smokeFailure(stage: string, response: Response, payload: JsonObject | null): Response {
  return json(
    {
      ok: false,
      stage,
      status: response.status,
      error: typeof payload?.error === 'string' ? payload.error : 'smoke_step_failed',
    },
    response.status >= 400 ? response.status : 502,
  );
}

async function capabilityResponse(request: Request, env: GatewayEnv): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const unauthorized = await authorizeOperator(githubGateway(request, env, actionFetch));
  if (unauthorized) return unauthorized;
  const document = gatewayOpenApi(new URL(request.url).origin);
  return json({ ok: true, ...(await gatewayManifest(document, env.CF_VERSION_METADATA)) });
}

async function operatorSmokeResponse(
  request: Request,
  env: GatewayEnv,
  below: Below,
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const identityResponse = await below(
    internalActionRequest(request, '/gpt-actions/whoami', 'GET'),
  );
  const identity = await responseObject(identityResponse);
  if (!identityResponse.ok || identity?.ok !== true) {
    return smokeFailure('identity', identityResponse, identity);
  }

  const bootstrapResponse = await below(
    internalActionRequest(request, '/gpt-actions/operator/bootstrap', 'POST', {
      repository: SMOKE_REPOSITORY,
    }),
  );
  const bootstrap = await responseObject(bootstrapResponse);
  if (!bootstrapResponse.ok || bootstrap?.ok !== true || !isObject(bootstrap.policy)) {
    return smokeFailure('bootstrap', bootstrapResponse, bootstrap);
  }

  const capabilitiesResponse = await capabilityResponse(
    internalActionRequest(request, CAPABILITY_PATH, 'GET'),
    env,
  );
  const capabilities = await responseObject(capabilitiesResponse);
  const openApi = isObject(capabilities?.openApi) ? capabilities.openApi : null;
  const worker = isObject(capabilities?.workerVersion) ? capabilities.workerVersion : null;
  const ids = Array.isArray(openApi?.operationIds)
    ? openApi.operationIds.filter((value): value is string => typeof value === 'string')
    : [];
  const missingOperations = REQUIRED_SMOKE_OPERATIONS.filter((operation) => !ids.includes(operation));
  if (
    !capabilitiesResponse.ok ||
    capabilities?.ok !== true ||
    typeof worker?.id !== 'string' ||
    missingOperations.length
  ) {
    return json(
      {
        ok: false,
        stage: 'capabilities',
        status: capabilitiesResponse.status,
        error: 'live_capability_manifest_invalid',
        missingOperations,
      },
      capabilitiesResponse.ok ? 502 : capabilitiesResponse.status,
    );
  }

  let repository: unknown;
  try {
    repository = await githubGateway(request, env, actionFetch).read(`/repos/${SMOKE_REPOSITORY}`);
  } catch (error) {
    if (!(error instanceof GithubActionError)) throw error;
    return json(
      { ok: false, stage: 'repository_read', status: error.status, error: error.code },
      error.status,
    );
  }
  if (
    !isObject(repository) ||
    repository.full_name !== SMOKE_REPOSITORY ||
    typeof repository.default_branch !== 'string'
  ) {
    return json(
      { ok: false, stage: 'repository_read', status: 200, error: 'smoke_step_failed' },
      502,
    );
  }

  const user = isObject(identity.user) ? identity.user : {};
  const bot = isObject(identity.bot) ? identity.bot : {};
  return json({
    ok: true,
    service: 'kanarek-companion',
    runtimeRole: RUNTIME_ROLE,
    subsystems: [...RUNTIME_SUBSYSTEMS],
    workerVersion: worker,
    capabilityDigest: openApi?.capabilityDigest ?? null,
    operationCount: openApi?.operationCount ?? ids.length,
    checks: {
      identity: {
        ok: true,
        user: typeof user.login === 'string' ? user.login : null,
        bot: typeof bot.login === 'string' ? bot.login : null,
      },
      bootstrap: {
        ok: true,
        policyVersion: bootstrap.policy.version ?? null,
        repository: SMOKE_REPOSITORY,
      },
      capabilities: {
        ok: true,
        requiredOperations: [...REQUIRED_SMOKE_OPERATIONS],
      },
      repositoryRead: {
        ok: true,
        repository: repository.full_name,
        defaultBranch: repository.default_branch,
      },
    },
  });
}

async function decoratedHealth(
  request: Request,
  env: GatewayEnv,
  below: Below,
): Promise<Response> {
  const response = await below(request);
  if (request.method === 'HEAD') return response;
  let body: JsonObject;
  try {
    const value = await response.clone().json();
    if (!isObject(value)) return response;
    body = value;
  } catch {
    return response;
  }
  const document = gatewayOpenApi(new URL(request.url).origin);
  const manifest = await gatewayManifest(document, env.CF_VERSION_METADATA);
  return json({
    ...body,
    gateway: manifest,
    cloudflare: {
      configured: Boolean(env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()),
    },
    specialists: {
      anchor: {
        configured: Boolean(env.GREMLIN_ANCHOR_FOLDER_ID?.trim()),
        auth: 'direct-oauth-action',
      },
      engram: { configured: Boolean(env.ENGRAM_API_KEY?.trim()) },
      context7: { configured: Boolean(env.CONTEXT7_API_KEY?.trim()) },
      feedseek: { configured: Boolean(env.FEEDSEEK_SERVICE) },
    },
  }, response.status);
}

type Below = (request: Request) => Promise<Response>;

// `below` dispatches to the operator + companion segments (see runtime.ts).
export interface GatewayContext {
  request: Request;
  env: GatewayEnv;
  below: Below;
}

function pathIs(request: Request, path: string): boolean {
  return new URL(request.url).pathname === path;
}

// Order matters: first match wins; unmatched requests fall through to `below`.
export const gatewayRoutes: readonly Route<GatewayContext>[] = [
  ({ request }) =>
    pathIs(request, ANCHOR_OPENAPI_PATH) && request.method === 'GET'
      ? json(anchorStorageOpenApi(new URL(request.url).origin))
      : null,
  ({ request, env }) =>
    pathIs(request, MCP_PATH)
      ? handleSpecialistMcp(request, env, githubGateway(request, env, actionFetch), actionFetch)
      : null,
  ({ request, env }) => handleReviewRouterViaService(request, env),
  ({ request }) =>
    pathIs(request, OPENAPI_PATH) && request.method === 'GET'
      ? json(gatewayOpenApi(new URL(request.url).origin))
      : null,
  ({ request, env }) =>
    pathIs(request, CAPABILITY_PATH) ? capabilityResponse(request, env) : null,
  ({ request, env, below }) =>
    pathIs(request, SMOKE_PATH) ? operatorSmokeResponse(request, env, below) : null,
  ({ request, env, below }) =>
    pathIs(request, HEALTH_PATH) && (request.method === 'GET' || request.method === 'HEAD')
      ? decoratedHealth(request, env, below)
      : null,
  ({ request, env }) => handleDocsAction(request, githubGateway(request, env, actionFetch)),
  ({ request, env }) => handleAnchorStorageAction(request, env, actionFetch),
  ({ request, env }) =>
    handlePackageIntelligenceAction(request, githubGateway(request, env, actionFetch), actionFetch),
  ({ request, env }) => handleFeedseekAction(request, env, githubGateway(request, env, actionFetch), actionFetch),
  ({ request, env }) => handleContext7Action(request, env, githubGateway(request, env, actionFetch), actionFetch),
  ({ request, env }) => handleEngramAction(request, env, githubGateway(request, env, actionFetch), actionFetch),
  ({ request, env, below }) =>
    handleAccountAttentionAction(request, below, githubGateway(request, env, actionFetch)),
  ({ request, env, below }) => handleAgentGuidanceAction(request, env, below),
];
