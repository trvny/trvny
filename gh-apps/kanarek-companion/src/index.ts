import {
  associatedPullRequestNumbers,
  refreshCompanion,
  type CompanionEnv,
  type CompanionResult,
  type CompanionTarget,
} from './companion/companion.ts';
import {
  checkInstallationAccess,
  GitHubApiError,
  type InstallationAccessCheck,
} from '../../core/github-app.ts';
import { bearerAuthorized } from '../../core/auth.ts';
import {
  dispatchRepositorySettingsBootstrap,
  repositoryCreated,
} from './companion/repository-bootstrap.ts';
import { dispatchGrokReview, grokDispatchTarget } from './companion/grok-review-dispatch.ts';
import {
  GPTOMEK_CONTROL_ISSUE,
  handleGptomekCommentControl,
  handleGptomekIssueControl,
  isGptomekControlIssueEvent,
} from './gptomek/gptomek-issue.ts';
import { GPTOMEK_CONTROL_REPOSITORY, isGptomekFallbackPullRequest } from './gptomek/gptomek-control.ts';
import { GPTOMEK_WEBHOOK_PATH, gptomekWebhookTarget, type GptomekWebhookEnv } from './gptomek/gptomek-webhook.ts';
import { hasAiProvider, hash } from './companion/quip.ts';
import type { FileScanState } from './companion/companion-file-scan.ts';
import {
  EVIDENCE_READ_PATH, companionEvidenceReader, isEvidenceKind, readCompanionEvidence,
} from './companion/companion-evidence-read.ts';
import { json } from './json-response.ts';
import { repositoryListAllows } from './tools/common.ts';
export { repositoryListAllows } from './tools/common.ts';
import { HEALTH_PATH, WEBHOOK_PATH } from './paths.ts';

interface Env extends CompanionEnv, GptomekWebhookEnv {
  COMPANION_LOCK: DurableObjectNamespace;
  GITHUB_WEBHOOK_SECRET: string;
  GROK_REVIEW_DISPATCH_ENABLED?: string;
  GROK_REVIEW_REPOSITORIES?: string;
}

interface WebhookMetadata {
  action: string | null;
  delivery: string | null;
  event: string | null;
  installationId: number | null;
  repository: string | null;
}

interface CompanionLockResponse {
  duplicate?: boolean;
  failure?: Record<string, unknown>;
  ok: boolean;
  queued?: boolean;
  result?: CompanionResult;
}

const MAX_BODY_BYTES = 1_048_576;
const GPTOMEK_WAKE_PATH = '/gptomek/wake';
const COMMENT_WINDOW_MS = 10 * 60 * 1_000;
const REVIEW_THREAD_WINDOW_MS = 15 * 1_000;
const FILE_SCAN_RESUME_MS = 5 * 1_000;
const FILE_SCAN_KEY = 'companion-file-scan-v1';
const PARTITION_EVIDENCE_KEY = 'companion-partition-evidence';
const FILE_SCAN_ATTEMPTS_KEY = 'companion-file-scan-attempts';
const FILE_SCAN_MAX_ATTEMPTS = 12;
const REFRESH_ATTEMPTS_KEY = 'companion-refresh-attempts';
const ATTEMPTED_DELIVERIES_KEY = 'companion-attempted-deliveries';
const ATTEMPTED_DELIVERIES_LIMIT = 4_096;
const REFRESH_MAX_ATTEMPTS = 6;
const REFRESH_RETRY_MS = 30 * 1_000;
const PENDING_TARGET_KEY = 'pending-target';
const PENDING_DELIVERIES_KEY = 'pending-deliveries';
const PROCESSED_DELIVERIES_KEY = 'processed-deliveries';
const GROK_DISPATCH_HEAD_KEY = 'grok-dispatched-head';
const SUPPORTED_EVENTS = new Set([
  'check_run',
  'check_suite',
  'installation',
  'installation_repositories',
  'issues',
  'ping',
  'pull_request',
  'pull_request_review',
  'pull_request_review_thread',
  'repository',
  'status',
  'workflow_run',
]);
const INSTALLATION_AUTH_ACTIONS = new Set([
  'created',
  'new_permissions_accepted',
  'unsuspend',
]);
const PULL_REQUEST_ACTIONS = new Set([
  'opened',
  'reopened',
  'synchronize',
  'ready_for_review',
  'converted_to_draft',
  'auto_merge_enabled',
  'auto_merge_disabled',
  'labeled',
  'unlabeled',
  'closed',
]);
const PULL_REQUEST_REVIEW_ACTIONS = new Set(['submitted', 'dismissed']);
const REVIEW_THREAD_ACTIONS = new Set(['resolved', 'unresolved']);
const CHECK_RUN_ACTIONS = new Set(['completed']);
const CHECK_SUITE_ACTIONS = new Set(['completed']);
const WORKFLOW_RUN_ACTIONS = new Set(['completed']);

function hexToBytes(value: string): ArrayBuffer | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < value.length; index += 2) {
    bytes[index / 2] = Number.parseInt(value.slice(index, index + 2), 16);
  }
  return bytes.buffer;
}

async function verifyWebhookSignature(
  secret: string,
  signatureHeader: string | null,
  payload: ArrayBuffer,
): Promise<boolean> {
  if (!secret || !signatureHeader?.startsWith('sha256=')) return false;
  const signature = hexToBytes(signatureHeader.slice('sha256='.length));
  if (!signature) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, signature, payload);
}

