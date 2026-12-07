import { GROK_PAID_MODEL, GROK_REVIEW_SCHEMA } from '../../core/xai-review.ts';
import { grokRejectionDiagnostic } from '../src/companion/xai-review-diagnostics.ts';

type Stage = 'models' | 'text' | 'json' | 'review';
type Json = Record<string, unknown>;

const stages = new Set<string>(['models', 'text', 'json', 'review']);
const endpoint = 'https://api.x.ai/v1';
const fixture = 'Review the following introduced bug. Function increment(n) must return n + 1.\nFile: math.js\nAdded line 2: return n - 1;\nReport one finding at math.js line 2, existing_code exactly "return n - 1;".';

function record(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
}

export function probeRequest(stage: Stage) {
  if (stage === 'models') return { path: '/models', body: undefined };
  const base = {
    model: GROK_PAID_MODEL, store: false, reasoning: { effort: 'low' },
    max_output_tokens: stage === 'review' ? 2048 : 1024,
  };
  if (stage === 'text') return { path: '/responses', body: { ...base, input: 'Reply with exactly OK.' } };
  const schema = stage === 'json'
    ? { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } }
    : GROK_REVIEW_SCHEMA;
  return {
    path: '/responses',
    body: {
      ...base, input: stage === 'json' ? 'Return an object with ok set to true.' : fixture,
      text: { format: { type: 'json_schema', name: stage === 'json' ? 'probe' : 'kanarek_code_review',
        strict: true, schema } },
    },
  };
}

function outputText(payload: Json): string {
  const output = Array.isArray(payload.output) ? payload.output : [];
  return output.flatMap((item) => {
    const content = record(item).content;
    return Array.isArray(content) ? content : [];
  }).map(record).filter((part) => part.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text).join('\n').trim();
}

function checkAnswer(stage: Stage, payload: Json): boolean {
  if (stage === 'models') {
    return Array.isArray(payload.data) && payload.data.some((item) => record(item).id === GROK_PAID_MODEL);
  }
  if (payload.status !== 'completed') return false;
  const text = outputText(payload);
  if (stage === 'text') return text === 'OK';
  try {
    const result = record(JSON.parse(text));
    if (stage === 'json') return result.ok === true && Object.keys(result).length === 1;
    return checkReview(result);
  } catch {
    return false;
  }
}

function checkReview(result: Json): boolean {
  if (Object.keys(result).length !== 2 || typeof result.summary !== 'string'
    || !Array.isArray(result.findings) || result.findings.length !== 1) return false;
  const finding = record(result.findings[0]);
  return Object.keys(finding).length === 6
    && ['high', 'medium', 'low'].includes(String(finding.severity))
    && finding.path === 'math.js' && finding.line === 2
    && finding.existing_code === 'return n - 1;'
    && typeof finding.title === 'string' && typeof finding.body === 'string';
}

function allowed(value: unknown, values: readonly string[]): string | null {
  return typeof value === 'string' && values.includes(value) ? value : null;
}

function responseState(payload: Json) {
  return {
    responseStatus: allowed(payload.status, ['completed', 'incomplete', 'failed', 'in_progress', 'queued', 'cancelled']),
    incompleteReason: allowed(record(payload.incomplete_details).reason,
      ['max_output_tokens', 'content_filter', 'max_tool_calls']),
    errorCode: allowed(record(payload.error).code,
      ['server_error', 'rate_limit_exceeded', 'invalid_prompt', 'invalid_request_error']),
  };
}

function nonnegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function usageSummary(payload: Json) {
  const usage = record(payload.usage);
  return {
    inputTokens: nonnegative(usage.input_tokens),
    cachedTokens: nonnegative(record(usage.input_tokens_details).cached_tokens),
    outputTokens: nonnegative(usage.output_tokens),
    reasoningTokens: nonnegative(record(usage.output_tokens_details).reasoning_tokens),
    costInUsdTicks: nonnegative(usage.cost_in_usd_ticks),
    serverTools: nonnegative(usage.num_server_side_tools_used),
  };
}

// Exactly one request per invocation. No production PR context or retries.
export async function runXaiProbe(stage: Stage, apiKey: string | undefined, fetcher: typeof fetch = fetch) {
  const key = apiKey?.trim();
  if (!key) return { stage, ok: false, reason: 'key_missing' };
  const request = probeRequest(stage);
  try {
    const response = await fetcher(endpoint + request.path, {
      method: request.body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: request.body ? JSON.stringify(request.body) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return { stage, ok: false, rejection: await grokRejectionDiagnostic(response) };
    const payload = record(await response.json());
    const usage = usageSummary(payload);
    const ok = checkAnswer(stage, payload) && (stage === 'models' || usage.serverTools === 0);
    return { stage, ok, status: response.status, ...responseState(payload), usage };
  } catch {
    return { stage, ok: false, reason: 'transport_or_response_failure' };
  }
}

function cliArgs(args: string[]) {
  const live = args.at(-1) === '--live';
  const positional = live ? args.slice(0, -1) : args;
  const stage = positional[0] ?? 'models';
  return positional.length <= 1 && stages.has(stage) ? { stage: stage as Stage, live } : null;
}

if (import.meta.main) {
  const args = cliArgs(process.argv.slice(2));
  if (!args) {
    process.stderr.write('Usage: node scripts/xai-probe.ts [models|text|json|review] [--live]\n');
    process.exitCode = 2;
  } else if (args.live) {
    const result = await runXaiProbe(args.stage, process.env.XAI_API_KEY);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  } else {
    process.stdout.write(`${JSON.stringify({ stage: args.stage, dryRun: true, request: probeRequest(args.stage) }, null, 2)}\n`);
  }
}
