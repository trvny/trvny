import { GROK_CACHE_ID, GROK_REVIEW_SCHEMA } from '../../../core/xai-review.ts';
import { agenticReviewTarget, requestAgenticGrokReview } from './xai-review-agent.ts';
import { grokRejectionDiagnostic, grokResponseState } from './xai-review-diagnostics.ts';
import { GROK_REQUEST_BYTES, grokOutputLimit, grokUsage, jsonBytes } from './xai-review-context.ts';
import type { GithubGateway } from '../gptomek/github-gateway.ts';

type JsonObject = Record<string, unknown>;

export interface XaiReviewRpcResult {
  status: number;
  payload: JsonObject;
  retryAfter?: string;
  billed?: true;
  partial?: true;
}

function objectValue(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject : {};
}

function error(status: number, code: string, retryAfter?: string): XaiReviewRpcResult {
  // The router sees only HTTP status. Keep private failure reasons in logs.
  if (status >= 500) console.warn(JSON.stringify({ kanarekXaiReview: 'rpc_failed', status, code }));
  return { status, payload: { error: { code, message: code } },
    ...(retryAfter ? { retryAfter } : {}) };
}

export function grokReviewRequest(input: unknown): JsonObject | null {
  const value = objectValue(input);
  if (typeof value.model !== 'string' ||
    !/^grok-[a-z0-9][a-z0-9.-]{0,63}$/i.test(value.model) ||
    !Array.isArray(value.messages) ||
    value.messages.length < 1 || value.messages.length > 12 || value.stream === true ||
    JSON.stringify(value.messages).length > 1_800_000) return null;
  if (value.max_tokens !== undefined && (typeof value.max_tokens !== 'number'
    || !Number.isSafeInteger(value.max_tokens) || value.max_tokens < 1)) return null;
  const messages: JsonObject[] = [];
  for (const message of value.messages) {
    const item = objectValue(message);
    if (!['system', 'developer', 'user', 'assistant'].includes(String(item.role)) ||
      typeof item.content !== 'string') return null;
    messages.push({ role: item.role, content: item.content });
  }
  const reasoning = objectValue(value.reasoning);
  const effort = typeof reasoning.effort === 'string' &&
    ['low', 'medium', 'high', 'xhigh'].includes(reasoning.effort)
    ? reasoning.effort : 'high';
  const max_output_tokens = grokOutputLimit(value.max_tokens);
  return {
    model: value.model,
    store: false,
    prompt_cache_key: GROK_CACHE_ID,
    reasoning: { effort },
    max_output_tokens,
    input: messages,
    text: { format: {
      type: 'json_schema', name: 'kanarek_code_review',
      strict: true, schema: GROK_REVIEW_SCHEMA,
    } },
  };
}

export async function requestGrokReview(
  input: unknown,
  apiKey: string | undefined,
  fetcher: typeof fetch = fetch,
  deadlineAt = Date.now() + 240_000,
  gatewayForRepository?: (repository: string) => Promise<Pick<GithubGateway, 'read'>>,
): Promise<XaiReviewRpcResult> {
  const request = grokReviewRequest(input);
  if (!request) {
    console.warn(JSON.stringify({ kanarekXaiReview: 'local_request_rejected', status: 400 }));
    return error(400, 'invalid_review_request');
  }
  if (!apiKey) return error(503, 'xai_not_configured');
  const agentTarget = gatewayForRepository ? agenticReviewTarget(input) : null;
  if (agentTarget && gatewayForRepository) {
    let submitted = false;
    const trackedFetcher = ((url: RequestInfo | URL, init?: RequestInit) => {
      submitted = true;
      return fetcher(url, init);
    }) as typeof fetch;
    try {
      const gateway = await gatewayForRepository(agentTarget.repository);
      return await requestAgenticGrokReview(request, agentTarget, apiKey,
        gateway, trackedFetcher, deadlineAt);
    } catch (cause) {
      console.warn(JSON.stringify({ kanarekXaiReview: 'agent_failed', code:
        cause instanceof Error ? cause.name : 'unknown' }));
      // A GitHub setup failure never reached xAI, so the router may use a reserve.
      return error(502, submitted ? 'xai_agent_failed' : 'xai_agent_setup_failed');
    }
  }

  const timeLeft = deadlineAt - Date.now() - 5_000;
  if (!Number.isFinite(timeLeft) || timeLeft <= 0) return error(504, 'xai_deadline_expired');
  const body = JSON.stringify(request);
  const bytes = jsonBytes(body);
  if (bytes > GROK_REQUEST_BYTES) {
    console.warn(JSON.stringify({ kanarekXaiReview: 'local_context_rejected', requestBytes: bytes }));
    return error(413, 'xai_context_budget');
  }
  let upstream: Response;
  try {
    upstream = await fetcher('https://api.x.ai/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(240_000, timeLeft)),
    });
  } catch (cause) {
    const timeout = cause instanceof Error &&
      (cause.name === 'TimeoutError' || cause.name === 'AbortError');
    return error(502, timeout ? 'xai_timeout' : 'xai_network');
  }
  if (!upstream.ok) {
    const retryAfter = upstream.headers.get('retry-after') || undefined;
    console.warn(JSON.stringify({
      kanarekXaiReview: 'upstream_rejected', mode: 'direct',
      possiblyBilled: upstream.status === 403,
      ...await grokRejectionDiagnostic(upstream),
    }));
    return { ...error(upstream.status, `xai_http_${upstream.status}`, retryAfter),
      ...(upstream.status === 403 ? { billed: true as const } : {}) };
  }
  let data: JsonObject;
  try {
    data = objectValue(await upstream.json());
  } catch {
    return { ...error(502, 'xai_invalid_response'), billed: true };
  }
  const usage = grokUsage(data.usage);
  const model = typeof data.model === 'string' ? data.model : request.model;
  const requestedOutput = request.max_output_tokens;
  function logUsage(event: string): void {
    console.info(JSON.stringify({
      kanarekXaiReview: event, model, requestedOutput,
      ...grokResponseState(data), ...usage,
    }));
  }
  if (data.status !== 'completed' || !Array.isArray(data.output)) {
    logUsage('incomplete_usage');
    return { ...error(502, 'xai_incomplete'), billed: true };
  }
  const text = data.output.flatMap((entry) => {
    const content = objectValue(entry).content;
    return Array.isArray(content) ? content : [];
  }).map(objectValue).filter((part) => part.type === 'output_text' &&
    typeof part.text === 'string').map((part) => part.text as string).join('\n');
  if (!text.trim()) {
    logUsage('empty_response_usage');
    return { ...error(502, 'xai_empty_response'), billed: true };
  }
  logUsage('completed');
  return {
    status: 200,
    payload: {
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: text },
        finish_reason: 'stop' }],
      usage: {
        prompt_tokens: usage.inputTokens ?? 0,
        completion_tokens: usage.outputTokens ?? 0,
      },
    },
  };
}

// One direct Responses submission, no tool rounds, fallback or redirects.
export function requestGrokReviewOnce(
  input: unknown,
  apiKey: string | undefined,
  fetcher: typeof fetch = fetch,
  deadlineAt = Date.now() + 240_000,
): Promise<XaiReviewRpcResult> {
  const singleFetch: typeof fetch = (url, init) => fetcher(url, { ...init, redirect: 'error' });
  return requestGrokReview(input, apiKey, singleFetch, deadlineAt);
}