async function readLimitedBody(
  request: Request,
  limit = MAX_BODY_BYTES,
): Promise<ArrayBuffer | null> {
  if (!request.body) return new ArrayBuffer(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;

      total += value.byteLength;
      if (total > limit) {
        await reader.cancel('payload_too_large');
        return null;
      }

      const chunk = new Uint8Array(value.byteLength);
      chunk.set(value);
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

function webhookMetadata(
  request: Request,
  payload: Record<string, unknown>,
): WebhookMetadata {
  const repository = payload.repository as
    | { full_name?: unknown }
    | undefined;
  const installation = payload.installation as { id?: unknown } | undefined;
  return {
    delivery: request.headers.get('x-github-delivery'),
    event: request.headers.get('x-github-event'),
    action: typeof payload.action === 'string' ? payload.action : null,
    repository:
      typeof repository?.full_name === 'string' ? repository.full_name : null,
    installationId:
      typeof installation?.id === 'number' ? installation.id : null,
  };
}

export function repositoryAllowed(env: Env, repository: string | null): boolean {
  return repositoryListAllows(env.KANAREK_REPOSITORIES, repository);
}

function shouldCheckInstallation(metadata: WebhookMetadata): boolean {
  if (metadata.event === 'installation_repositories') return true;
  return (
    metadata.event === 'installation' &&
    metadata.action !== null &&
    INSTALLATION_AUTH_ACTIONS.has(metadata.action)
  );
}

function operationFailure(error: unknown): Record<string, unknown> {
  if (error instanceof GitHubApiError) {
    return { operation: error.operation, status: error.status };
  }
  if (error instanceof Error) return { reason: error.message };
  return { reason: 'unknown_error' };
}

async function authenticateInstallation(
  metadata: WebhookMetadata,
  env: Env,
): Promise<InstallationAccessCheck | null> {
  if (!shouldCheckInstallation(metadata)) return null;
  if (metadata.installationId === null) throw new Error('missing_installation_id');
  return checkInstallationAccess(
    env.GITHUB_APP_ID,
    env.GITHUB_PRIVATE_KEY,
    metadata.installationId,
  );
}

function validNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function pullNumbers(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const numbers = value
    .map((item) =>
      item && typeof item === 'object'
        ? validNumber((item as { number?: unknown }).number)
        : null,
    )
    .filter((item): item is number => item !== null);
  return [...new Set(numbers)];
}

function noGoblinLabel(payload: Record<string, unknown>): boolean {
  const label = payload.label as { name?: unknown } | undefined;
  return (
    typeof label?.name === 'string' &&
    label.name.trim().toLowerCase() === 'no-goblin'
  );
}

function gptomekControlEdit(
  metadata: WebhookMetadata,
  payload: Record<string, unknown>,
): boolean {
  const pr = payload.pull_request as
    | { body?: unknown; user?: { login?: unknown } }
    | undefined;
  return (
    metadata.action === 'edited' &&
    isGptomekFallbackPullRequest(metadata.repository, validNumber(payload.number)) &&
    pr?.user?.login === 'trvny' &&
    typeof pr.body === 'string' &&
    pr.body.includes('<!-- gptomek-command:')
  );
}

function isCompanionEvent(
  metadata: WebhookMetadata,
  payload: Record<string, unknown> = {},
): boolean {
  if (!metadata.event) return false;
  if (metadata.event === 'status') return true;
  if (!metadata.action) return false;
  if (metadata.event === 'issues') {
    return isGptomekControlIssueEvent(metadata, payload);
  }
  if (metadata.event === 'pull_request') {
    if (metadata.action === 'edited') {
      return gptomekControlEdit(metadata, payload);
    }
    if (['labeled', 'unlabeled'].includes(metadata.action)) {
      return noGoblinLabel(payload);
    }
    return PULL_REQUEST_ACTIONS.has(metadata.action);
  }
  if (metadata.event === 'pull_request_review') {
    return PULL_REQUEST_REVIEW_ACTIONS.has(metadata.action);
  }
  if (metadata.event === 'pull_request_review_thread') {
    return REVIEW_THREAD_ACTIONS.has(metadata.action);
  }
  if (metadata.event === 'check_run') {
    return CHECK_RUN_ACTIONS.has(metadata.action);
  }
  if (metadata.event === 'check_suite') {
    return CHECK_SUITE_ACTIONS.has(metadata.action);
  }
  if (metadata.event === 'workflow_run') {
    return WORKFLOW_RUN_ACTIONS.has(metadata.action);
  }
  return false;
}

async function companionTargets(
  metadata: WebhookMetadata,
  payload: Record<string, unknown>,
  env: Env,
): Promise<CompanionTarget[]> {
  if (
    !isCompanionEvent(metadata, payload) ||
    !metadata.delivery ||
    !metadata.event ||
    !metadata.repository ||
    !repositoryAllowed(env, metadata.repository) ||
    metadata.installationId === null
  ) {
    return [];
  }

  let numbers: number[] = [];
  let sha: string | null = null;

  if (metadata.event === 'issues') {
    const issue = payload.issue as { number?: unknown } | undefined;
    const direct = validNumber(issue?.number);
    numbers = direct ? [direct] : [];
  } else if (metadata.event === 'pull_request') {
    const direct = validNumber(payload.number);
    numbers = direct ? [direct] : [];
  } else if (metadata.event === 'pull_request_review' || metadata.event === 'pull_request_review_thread') {
    const pr = payload.pull_request as { number?: unknown } | undefined;
    const direct = validNumber(pr?.number);
    numbers = direct ? [direct] : [];
  } else if (metadata.event === 'workflow_run') {
    const run = payload.workflow_run as
      | { head_sha?: unknown; pull_requests?: unknown }
      | undefined;
    numbers = pullNumbers(run?.pull_requests);
    sha = typeof run?.head_sha === 'string' ? run.head_sha : null;
  } else if (metadata.event === 'check_suite') {
    const suite = payload.check_suite as
      | { head_sha?: unknown; pull_requests?: unknown }
      | undefined;
    numbers = pullNumbers(suite?.pull_requests);
    sha = typeof suite?.head_sha === 'string' ? suite.head_sha : null;
  } else if (metadata.event === 'check_run') {
    const run = payload.check_run as
      | { head_sha?: unknown; pull_requests?: unknown }
      | undefined;
    numbers = pullNumbers(run?.pull_requests);
    sha = typeof run?.head_sha === 'string' ? run.head_sha : null;
  } else if (metadata.event === 'status') {
    sha = typeof payload.sha === 'string' ? payload.sha : null;
  }

  if (!numbers.length && sha) {
    numbers = await associatedPullRequestNumbers(
      env,
      metadata.installationId,
      metadata.repository,
      sha,
    );
  }

  return numbers.map((pullRequestNumber) => ({
    delivery: metadata.delivery ?? '',
    installationId: metadata.installationId ?? 0,
    pullRequestNumber,
    repository: metadata.repository ?? '',
    sourceEvent: metadata.event ?? '',
  }));
}

function isCompanionTarget(value: unknown): value is CompanionTarget {
  const target = value as Partial<CompanionTarget> | null;
  return Boolean(
    target &&
      typeof target.delivery === 'string' &&
      target.delivery.length > 0 &&
      typeof target.installationId === 'number' &&
      Number.isInteger(target.installationId) &&
      target.installationId > 0 &&
      typeof target.pullRequestNumber === 'number' &&
      Number.isInteger(target.pullRequestNumber) &&
      target.pullRequestNumber > 0 &&
      typeof target.repository === 'string' &&
      /^[^/]+\/[^/]+$/.test(target.repository) &&
      typeof target.sourceEvent === 'string' &&
      target.sourceEvent.length > 0 &&
      (
        target.sourceEvent !== 'gptomek_comment' ||
        (
          typeof target.commentId === 'number' &&
          Number.isInteger(target.commentId) &&
          target.commentId > 0 &&
          (target.cleanupComment === undefined || typeof target.cleanupComment === 'boolean') &&
          (target.expectedCommentBodySha256 === undefined ||
            (typeof target.expectedCommentBodySha256 === 'string' && /^[a-f0-9]{64}$/.test(target.expectedCommentBodySha256)))
        )
      ),
  );
}

function shouldCoalesceTarget(target: CompanionTarget): boolean {
  if (target.sourceEvent === 'issues' || target.sourceEvent === 'gptomek_comment' || target.sourceEvent === 'review_job') return false;
  if (target.sourceEvent === 'pull_request_review_thread') return true;
  return !isGptomekFallbackPullRequest(target.repository, target.pullRequestNumber);
}

async function runTarget(target: CompanionTarget, env: Env): Promise<void> {
  const id = env.COMPANION_LOCK.idFromName(
    `${target.repository}#${target.pullRequestNumber}`,
  );
  const response = await env.COMPANION_LOCK.get(id).fetch(
    'https://kanarek-companion.internal/refresh',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(target),
    },
  );
  const payload = (await response.json()) as CompanionLockResponse;
  if (!response.ok || !payload.ok) {
    console.error(
      JSON.stringify({
        companion: 'failed',
        delivery: target.delivery,
        failure: payload.failure ?? {
          reason: `companion_lock_failed_${response.status}`,
        },
        pullRequestNumber: target.pullRequestNumber,
        repository: target.repository,
        sourceEvent: target.sourceEvent,
      }),
    );
    return;
  }

  console.log(
    JSON.stringify({
      companion: {
        changed: payload.result?.changed ?? false,
        commentId: payload.result?.commentId ?? null,
        duplicate: payload.duplicate ?? false,
        queued: payload.queued ?? false,
        quipSource: payload.result?.quipSource ?? null,
        state: payload.result?.state ?? null,
      },
      delivery: target.delivery,
      pullRequestNumber: target.pullRequestNumber,
      repository: target.repository,
      sourceEvent: target.sourceEvent,
    }),
  );
}

async function runCompanionEvent(
  metadata: WebhookMetadata,
  payload: Record<string, unknown>,
  env: Env,
): Promise<void> {
  try {
    const targets = await companionTargets(metadata, payload, env);
    await Promise.all(targets.map((target) => runTarget(target, env)));
    if (!targets.length) {
      console.log(
        JSON.stringify({
          companion: 'no_pull_requests',
          delivery: metadata.delivery,
          event: metadata.event,
          repository: metadata.repository,
        }),
      );
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        companion: 'failed',
        delivery: metadata.delivery,
        event: metadata.event,
        failure: operationFailure(error),
        repository: metadata.repository,
      }),
    );
  }
}

