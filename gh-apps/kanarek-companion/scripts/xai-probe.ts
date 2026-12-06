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
    return Array.isArray(result.findings) && result.findings.some((item) => {
      const finding = record(item);
      return finding.path === 'math.js' && finding.line === 2 && finding.existing_code === 'return n - 1;';
    });
  } catch {
    return false;
  }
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
  if (!apiKey?.trim()) return { stage, ok: false, reason: 'key_missing' };
  const request = probeRequest(stage);
  try {
    const response = await fetcher(endpoint + request.path, {
      method: request.body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: request.body ? JSON.stringify(request.body) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return { stage, ok: false, rejection: await grokRejectionDiagnostic(response) };
    const payload = record(await response.json());
    const usage = usageSummary(payload);
    const ok = checkAnswer(stage, payload) && (usage.serverTools ?? 0) === 0;
    return { stage, ok, status: response.status, completed: payload.status === 'completed', usage };
  } catch {
    return { stage, ok: false, reason: 'transport_or_response_failure' };
  }
}

if (import.meta.main) {
  const [stage = 'models', flag, ...rest] = process.argv.slice(2);
  if (!stages.has(stage) || (flag !== undefined && flag !== '--live') || rest.length) {
    console.error('Usage: node scripts/xai-probe.ts [models|text|json|review] [--live]');
    process.exitCode = 2;
  } else if (flag !== '--live') {
    console.log(JSON.stringify({ stage, dryRun: true, request: probeRequest(stage as Stage) }, null, 2));
  } else {
    const result = await runXaiProbe(stage as Stage, process.env.XAI_API_KEY);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  }
}