function scheduleCompanion(
  metadata: WebhookMetadata,
  payload: Record<string, unknown>,
  env: Env,
  ctx?: ExecutionContext,
): boolean {
  if (!isCompanionEvent(metadata, payload) || !repositoryAllowed(env, metadata.repository)) {
    return false;
  }
  const task = runCompanionEvent(metadata, payload, env);
  if (ctx) ctx.waitUntil(task);
  else void task;
  return true;
}

async function runRepositorySettingsBootstrap(
  repository: string,
  env: Env,
): Promise<void> {
  try {
    await dispatchRepositorySettingsBootstrap(
      repository,
      env,
      (input, init) => fetch(input, init),
    );
    console.log(JSON.stringify({
      repositoryBootstrap: 'dispatched',
      repository,
    }));
  } catch (error) {
    console.error(JSON.stringify({
      repositoryBootstrap: 'failed',
      repository,
      failure: operationFailure(error),
    }));
  }
}

function scheduleRepositorySettingsBootstrap(
  metadata: WebhookMetadata,
  env: Env,
  ctx?: ExecutionContext,
): boolean {
  if (!repositoryCreated(metadata) || !repositoryAllowed(env, metadata.repository)) {
    return false;
  }
  const task = runRepositorySettingsBootstrap(metadata.repository, env);
  if (ctx) ctx.waitUntil(task);
  else void task;
  return true;
}

function scheduleGrokReview(
  metadata: WebhookMetadata,
  payload: Record<string, unknown>,
  env: Env,
  ctx?: ExecutionContext,
): boolean {
  if (env.GROK_REVIEW_DISPATCH_ENABLED !== 'true') return false;
  const target = grokDispatchTarget(metadata.event, payload);
  if (!target || !repositoryListAllows(
    env.GROK_REVIEW_REPOSITORIES ?? env.KANAREK_REPOSITORIES,
    target.repository,
  )) return false;

  const task = (async () => {
    const id = env.COMPANION_LOCK.idFromName(`${target.repository}#${target.number}`);
    const response = await env.COMPANION_LOCK.get(id).fetch(
      'https://kanarek-companion.internal/grok-dispatch',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target, delivery: metadata.delivery }),
      },
    );
    if (!response.ok) {
      const reply = (await response.json().catch(() => null)) as
        | { failure?: { operation?: string; status?: number; reason?: string } }
        | null;
      console.error(JSON.stringify({
        grokReviewDispatch: 'failed',
        repository: target.repository,
        pullRequestNumber: target.number,
        status: response.status,
        githubOperation: reply?.failure?.operation ?? null,
        githubStatus: reply?.failure?.status ?? null,
        reason: typeof reply?.failure?.reason === 'string'
          ? reply.failure.reason.slice(0, 120)
          : null,
      }));
    } else {
      await response.body?.cancel();
    }
  })().catch((error) => {
    console.error(JSON.stringify({
      grokReviewDispatch: 'failed',
      repository: target.repository,
      pullRequestNumber: target.number,
      failure: operationFailure(error),
    }));
  });
  if (ctx) ctx.waitUntil(task);
  else void task;
  return true;
}

async function handleGptomekWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.GPTOMEK_WEBHOOK_SECRET) return json({ error: 'webhook_not_configured' }, 503);
  const body = await readLimitedBody(request);
  if (!body) return json({ error: 'payload_too_large' }, 413);
  if (!await verifyWebhookSignature(env.GPTOMEK_WEBHOOK_SECRET, request.headers.get('x-hub-signature-256'), body)) {
    return json({ error: 'invalid_signature' }, 401);
  }
  const event = request.headers.get('x-github-event');
  if (event === 'ping') return json({ accepted: true, event });
  if (env.GPTOMEK_WEBHOOK_PRIMARY !== 'true') return json({ accepted: true, queued: false, reason: 'standby' }, 202);
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { return json({ error: 'invalid_json' }, 400); }
  const target = await gptomekWebhookTarget(event, payload, env);
  if (!target) return json({ accepted: true, queued: false }, 202);
  if (!env.GPTOMEK_WEBHOOK_JOBS) return json({ error: 'webhook_jobs_not_configured' }, 503);
  try {
    const id = env.GPTOMEK_WEBHOOK_JOBS.idFromName(String(target.commentId));
    const result = await env.GPTOMEK_WEBHOOK_JOBS.get(id).fetch('https://gptomek-webhook.internal/enqueue', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(target),
    });
    if (!result.ok) return json({ error: 'webhook_enqueue_failed' }, 502);
    const receipt = await result.json() as { ok?: boolean; duplicate?: boolean };
    if (!receipt.ok) return json({ error: 'webhook_enqueue_unconfirmed' }, 502);
    return json({ accepted: true, queued: true, duplicate: receipt.duplicate === true }, 202);
  } catch (error) {
    console.error(JSON.stringify({ gptomek: 'webhook_enqueue_failed', commentId: target.commentId, failure: operationFailure(error) }));
    return json({ error: 'webhook_enqueue_failed' }, 502);
  }
}

async function handleWebhook(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return json({ error: 'payload_too_large' }, 413);
  }

  const body = await readLimitedBody(request);
  if (!body) return json({ error: 'payload_too_large' }, 413);

  const valid = await verifyWebhookSignature(
    env.GITHUB_WEBHOOK_SECRET,
    request.headers.get('x-hub-signature-256'),
    body,
  );
  if (!valid) return json({ error: 'invalid_signature' }, 401);

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as Record<
      string,
      unknown
    >;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }

  const metadata = webhookMetadata(request, payload);
  const supported =
    metadata.event !== null && SUPPORTED_EVENTS.has(metadata.event);
  let authentication: InstallationAccessCheck | null = null;

  try {
    authentication = await authenticateInstallation(metadata, env);
  } catch (error) {
    const failure = operationFailure(error);
    console.error(
      JSON.stringify({
        ...metadata,
        supported,
        authentication: 'failed',
        failure,
      }),
    );
    return json(
      {
        accepted: true,
        supported,
        delivery: metadata.delivery,
        event: metadata.event,
        authentication: {
          ok: false,
          error: 'installation_auth_failed',
          failure,
        },
      },
      202,
    );
  }

  const repositoryBootstrapScheduled = scheduleRepositorySettingsBootstrap(
    metadata,
    env,
    ctx,
  );
  const companionScheduled = scheduleCompanion(metadata, payload, env, ctx);
  const grokReviewScheduled = scheduleGrokReview(metadata, payload, env, ctx);
  console.log(
    JSON.stringify({
      ...metadata,
      supported,
      authentication: authentication
        ? {
            ok: true,
            repositoryCount: authentication.repositoryCount,
            expiresAt: authentication.expiresAt,
          }
        : null,
      companion: companionScheduled ? { scheduled: true } : null,
      repositoryBootstrap: repositoryBootstrapScheduled ? { scheduled: true } : null,
      grokReview: grokReviewScheduled ? { scheduled: true } : null,
    }),
  );

  return json(
    {
      accepted: true,
      supported,
      delivery: metadata.delivery,
      event: metadata.event,
      authentication: authentication
        ? {
            ok: true,
            repositoryCount: authentication.repositoryCount,
            expiresAt: authentication.expiresAt,
          }
        : null,
      companion: companionScheduled ? { scheduled: true } : null,
      repositoryBootstrap: repositoryBootstrapScheduled ? { scheduled: true } : null,
      grokReview: grokReviewScheduled ? { scheduled: true } : null,
    },
    202,
  );
}

function health(env: Env, method: string): Response {
  const webhookConfigured = Boolean(env.GITHUB_WEBHOOK_SECRET);
  const privateKeyConfigured = Boolean(env.GITHUB_PRIVATE_KEY);
  const appConfigured = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG);
  const companionLockConfigured = Boolean(env.COMPANION_LOCK);
  const quipBankConfigured = Boolean(env.KANAREK_QUIP_KV);
  const aiConfigured = hasAiProvider(env);
  const ready =
    webhookConfigured && privateKeyConfigured && appConfigured && companionLockConfigured;
  const response = json(
    {
      ok: ready,
      service: 'kanarek-companion',
      appId: env.GITHUB_APP_ID,
      appSlug: env.GITHUB_APP_SLUG,
      webhookConfigured,
      privateKeyConfigured,
      installationAuthConfigured: privateKeyConfigured && appConfigured,
      companionLockConfigured,
      quipBankConfigured,
      aiConfigured,
    },
    ready ? 200 : 503,
  );
  if (method === 'HEAD') {
    return new Response(null, {
      status: response.status,
      headers: response.headers,
    });
  }
  return response;
}


async function wakeGptomekControlIssue(request: Request, env: Env): Promise<Response> {
  let commentId: number | null = null;
  let cleanupComment = false;
  let expectedCommentBodySha256: string | undefined;
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (
      payload !== null &&
      (
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        (
          (payload as { commentId?: unknown }).commentId !== undefined &&
          (
            typeof (payload as { commentId?: unknown }).commentId !== 'number' ||
            !Number.isInteger((payload as { commentId?: number }).commentId) ||
            Number((payload as { commentId?: number }).commentId) <= 0
          )
        )
      )
    ) {
      return json({ ok: false, error: 'invalid_comment_id' }, 400);
    }
    const value = (payload as { commentId?: number; cleanup?: unknown } | null)?.commentId;
    const cleanup = (payload as { cleanup?: unknown } | null)?.cleanup;
    if (cleanup !== undefined && typeof cleanup !== 'boolean') {
      return json({ ok: false, error: 'invalid_cleanup_flag' }, 400);
    }
    commentId = typeof value === 'number' ? value : null;
    const digest = (payload as { bodySha256?: unknown } | null)?.bodySha256;
    if (digest !== undefined && (commentId === null || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
      return json({ ok: false, error: 'invalid_comment_digest' }, 400);
    }
    expectedCommentBodySha256 = typeof digest === 'string' ? digest : undefined;
    cleanupComment = cleanup === true;
    if (cleanupComment && commentId === null) {
      return json({ ok: false, error: 'cleanup_requires_comment_id' }, 400);
    }
  }

  const installationId = Number(env.GPTOMEK_INSTALLATION_ID);
  if (!Number.isInteger(installationId) || installationId <= 0) {
    return json({ ok: false, error: 'gptomek_not_configured' }, 503);
  }

  const target: CompanionTarget = {
    delivery: commentId === null
      ? `gptomek-wake:${crypto.randomUUID()}`
      // Re-wake a comment with a fresh delivery. The command ID checkpoint
      // remains the source of truth for idempotent replay and cleanup retries.
      : `gptomek-comment:${commentId}:${crypto.randomUUID()}`,
    installationId,
    pullRequestNumber: GPTOMEK_CONTROL_ISSUE,
    repository: GPTOMEK_CONTROL_REPOSITORY,
    sourceEvent: commentId === null ? 'issues' : 'gptomek_comment',
    ...(commentId === null ? {} : { commentId, ...(cleanupComment ? { cleanupComment } : {}),
      ...(expectedCommentBodySha256 ? { expectedCommentBodySha256 } : {}) }),
  };
  try {
    const id = env.COMPANION_LOCK.idFromName(
      `${target.repository}#${target.pullRequestNumber}`,
    );
    const response = await env.COMPANION_LOCK.get(id).fetch(
      'https://kanarek-companion.internal/refresh',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(target),
      },
    );
    const payload = (await response.json()) as CompanionLockResponse;
    if (!response.ok || !payload.ok) throw new Error(`companion_lock_${response.status}`);
    return json({
      ok: true,
      handled: payload.result?.changed ?? false,
      duplicate: payload.duplicate ?? false,
      state: payload.result?.state ?? null,
      commentBodySha256: payload.result?.commentBodySha256 ?? null,
      commentCleanup: payload.result?.commentCleanup ?? null,
      commandError: payload.result?.commandError ?? null,
    });
  } catch (error) {
    console.error(JSON.stringify({
      gptomek: 'wake_failed',
      failure: operationFailure(error),
    }));
    return json({ ok: false, error: 'gptomek_wake_failed' }, 502);
  }
}

export class CommentProbeLock {
  private readonly env: Env;
  private readonly state: DurableObjectState;
  private queue: Promise<void> = Promise.resolve();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405);
    }
    const path = new URL(request.url).pathname;
    if (path === EVIDENCE_READ_PATH) {
      try {
        const { target, head, kind } = await request.json<{ target?: unknown; head?: unknown; kind?: unknown }>();
        if (!isCompanionTarget(target) || !repositoryAllowed(this.env, target.repository) ||
            typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head) || !isEvidenceKind(kind)) {
          return json({ error: 'invalid_evidence_target' }, 400);
        }
        return await readCompanionEvidence(this.env, target, head, kind);
      } catch (error) {
        return json({ ok: false, failure: operationFailure(error) }, 502);
      }
    }
    if (path === '/grok-dispatch') {
      return this.enqueue(async () => {
        let input: unknown;
        try {
          input = await request.json();
        } catch {
          return json({ error: 'invalid_json' }, 400);
        }
        const message = input && typeof input === 'object' && !Array.isArray(input)
          ? input as Record<string, unknown>
          : {};
        const value = message.target && typeof message.target === 'object' && !Array.isArray(message.target)
          ? message.target as Record<string, unknown>
          : {};
        const repository = value.repository;
        const number = value.number;
        const headSha = value.head_sha;
        if (typeof repository !== 'string' ||
            !Number.isSafeInteger(number) || (number as number) < 1 ||
            typeof headSha !== 'string' || !/^[0-9a-f]{40}$/i.test(headSha) ||
            !repositoryListAllows(
              this.env.GROK_REVIEW_REPOSITORIES ?? this.env.KANAREK_REPOSITORIES,
              repository,
            )) {
          return json({ error: 'invalid_grok_target' }, 400);
        }
        const previous = await this.state.storage.get<{ headSha: string; delivery: string | null }>(
          GROK_DISPATCH_HEAD_KEY,
        );
        if (previous?.headSha === headSha) {
          return json({ ok: true, duplicate: true });
        }
        try {
          await dispatchGrokReview(
            { repository, number: number as number, head_sha: headSha },
            this.env,
          );
          await this.state.storage.put(GROK_DISPATCH_HEAD_KEY, {
            headSha,
            delivery: typeof message.delivery === 'string' ? message.delivery : null,
          });
          return json({ ok: true, duplicate: false });
        } catch (error) {
          return json({ ok: false, failure: operationFailure(error) }, 502);
        }
      });
    }

    let target: unknown;
    try {
      target = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    if (!isCompanionTarget(target)) {
      return json({ error: 'invalid_companion_target' }, 400);
    }
    if (!repositoryAllowed(this.env, target.repository)) {
      return json({ error: 'repository_not_enabled' }, 403);
    }

    if (shouldCoalesceTarget(target)) {
      return this.enqueue(() => this.queueCoalesced(target));
    }
    return this.enqueue(() => this.refreshNow(target));
  }

  async alarm(): Promise<void> {
    await this.enqueue(() => this.flushCoalesced());
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async queueCoalesced(target: CompanionTarget): Promise<Response> {
    const processed =
      (await this.state.storage.get<string[]>(PROCESSED_DELIVERIES_KEY)) ?? [];
    if (processed.includes(target.delivery)) {
      return json({ ok: true, duplicate: true, queued: false });
    }

    const pending =
      (await this.state.storage.get<string[]>(PENDING_DELIVERIES_KEY)) ?? [];
    const deadline = Date.now() + (target.sourceEvent === 'pull_request_review_thread'
      ? REVIEW_THREAD_WINDOW_MS
      : COMMENT_WINDOW_MS);
    const alarm = await this.state.storage.getAlarm();
    const entries = {
      [PENDING_TARGET_KEY]: target,
      [PENDING_DELIVERIES_KEY]: [
        target.delivery,
        ...pending.filter((delivery) => delivery !== target.delivery),
      ].slice(0, 64),
    };
    // No intervening await: DO storage batches writes into one atomic commit.
    // A failed alarm write must not leave a newly queued target without a wake.
    if (alarm === null || deadline < alarm) {
      await Promise.all([
        this.state.storage.setAlarm(deadline),
        this.state.storage.put(entries),
      ]);
    } else {
      await this.state.storage.put(entries);
    }
    return json({ ok: true, duplicate: false, queued: true });
  }

  private async refreshNow(target: CompanionTarget): Promise<Response> {
    const pendingTarget =
      await this.state.storage.get<CompanionTarget>(PENDING_TARGET_KEY);
    const pendingDeliveries = pendingTarget
      ? ((await this.state.storage.get<string[]>(PENDING_DELIVERIES_KEY)) ?? [])
      : [];

    const deliveries = [...new Set([target.delivery, ...pendingDeliveries])];
    const retryable = target.sourceEvent === 'review_job' && this.ordinaryRefresh(target);
    try {
      // A standalone review completion has no alarm retry until it is queued.
      // Persist its wake before fetching any evidence.
      if (retryable) await this.scheduleContinuation(target, deliveries, REFRESH_RETRY_MS);
      const payload = await this.performRefresh(target, deliveries);
      if ((pendingTarget || retryable) && !payload.queued) {
        await this.state.storage.delete([
          PENDING_TARGET_KEY,
          PENDING_DELIVERIES_KEY,
        ]);
        await this.state.storage.deleteAlarm();
      }
      return json(payload);
    } catch (error) {
      return json(
        {
          ok: false,
          failure: operationFailure(error),
        },
        502,
      );
    }
  }

  private async flushCoalesced(): Promise<void> {
    const target = await this.state.storage.get<CompanionTarget>(PENDING_TARGET_KEY);
    if (!target) return;
    const deliveries =
      (await this.state.storage.get<string[]>(PENDING_DELIVERIES_KEY)) ?? [
        target.delivery,
      ];

    const ordinary = this.ordinaryRefresh(target);
    try {
      // A consumed alarm cannot recover from eviction unless we leave a wake.
      if (ordinary) await this.scheduleContinuation(target, deliveries, REFRESH_RETRY_MS);
      const payload = await this.performRefresh(target, deliveries);
      if (!payload.queued) {
        await this.state.storage.delete([
          PENDING_TARGET_KEY,
          PENDING_DELIVERIES_KEY,
        ]);
        if (ordinary) await this.state.storage.deleteAlarm();
      }
      console.log(
        JSON.stringify({
          companion: {
            changed: payload.result?.changed ?? false,
            coalesced: true,
            commentId: payload.result?.commentId ?? null,
            deliveryCount: deliveries.length,
            duplicate: payload.duplicate ?? false,
            queued: payload.queued ?? false,
            quipSource: payload.result?.quipSource ?? null,
            state: payload.result?.state ?? null,
          },
          pullRequestNumber: target.pullRequestNumber,
          repository: target.repository,
          sourceEvent: target.sourceEvent,
        }),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          companion: 'coalesced_refresh_failed',
          deliveryCount: deliveries.length,
          failure: operationFailure(error),
          pullRequestNumber: target.pullRequestNumber,
          repository: target.repository,
          sourceEvent: target.sourceEvent,
        }),
      );
      if (!ordinary) throw error;
      // Explicit bounded retries, rather than relying on platform alarm retries.
      await this.scheduleContinuation(target, deliveries, REFRESH_RETRY_MS);
    }
  }

  private ordinaryRefresh(target: CompanionTarget): boolean {
    return target.sourceEvent !== 'issues' && target.sourceEvent !== 'gptomek_comment' &&
      !isGptomekFallbackPullRequest(target.repository, target.pullRequestNumber);
  }

  protected refresh(target: CompanionTarget, partitioned = false): Promise<CompanionResult> {
    return refreshCompanion(target, this.env, undefined, {
      load: () => this.state.storage.get<FileScanState>(FILE_SCAN_KEY),
      save: (state) => this.state.storage.put(FILE_SCAN_KEY, state),
      clear: async () => { await this.state.storage.delete(FILE_SCAN_KEY); },
    }, this.ordinaryRefresh(target) ? {
      read: partitioned ? companionEvidenceReader(this.env.COMPANION_LOCK, target) : undefined,
    } : undefined);
  }

  private async scheduleContinuation(
    target: CompanionTarget, deliveries: string[], delay = FILE_SCAN_RESUME_MS,
  ): Promise<void> {
    const deadline = Date.now() + delay;
    const alarm = await this.state.storage.getAlarm();
    const entries = {
      [PENDING_TARGET_KEY]: target,
      [PENDING_DELIVERIES_KEY]: deliveries.slice(0, 64),
    };
    if (alarm === null || deadline < alarm) {
      await Promise.all([this.state.storage.setAlarm(deadline), this.state.storage.put(entries)]);
    } else {
      await this.state.storage.put(entries);
    }
  }

  private async performRefresh(
    target: CompanionTarget,
    deliveryValues: string[],
  ): Promise<CompanionLockResponse> {
    const processed =
      (await this.state.storage.get<string[]>(PROCESSED_DELIVERIES_KEY)) ?? [];
    const deliveries = [...new Set(deliveryValues)].filter(
      (delivery) => !processed.includes(delivery),
    );
    if (!deliveries.length) {
      return { ok: true, duplicate: true };
    }

    const ordinary = this.ordinaryRefresh(target);
    let fileAttempts = ordinary ? (await this.state.storage.get<number>(FILE_SCAN_ATTEMPTS_KEY) ?? 0) : 0;
    let refreshAttempts = ordinary ? (await this.state.storage.get<number>(REFRESH_ATTEMPTS_KEY) ?? 0) : 0;
    const attempted = new Set(ordinary ? ((await this.state.storage.get<string[]>(ATTEMPTED_DELIVERIES_KEY)) ?? []) : []);
    const fingerprints = ordinary ? await Promise.all(deliveries.map(delivery => hash(delivery))) : [];
    let renew = false;
    if (ordinary && (fileAttempts >= FILE_SCAN_MAX_ATTEMPTS || refreshAttempts >= REFRESH_MAX_ATTEMPTS)) {
      if (attempted.size < ATTEMPTED_DELIVERIES_LIMIT && fingerprints.some(id => !attempted.has(id))) {
        // Keep history across queue eviction and budget renewal. At capacity,
        // fail closed: an absent ID is no longer proof of new work.
        renew = true;
        fileAttempts = 0;
        refreshAttempts = 0;
      }
    }
    let result: CompanionResult;
    if (ordinary && (fileAttempts >= FILE_SCAN_MAX_ATTEMPTS || refreshAttempts >= REFRESH_MAX_ATTEMPTS)) {
      const fileLimit = fileAttempts >= FILE_SCAN_MAX_ATTEMPTS;
      const state = fileLimit ? 'file-evidence-retry-exhausted' : 'refresh-retry-exhausted';
      console.warn(JSON.stringify({
        companion: state, fileAttempts, refreshAttempts,
        repository: target.repository, pullRequestNumber: target.pullRequestNumber,
      }));
      result = { changed: false, commentId: null, quipSource: 'preset', state };
    } else {
      if (ordinary) {
        const entries = {
          [REFRESH_ATTEMPTS_KEY]: refreshAttempts + 1,
          [ATTEMPTED_DELIVERIES_KEY]: [...new Set([...attempted, ...fingerprints])].slice(0, ATTEMPTED_DELIVERIES_LIMIT),
        };
        // Atomic DO storage batch: renewal cannot reset counters before
        // recording the delivery that earned the new budget.
        if (renew) {
          await Promise.all([
            this.state.storage.put(entries),
            this.state.storage.delete([FILE_SCAN_ATTEMPTS_KEY, FILE_SCAN_KEY, PARTITION_EVIDENCE_KEY]),
          ]);
        } else {
          await this.state.storage.put(entries);
        }
      }
      result = target.sourceEvent === 'issues'
        ? await handleGptomekIssueControl(target, this.env)
        : target.sourceEvent === 'gptomek_comment'
          ? await handleGptomekCommentControl(target, this.env)
          : await this.refresh(target, ordinary && Boolean(await this.state.storage.get(PARTITION_EVIDENCE_KEY)));
    }
    if (result.state === 'file-evidence-pending' || result.state === 'evidence-pending') {
      const progress: Record<string, number | boolean> = { [FILE_SCAN_ATTEMPTS_KEY]: fileAttempts + 1 };
      if (result.state === 'evidence-pending') progress[PARTITION_EVIDENCE_KEY] = true;
      // Successful batch/yield is not a transient refresh failure.
      await Promise.all([
        this.state.storage.put(progress),
        this.state.storage.delete(REFRESH_ATTEMPTS_KEY),
        this.scheduleContinuation(target, deliveries),
      ]);
      return { ok: true, duplicate: false, queued: true, result };
    }
    const completed = [
      ...deliveries,
      ...processed.filter((delivery) => !deliveries.includes(delivery)),
    ].slice(0, 64);
    // No intervening await: DO storage commits related writes atomically.
    // Never reset a spent budget without recording the terminal deliveries.
    if (ordinary) {
      await Promise.all([
        this.state.storage.put(PROCESSED_DELIVERIES_KEY, completed),
        this.state.storage.delete([
          FILE_SCAN_ATTEMPTS_KEY, REFRESH_ATTEMPTS_KEY, FILE_SCAN_KEY, PARTITION_EVIDENCE_KEY, ATTEMPTED_DELIVERIES_KEY,
        ]),
      ]);
    } else {
      await this.state.storage.put(PROCESSED_DELIVERIES_KEY, completed);
    }
    return { ok: true, duplicate: false, result };
  }
}

const worker = {
  async fetch(
    request: Request,
    env: Env,
    ctx?: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === HEALTH_PATH) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed' }, 405);
      }
      return health(env, request.method);
    }

    if (url.pathname === GPTOMEK_WAKE_PATH) {
      if (request.method !== 'POST') {
        return json({ error: 'method_not_allowed' }, 405);
      }
      if (!bearerAuthorized(request, env.GPTOMEK_WAKE_TOKEN)) {
        return json({ error: 'unauthorized' }, 401);
      }
      return wakeGptomekControlIssue(request, env);
    }

    if (url.pathname === GPTOMEK_WEBHOOK_PATH) {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      return handleGptomekWebhook(request, env);
    }

    if (url.pathname === WEBHOOK_PATH) {
      if (request.method !== 'POST') {
        return json({ error: 'method_not_allowed' }, 405);
      }
      return handleWebhook(request, env, ctx);
    }

    return json({ error: 'not_found' }, 404);
  },
};

export default worker;
export {
  COMMENT_WINDOW_MS,
  REVIEW_THREAD_WINDOW_MS,
  companionTargets,
  isCompanionEvent,
  readLimitedBody,
  shouldCoalesceTarget,
  verifyWebhookSignature,
  webhookMetadata,
};
