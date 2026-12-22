import { bearerAuthorized } from '../../core/auth.ts';
import { GROK_PAID_MODEL } from '../../core/xai-review.ts';
import { prepareGroqFreeReview } from './groq-review.ts';
import {
  FREE_PROVIDER_IDS,
  isFreeReviewProvider,
  REVIEW_PROVIDER_EXCLUDE_HEADER,
  REVIEW_PROVIDER_ONLY_HEADER,
  REVIEW_ROUTER_CODE_REVIEW_MODEL,
  REVIEW_ROUTER_FREE_MODEL,
  REVIEW_ROUTER_JUDGE_MODEL,
  REVIEW_ROUTER_MODELS_PATH,
  REVIEW_ROUTER_QUIP_MODEL,
  REVIEW_ROUTER_SHITPOST_MODEL,
  REVIEW_ROUTER_PATH,
  REVIEW_ROUTER_PAID_ONCE_PATH,
  REVIEW_ROUTER_REVIEW_MODEL,
  REVIEW_ROUTER_PAID_MODEL,
  REVIEW_ROUTER_WORK_MODEL,
  REVIEW_BILLED_PROVIDER_HEADER,
} from '../../core/review-service-protocol.ts';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_FREE_PROBE_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_WORK_PROVIDER_TIMEOUT_MS = 5 * 60_000;
const REVIEW_TASK_MIN_PROVIDER_TIMEOUT_MS = 180_000;
// Free inference needs queueing + reasoning time; leave room for another model.
const REVIEW_PROVIDER_TIMEOUT_MS = 360_000;
const REVIEW_MODEL_ATTEMPT_CAP_MS = 180_000;
const FREE_PROVIDER_REQUEST_CAP = 3;
// Paid review: large context + high reasoning; same ceiling for every paid provider.
const PAID_REVIEW_PROVIDER_TIMEOUT_MS = 300_000;
const SHITPOST_TASK_MIN_PROVIDER_TIMEOUT_MS = 25 * 60_000;
const SHITPOST_MODEL_ATTEMPT_CAP_MS = 10 * 60_000;
const QUIP_PROVIDER_TIMEOUT_CAP_MS = 90_000;
const DEFAULT_QUOTA_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_TRANSIENT_COOLDOWN_MS = 30_000;
const MIN_COOLDOWN_MS = 1_000;
const MAX_COOLDOWN_MS = 30 * 60_000;
const SOFT_FAILURE_PREVIEW_BYTES = 8_192;
const DEFAULT_WORKERS_AI_DAILY_NEURONS = 10_000;
const MAX_WORKERS_AI_DAILY_NEURONS = 10_000;
const WORKERS_AI_INPUT_NEURONS_PER_MILLION = 5_500;
const WORKERS_AI_OUTPUT_NEURONS_PER_MILLION = 36_400;
const WORKERS_AI_HIDDEN_OUTPUT_TOKEN_FACTOR = 2;
const WORKERS_AI_RESERVATION_SAFETY_FACTOR = 1.25;
export const REVIEW_ROUTER_TUNING_DEFAULTS = {
  KANAREK_REVIEW_WORK_TIMEOUT_MS: '300000',
  KANAREK_REVIEW_WORKERS_AI_MAX_OUTPUT_TOKENS: '16384',
  KANAREK_REVIEW_REASONING_MIN_MAX_TOKENS: '16384',
  KANAREK_REVIEW_REASONING_EFFORT: 'high',
  KANAREK_REVIEW_VERCEL_HY3_TEMPERATURE: '0.9',
  KANAREK_REVIEW_VERCEL_HY3_TOP_P: '1',
  KANAREK_REVIEW_GROQ_REASONING_EFFORT: 'medium',
  KANAREK_REVIEW_DECISION_PROVIDER_ORDER: 'aihubmix,openrouter,qwencloud,vercel',
  KANAREK_REVIEW_DECISION_TIMEOUT_MS: '25000',
  KANAREK_REVIEW_DEEPSEEK_THINKING: 'enabled',
  KANAREK_REVIEW_DEEPSEEK_REASONING_EFFORT: 'high',
  KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS: '131072',
  KANAREK_REVIEW_MISTRAL_REASONING_EFFORT: 'high',
  KANAREK_REVIEW_MISTRAL_MAX_TOKENS: '65536',
  KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'standard',
  KANAREK_REVIEW_GEMINI_THINKING_LEVEL: 'high',
} as const;
const VERCEL_HY3_MODEL = 'tencent/hy3';
export { FREE_PROVIDER_IDS } from '../../core/review-service-protocol.ts';
type FreeReviewProviderId = (typeof FREE_PROVIDER_IDS)[number] | 'workers-ai';
type FreeTaskProfileId = 'general' | 'quip' | 'review' | 'judge' | 'shitpost';

const HIGH_REASONING_TASKS = new Set<FreeTaskProfileId>(['review', 'judge', 'shitpost']);
const VERCEL_REASONING_MODELS = new Set<string>([
  'recursive/flint-v1.1',
  'meta/muse-ember',
  'meituan/longcat-2.5',
  'inclusionai/ling-3.1-flash-1019',
  'minimax/minimax-m3.1-flash',
  'inception/mercury-3',
  'nvidia/nemotron-3.5-super-vl',
  'inclusionai/ling-3.1-flash',
  'xiaomi/mimo-v2.6-flash',
  'tencent/hy4-flash',
  'paperinstruments/ultramarine-1-flash',
  'thinkingmachines/inkling-2-small',
  'tencent/hy3',
  'alibaba/qwen3.8-omni-flash',
  'inclusionai/ling-3.1-flash-free',
  'poolside/laguna-s-2.1-free',
  'meta/muse-ember-1.1',
  'reflection/beam-contributor',
  'stealth/glyph-cluster',
]);
// Context/output limits from ai-gateway.vercel.sh/v1/models.
// Keep conservative output ceilings where a route has historically advertised less.
const VERCEL_MODEL_PROFILES = new Map<string, ModelProfile>([
  ['recursive/flint-v1.1', { contextTokens: 262_144, maxOutputTokens: 262_144 }],
  ['tencent/hy4-flash', { contextTokens: 1_024_000, maxOutputTokens: 64_000 }],
  ['meta/muse-ember', { contextTokens: 1_048_576, maxOutputTokens: 1_048_576 }],
  ['meta/muse-ember-1.1', { contextTokens: 1_048_576, maxOutputTokens: 1_048_576 }],
  ['reflection/beam-contributor', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['stealth/glyph-cluster', { contextTokens: 256_000, maxOutputTokens: 256_000 }],
  ['meituan/longcat-2.5', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['inclusionai/ling-3.1-flash-1019', { contextTokens: 1_000_000, maxOutputTokens: 262_144 }],
  ['minimax/minimax-m3.1-flash', { contextTokens: 1_000_000, maxOutputTokens: 524_288 }],
  ['inception/mercury-3', { contextTokens: 1_000_000, maxOutputTokens: 131_072 }],
  ['nvidia/nemotron-3.5-super-vl', { contextTokens: 1_048_576, maxOutputTokens: 262_144 }],
  ['nvidia/nemotron-3.5-lightning-free', { contextTokens: 1_000_000, maxOutputTokens: 65_000 }],
  ['inclusionai/ling-3.1-flash', { contextTokens: 262_144, maxOutputTokens: 32_768 }],
  ['xiaomi/mimo-v2.6-flash', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['paperinstruments/ultramarine-1-flash', { contextTokens: 1_048_576, maxOutputTokens: 131_000 }],
  ['thinkingmachines/inkling-2-small', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['tencent/hy3', { contextTokens: 262_144, maxOutputTokens: 262_144 }],
  ['alibaba/qwen3.8-omni-flash', { contextTokens: 1_000_000, maxOutputTokens: 131_072 }],
  ['alibaba/qwen3-coder-30b-a3b', { contextTokens: 262_144, maxOutputTokens: 8_192 }],
  ['mistral/mistral-5-nano', { contextTokens: 1_048_576, maxOutputTokens: 262_144 }],
  ['inclusionai/ling-3.1-flash-free', { maxOutputTokens: 32_768 }],
  ['poolside/laguna-s-2.1-free', { maxOutputTokens: 32_768 }],
]);
// openrouter.ai/api/v1/models: all pinned :free models accept `reasoning`.
const OPENROUTER_MODEL_PROFILES = new Map<string, ModelProfile>([
  ['baidu/ernie-5.5-flash-preview:free', { contextTokens: 1_024_000, maxOutputTokens: 921_600 }],
  ['thinkingmachines/inkling-2-small:free', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['particle-ai/particle-1:free', { contextTokens: 1_048_576, maxOutputTokens: 131_072 }],
  ['prime-intellect/intellect-4:free', { contextTokens: 1_048_576, maxOutputTokens: 131_072, efforts: ['low', 'high', 'max'] }],
  ['recursive/flint-v1.0:free', { contextTokens: 262_144, maxOutputTokens: 235_929 }],
  ['recursive/flint-v1.1:free', { contextTokens: 262_144, maxOutputTokens: 235_929 }],
  ['~recursive/flint-latest:free', { contextTokens: 262_144, maxOutputTokens: 235_929 }],
  ['google/gemma-4-31b-it:free', { contextTokens: 262_144, maxOutputTokens: 32_768 }],
  ['google/gemma-4-26b-a4b-it:free', { contextTokens: 262_144, maxOutputTokens: 32_768 }],
  ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', { contextTokens: 256_000, maxOutputTokens: 65_536 }],
  ['nvidia/nemotron-3.5-super-vl:free', { contextTokens: 1_000_000, maxOutputTokens: 131_072 }],
  ['dots-studio/dots-3-note-preview:free', { contextTokens: 512_000, maxOutputTokens: 460_800 }],
  ['nvidia/nemotron-3.5-lightning:free', { contextTokens: 1_000_000, maxOutputTokens: 65_536 }],
  ['cohere/north-mini-code:free', { contextTokens: 256_000, maxOutputTokens: 64_000 }],
  ['nvidia/nemotron-3-ultra-550b-a55b:free', { contextTokens: 1_000_000, maxOutputTokens: 65_536 }],
  // Reasoning is mandatory and only low/high/max are accepted.
  ['z-ai/glm-5.3:free', { contextTokens: 1_048_576, maxOutputTokens: 943_718, efforts: ['low', 'high', 'max'] }],
]);
const OPENROUTER_REASONING_MODELS = new Set<string>(OPENROUTER_MODEL_PROFILES.keys());
// OpenRouter rejects longer `models` fallback lists; the rest are tried individually.
const OPENROUTER_CHAIN_FALLBACKS = 3;
// Per-model limits from provider catalogs (aihubmix.com/api/v1/models, orcarouter /v1/models + docs).
// thinks: reasons by default, output budget must cover hidden reasoning or content comes back empty.
// efforts: accepted reasoning_effort values, low→high. Absent = never send reasoning_effort.
type ModelProfile = {
  contextTokens?: number;
  maxOutputTokens?: number;
  thinks?: boolean;
  efforts?: readonly string[];
};
const AIHUBMIX_MODEL_PROFILES = new Map<string, ModelProfile>([
  // K3 always thinks at max; other effort values rejected per AIHubMix K3 guide.
  ['coding-kimi-k3-free', { contextTokens: 1_048_576, thinks: true }],
  ['intellect-4-free', { contextTokens: 1_048_576, maxOutputTokens: 131_072, thinks: true }],
  ['coding-glm-5.3-free', {
    contextTokens: 1_048_576,
    maxOutputTokens: 131_072,
    thinks: true,
    efforts: ['low', 'high', 'max'],
  }],
  ['xiaomi-mimo-v2.6-pro-free', { contextTokens: 1_048_576, maxOutputTokens: 131_072, thinks: true }],
  ['coding-minimax-m3-free', { contextTokens: 1_000_000, maxOutputTokens: 524_288, thinks: true }],
  ['north-mini-code-free', { contextTokens: 256_000, maxOutputTokens: 64_000, efforts: ['none', 'high'] }],
  ['coding-glm-5.3-flash-free', {
    contextTokens: 1_000_000,
    maxOutputTokens: 131_072,
    thinks: true,
    efforts: ['low', 'high', 'max'],
  }],
  ['nemotron-3-ultra-550b-a55b-free', { contextTokens: 1_048_576, thinks: true }],
  // AIHubMix lists no limits for these; context from the model's OpenRouter listing.
  ['ernie-5.5-flash-preview-free', { contextTokens: 1_024_000, thinks: true }],
  ['particle-1-free', { contextTokens: 1_048_576, thinks: true }],
  ['glm-5.3-free', { contextTokens: 1_048_576, thinks: true }],
  ['flint-v1.0-free', { contextTokens: 262_144, thinks: true }],
  ['flint-v1.1-free', { contextTokens: 262_144, maxOutputTokens: 235_929, thinks: true }],
  ['coding-glm-5.4-free', { contextTokens: 1_048_576, thinks: true, efforts: ['low', 'high', 'max'] }],
  ['gemma-4-26b-a4b-it-free', { contextTokens: 262_144, efforts: ['minimal', 'high'] }],
  ['nemotron-3-nano-omni-30b-a3b-reasoning-free', { contextTokens: 262_144, thinks: true }],
  ['intern-s2-free', { contextTokens: 262_144 }],
  ['nemotron-3.5-super-vl-free', { contextTokens: 1_000_000, thinks: true }],
  ['nemotron-3.5-lightning-free', { contextTokens: 1_048_576, thinks: true }],
  ['xiaomi-mimo-v2.6-flash-free', { contextTokens: 1_048_576, maxOutputTokens: 131_072, thinks: true }],
  ['gemma-4-31b-it-free', { contextTokens: 262_144, efforts: ['minimal', 'high'] }],
  ['agents-a1-free', { contextTokens: 262_144 }],
  ['dots-3-note-preview-free', { contextTokens: 524_288, thinks: true }],
  ['lfm-2.5-2.6b-free', { contextTokens: 131_072, thinks: true }],
]);
const ORCAROUTER_MODEL_PROFILES = new Map<string, ModelProfile>([
  ['deepseek/deepseek-v4.1-flash-1214-free', {
    contextTokens: 1_048_576,
    maxOutputTokens: 384_000,
    thinks: true,
    efforts: ['low', 'medium', 'high'],
  }],
  ['deepseek/deepseek-v4.1-flash-free', {
    contextTokens: 1_000_000,
    maxOutputTokens: 384_000,
    thinks: true,
    efforts: ['low', 'high', 'max'],
  }],
  // GLM defaults to max effort unless low/high is sent.
  ['z-ai/glm-5.3-flash-free', {
    contextTokens: 1_000_000,
    maxOutputTokens: 128_000,
    thinks: true,
    efforts: ['low', 'high', 'max'],
  }],
  ['tencent/hy4-preview-free', {
    contextTokens: 1_048_576,
    maxOutputTokens: 64_000,
    thinks: true,
    efforts: ['low', 'high'],
  }],
  ['tencent/hy3-free', { contextTokens: 256_000, thinks: true, efforts: ['low', 'high'] }],
]);
const REASONING_EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const GROQ_GPT_OSS_CONTEXT_TOKENS = 131_072;
const GROQ_GPT_OSS_MAX_OUTPUT_TOKENS = 65_536;
const PROVIDER_CONTEXT_BYTES_PER_TOKEN = 1;
const PROVIDER_CONTEXT_SAFETY_TOKENS = 4_096;

// JSON routing counts as one binding against the Workers Free variable quota.
export function configuredRoutingList(
  routing: unknown,
  section: 'providerOrders' | 'taskModels' | 'decisionModels',
  key: string,
  task?: string,
): string[] | undefined {
  if (!routing || typeof routing !== 'object' || Array.isArray(routing)) return undefined;
  const group = (routing as Record<string, unknown>)[section];
  if (!group || typeof group !== 'object' || Array.isArray(group)) return undefined;
  let list: unknown = (group as Record<string, unknown>)[key];
  if (task !== undefined) {
    if (!list || typeof list !== 'object' || Array.isArray(list)) return undefined;
    list = (list as Record<string, unknown>)[task];
  }
  if (!Array.isArray(list)) return undefined;
  return [...new Set(list
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean))];
}

// Task preferences precede the general pool; an explicit empty list disables the pool.
function configuredTaskModels(
  env: ReviewRouterEnv,
  provider: 'AIHUBMIX' | 'ORCAROUTER' | 'OPENROUTER' | 'VERCEL' | 'OLLAMA',
  task: FreeTaskProfileId,
): string[] {
  const key = provider.toLowerCase();
  const selected = configuredRoutingList(env.KANAREK_REVIEW_ROUTING, 'taskModels', key, task);
  const general = configuredRoutingList(env.KANAREK_REVIEW_ROUTING, 'taskModels', key, 'general');
  if (selected !== undefined) {
    if (!selected.length || task === 'general') return selected;
    return [...new Set([...selected, ...(general ?? [])])];
  }
  if (general !== undefined) return general;
  const vars = env as unknown as Record<string, string | undefined>;
  const legacy = [
    vars[`KANAREK_REVIEW_${provider}_MODELS`],
    provider === 'AIHUBMIX' ? env.KANAREK_REVIEW_AIHUBMIX_MODEL : undefined,
    provider === 'OPENROUTER' ? env.KANAREK_OPENROUTER_MODELS : undefined,
  ].find((value) => value?.trim());
  return configuredModelList(legacy);
}

export const PAID_PROVIDER_IDS = ['xai', 'deepseek', 'gemini-flex', 'mistral'] as const;
type PaidReviewProviderId = (typeof PAID_PROVIDER_IDS)[number];
export type ReviewProviderBudgetClass = 'free-quota' | 'monthly-free-credit' | 'daily-neurons' | 'paid-reserve';
const REVIEW_PROVIDER_BUDGET_CLASS: Record<ReviewProviderId, ReviewProviderBudgetClass> = {
  aihubmix: 'free-quota',
  openrouter: 'free-quota',
  orcarouter: 'free-quota',
  ollama: 'free-quota',
  groq: 'free-quota',
  vercel: 'monthly-free-credit',
  'huggingface-publicai': 'free-quota',
  'gemini-standard': 'free-quota',
  deepseek: 'paid-reserve',
  'gemini-flex': 'paid-reserve',
  xai: 'paid-reserve',
  mistral: 'paid-reserve',
  'workers-ai': 'daily-neurons',
};
const GROQ_REASONING_EFFORTS = new Set(['low', 'medium', 'high']);
const GEMINI_MAX_OUTPUT_TOKENS = 65_536;
const GEMINI_THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high']);
// Retired promotional IDs return model_retired even if a stale config lists them.
const AIHUBMIX_RETIRED_FREE_MODELS = new Set([
  'qwen3.8-max-free',
  'qwen3.8-flash-free',
]);
const AIHUBMIX_RETRYABLE_MESSAGES = [
  'to prevent abuse of free resources',
  'accounts that have not been recharged can only try',
  'increase the free quota after recharging',
] as const;

export interface ReviewRouterEnv {
  AI?: Ai;
  KANAREK_REVIEW_ROUTER_TOKEN?: string;
  AIHUBMIX_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  QWEN_API_KEY?: string;
  ORCAROUTER_API_KEY?: string;
  OLLAMA_API_KEY?: string;
  GROQ_API_KEY?: string;
  AI_GATEWAY_API_KEY?: string;
  HUGGINGFACE_API_KEY?: string;
  DEEPSEEK_API_KEY?: string;
  MISTRAL_API_KEY?: string;
  GEMINI_API_KEY?: string;
  XAI_REVIEW_RPC?: {
    completeReview(input: Record<string, unknown>, deadlineAt: number): Promise<XaiRpcResult>;
    completeReviewOnce?(input: Record<string, unknown>, deadlineAt: number): Promise<XaiRpcResult>;
  };
  KANAREK_REVIEW_ROUTER_TIMEOUT_MS?: string;
  KANAREK_REVIEW_WORK_TIMEOUT_MS?: string;
  KANAREK_REVIEW_FREE_PROBE_TIMEOUT_MS?: string;
  KANAREK_REVIEW_PROVIDER_ORDER?: string;
  KANAREK_REVIEW_ROUTING?: unknown;
  KANAREK_REVIEW_DECISION_PROVIDER_ORDER?: string;
  KANAREK_REVIEW_DECISION_TIMEOUT_MS?: string;
  KANAREK_REVIEW_PAID_PROVIDER_ORDER?: string;
  KANAREK_REVIEW_XAI_MODEL?: string;
  KANAREK_REVIEW_XAI_REASONING_EFFORT?: string;
  KANAREK_REVIEW_WORKERS_AI_ENABLED?: string;
  KANAREK_REVIEW_WORKERS_AI_DAILY_NEURONS?: string;
  KANAREK_REVIEW_WORKERS_AI_MODEL?: string;
  KANAREK_REVIEW_WORKERS_AI_MAX_OUTPUT_TOKENS?: string;
  KANAREK_REVIEW_AIHUBMIX_MODELS?: string;
  KANAREK_REVIEW_AIHUBMIX_MODEL?: string;
  KANAREK_REVIEW_ORCAROUTER_MODELS?: string;
  KANAREK_REVIEW_OLLAMA_MODELS?: string;
  KANAREK_REVIEW_GROQ_MODEL?: string;
  KANAREK_REVIEW_GROQ_REASONING_EFFORT?: string;
  KANAREK_REVIEW_VERCEL_MODELS?: string;
  KANAREK_REVIEW_REASONING_MIN_MAX_TOKENS?: string;
  KANAREK_REVIEW_REASONING_EFFORT?: string;
  KANAREK_REVIEW_VERCEL_HY3_TEMPERATURE?: string;
  KANAREK_REVIEW_VERCEL_HY3_TOP_P?: string;
  KANAREK_REVIEW_HUGGINGFACE_MODEL?: string;
  KANAREK_REVIEW_DEEPSEEK_MODEL?: string;
  KANAREK_REVIEW_DEEPSEEK_THINKING?: string;
  KANAREK_REVIEW_DEEPSEEK_REASONING_EFFORT?: string;
  KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS?: string;
  KANAREK_REVIEW_MISTRAL_MODEL?: string;
  KANAREK_REVIEW_MISTRAL_REASONING_EFFORT?: string;
  KANAREK_REVIEW_MISTRAL_MAX_TOKENS?: string;
  KANAREK_REVIEW_GEMINI_MODEL?: string;
  KANAREK_REVIEW_GEMINI_SERVICE_TIER?: string;
  KANAREK_REVIEW_GEMINI_THINKING_LEVEL?: string;
  KANAREK_REVIEW_COOLDOWNS?: DurableObjectNamespace;
  KANAREK_REVIEW_QUOTA_COOLDOWN_MS?: string;
  KANAREK_REVIEW_TRANSIENT_COOLDOWN_MS?: string;
  KANAREK_REVIEW_OPENROUTER_MODELS?: string;
  KANAREK_OPENROUTER_MODELS?: string;
}

type JsonObject = Record<string, unknown>;

type ReviewProviderId = 'aihubmix' | 'openrouter' | 'orcarouter' | 'ollama' | 'groq' | 'gemini-standard' | 'vercel' | 'huggingface-publicai' | 'deepseek' | 'gemini-flex' | 'xai' | 'mistral' | 'workers-ai';
export type ProviderCooldownId =
  | ReviewProviderId
  | 'aihubmix-decision'
  | 'openrouter-decision'
  | 'qwencloud-decision'
  | 'vercel-decision'
  // One model of a multi-model provider.
  | `${ReviewProviderId}#${string}`;

export const REVIEW_PROVIDER_IDS: ReadonlySet<string> = new Set<ReviewProviderId>([
  'aihubmix',
  'openrouter',
  'orcarouter',
  'ollama',
  'groq',
  'vercel',
  'huggingface-publicai',
  'gemini-standard',
  'deepseek',
  'gemini-flex',
  'xai',
  'mistral',
  'workers-ai',
]);

// Comma-separated so a caller can sweep the pool one provider at a time; a
// single id (the judge's independence exclusion) is the one-element case.
export function excludedProviders(request: Request): ReadonlySet<ReviewProviderId> {
  const excluded = new Set<ReviewProviderId>();
  for (const raw of request.headers.get(REVIEW_PROVIDER_EXCLUDE_HEADER)?.split(',') ?? []) {
    const value = raw.trim().toLowerCase();
    if (REVIEW_PROVIDER_IDS.has(value)) excluded.add(value as ReviewProviderId);
  }
  return excluded;
}

type ReviewProvider = {
  id: ReviewProviderId;
  url: string;
  model: string;
  fallbackModels?: readonly string[];
  apiKey: (env: ReviewRouterEnv) => string | undefined;
  headers?: Record<string, string>;
  requestFields?: JsonObject;
  timeoutMs?: number;
  protocol?: 'openai-chat' | 'gemini-interactions';
};

export type ProviderCooldown = {
  until: number;
  category: string;
};
const COOLDOWN_INTERNAL_ORIGIN = 'https://review-cooldown.internal';
function validProviderCooldown(value: unknown): value is ProviderCooldown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const cooldown = value as Partial<ProviderCooldown>;
  return (
    typeof cooldown.until === 'number' &&
    Number.isFinite(cooldown.until) &&
    typeof cooldown.category === 'string' &&
    cooldown.category.length > 0 &&
    cooldown.category.length <= 64
  );
}

function configuredModelList(raw: string | undefined): string[] {
  return [...new Set(raw?.split(',').map((value) => value.trim()).filter(Boolean) ?? [])];
}

export function reviewRouterTaskProfile(model: unknown): FreeTaskProfileId {
  if (model === REVIEW_ROUTER_QUIP_MODEL) return 'quip';
  if (
    model === REVIEW_ROUTER_CODE_REVIEW_MODEL ||
    model === REVIEW_ROUTER_REVIEW_MODEL ||
    model === REVIEW_ROUTER_PAID_MODEL
  ) return 'review';
  if (model === REVIEW_ROUTER_JUDGE_MODEL) return 'judge';
  if (model === REVIEW_ROUTER_SHITPOST_MODEL) return 'shitpost';
  return 'general';
}

function validatedCompletionContract(model: unknown): boolean {
  return model === REVIEW_ROUTER_FREE_MODEL ||
    model === REVIEW_ROUTER_QUIP_MODEL ||
    model === REVIEW_ROUTER_CODE_REVIEW_MODEL ||
    model === REVIEW_ROUTER_JUDGE_MODEL ||
    model === REVIEW_ROUTER_SHITPOST_MODEL ||
    model === REVIEW_ROUTER_REVIEW_MODEL ||
    model === REVIEW_ROUTER_PAID_MODEL ||
    model === REVIEW_ROUTER_WORK_MODEL;
}

function configuredText(raw: string | undefined, fallback: string): string {
  return raw?.trim() || fallback;
}

function configuredGroqReasoningEffort(raw: string | undefined, fallback: string): string {
  const normalized = raw?.trim().toLowerCase();
  return normalized && GROQ_REASONING_EFFORTS.has(normalized) ? normalized : fallback;
}

function configuredGeminiThinkingLevel(raw: string | undefined): string {
  const fallback = REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_GEMINI_THINKING_LEVEL;
  const normalized = raw?.trim().toLowerCase();
  return normalized && GEMINI_THINKING_LEVELS.has(normalized) ? normalized : fallback;
}

function geminiUsesFreeTier(env: ReviewRouterEnv): boolean {
  return configuredText(
    env.KANAREK_REVIEW_GEMINI_SERVICE_TIER,
    REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_GEMINI_SERVICE_TIER,
  ).toLowerCase() !== 'flex';
}

function groqSupportsReasoningEffort(model: string): boolean {
  return /(?:^|\/)gpt-oss(?:-|$)/i.test(model) || /^qwen\/qwen3\.8-27b$/i.test(model);
}

function configuredReasoningMinimumMaxTokens(env: ReviewRouterEnv): number {
  return configuredInteger(
    env.KANAREK_REVIEW_REASONING_MIN_MAX_TOKENS,
    Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_REASONING_MIN_MAX_TOKENS),
    1,
    131_072,
  );
}

function configuredReasoningEffort(env: ReviewRouterEnv): string {
  return configuredText(
    env.KANAREK_REVIEW_REASONING_EFFORT,
    REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_REASONING_EFFORT,
  );
}

function taskUsesHighReasoning(task: FreeTaskProfileId): boolean {
  return HIGH_REASONING_TASKS.has(task);
}

function configuredInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw?.trim();
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function configuredFloat(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw?.trim();
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function taskProviderTimeoutMs(
  baseMs: number,
  task: 'general' | 'quip' | 'review' | 'judge' | 'shitpost',
  provider?: ReviewProviderId,
): number {
  if (task === 'shitpost') return Math.max(baseMs, SHITPOST_TASK_MIN_PROVIDER_TIMEOUT_MS);
  if (task === 'quip') return Math.min(baseMs, QUIP_PROVIDER_TIMEOUT_CAP_MS);
  if (task === 'review') return Math.max(baseMs,
    PAID_PROVIDER_IDS.some((id) => id === provider) ? PAID_REVIEW_PROVIDER_TIMEOUT_MS : REVIEW_PROVIDER_TIMEOUT_MS);
  if (task === 'judge') return Math.max(baseMs, REVIEW_TASK_MIN_PROVIDER_TIMEOUT_MS);
  return baseMs;
}

function workProviderTimeoutMs(env: ReviewRouterEnv): number {
  return configuredInteger(
    env.KANAREK_REVIEW_WORK_TIMEOUT_MS,
    DEFAULT_WORK_PROVIDER_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    10 * 60_000,
  );
}

function workersAiModel(env: ReviewRouterEnv): string {
  return configuredText(env.KANAREK_REVIEW_WORKERS_AI_MODEL, '');
}

function workersAiMaxOutputTokens(env: ReviewRouterEnv): number {
  return configuredInteger(
    env.KANAREK_REVIEW_WORKERS_AI_MAX_OUTPUT_TOKENS,
    Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_WORKERS_AI_MAX_OUTPUT_TOKENS),
    1,
    131_072,
  );
}

function configuredFreeProviderOrder(raw: string | undefined): FreeReviewProviderId[] {
  const allowed = new Set<string>([...FREE_PROVIDER_IDS, 'workers-ai']);
  return [...new Set((raw?.split(',') ?? [])
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is FreeReviewProviderId => allowed.has(value)))];
}

function configuredTaskFreeProviderOrder(
  env: ReviewRouterEnv,
  task: FreeTaskProfileId,
): FreeReviewProviderId[] {
  const route = configuredRoutingList(env.KANAREK_REVIEW_ROUTING, 'providerOrders', task)
    ?? configuredRoutingList(env.KANAREK_REVIEW_ROUTING, 'providerOrders', 'general');
  const selected = route !== undefined
    ? configuredFreeProviderOrder(route.join(','))
    : configuredFreeProviderOrder(env.KANAREK_REVIEW_PROVIDER_ORDER);
  return (geminiUsesFreeTier(env)
    ? selected
    : selected.filter((id) => id !== 'gemini-standard'))
    .filter((id) => id !== 'workers-ai' || workersAiEnabled(env));
}

function freeProviderOrder(
  env: ReviewRouterEnv,
  task: FreeTaskProfileId = 'general',
): ReviewProviderId[] {
  return configuredTaskFreeProviderOrder(env, task);
}

function configuredPaidProviderOrder(raw: string | undefined): PaidReviewProviderId[] {
  const allowed = new Set<string>(PAID_PROVIDER_IDS);
  return [...new Set((raw?.split(',') ?? [])
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is PaidReviewProviderId => allowed.has(value)))];
}

function providers(
  env: ReviewRouterEnv,
  includePaidReserves = false,
  task: FreeTaskProfileId = 'general',
): readonly ReviewProvider[] {
  const openRouterModels = configuredTaskModels(env, 'OPENROUTER', task);
  const aihubMixModels = configuredTaskModels(env, 'AIHUBMIX', task)
    .filter((model) => !AIHUBMIX_RETIRED_FREE_MODELS.has(model));
  const orcaRouterModels = configuredTaskModels(env, 'ORCAROUTER', task);
  const ollamaModels = configuredTaskModels(env, 'OLLAMA', task);
  const vercelModels = configuredTaskModels(env, 'VERCEL', task);
  const unorderedFreeProviders: ReviewProvider[] = [
    {
      id: 'aihubmix',
      url: 'https://aihubmix.com/v1/chat/completions',
      model: aihubMixModels[0] ?? '',
      fallbackModels: aihubMixModels.slice(1),
      apiKey: (providerEnv) => providerEnv.AIHUBMIX_API_KEY,
      timeoutMs: reviewFreeProbeTimeoutMs(
        env.KANAREK_REVIEW_FREE_PROBE_TIMEOUT_MS,
        timeoutMs(env),
      ),
    },
    {
      id: 'openrouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      model: openRouterModels[0],
      fallbackModels: openRouterModels.slice(1),
      apiKey: (providerEnv) => providerEnv.OPENROUTER_API_KEY,
      headers: { 'X-Title': `Kanarek ${task}` },
    },
    {
      id: 'ollama',
      url: 'https://ollama.com/v1/chat/completions',
      model: ollamaModels[0] ?? '',
      fallbackModels: ollamaModels.slice(1),
      apiKey: (providerEnv) => providerEnv.OLLAMA_API_KEY,
    },
    {
      id: 'groq',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: env.KANAREK_REVIEW_GROQ_MODEL?.trim() || '',
      apiKey: (providerEnv) => providerEnv.GROQ_API_KEY,
    },
    {
      id: 'vercel',
      url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
      model: vercelModels[0] ?? '',
      fallbackModels: vercelModels.slice(1),
      apiKey: (providerEnv) => providerEnv.AI_GATEWAY_API_KEY,
    },
    {
      // Tried before the credit-backed HF reserve. Pinned long-lived free models first
      // (per-model cooldowns skip dead ones); workspace orcarouter/auto stays last.
      // Cost policy is configured on the OrcaRouter workspace.
      id: 'orcarouter',
      url: 'https://api.orcarouter.ai/v1/chat/completions',
      model: orcaRouterModels[0] ?? '',
      fallbackModels: orcaRouterModels.slice(1),
      apiKey: (providerEnv) => providerEnv.ORCAROUTER_API_KEY,
      timeoutMs: reviewFreeProbeTimeoutMs(env.KANAREK_REVIEW_FREE_PROBE_TIMEOUT_MS, timeoutMs(env)),
    },
    {
      // Final HTTP reserve. The :publicai suffix prevents HF from silently selecting
      // another inference provider when the Public AI route is unavailable.
      id: 'huggingface-publicai',
      url: 'https://router.huggingface.co/v1/chat/completions',
      model: env.KANAREK_REVIEW_HUGGINGFACE_MODEL?.trim() || '',
      apiKey: (providerEnv) => providerEnv.HUGGINGFACE_API_KEY,
    },
    geminiProvider(env, 'gemini-standard'),
  ];
  const freeProviders = configuredTaskFreeProviderOrder(env, task)
    .map((id) => unorderedFreeProviders.find((provider) => provider.id === id))
    .filter((provider): provider is ReviewProvider => Boolean(provider?.model?.trim()));
  if (!includePaidReserves) return freeProviders;
  return [...freeProviders, ...paidProviders(env)];
}

// RPC failures after xAI started generating (timeout, truncated/empty/garbled output).
const XAI_BILLED_FAILURE_CODES = new Set([
  'xai_timeout', 'xai_invalid_response', 'xai_incomplete', 'xai_empty_response', 'xai_agent_failed',
  'agent_timeout', 'agent_bad_response', 'agent_incomplete', 'agent_empty_response',
  'agent_deadline', 'agent_rounds_exhausted',
]);
const XAI_BILLED_HEADER = 'x-kanarek-xai-billed';
// Agent setup failures that never reached xAI: not a Grok fault, so no cooldown.
const XAI_SETUP_FAILURE_CODES = new Set(['xai_agent_setup_failed', 'agent_setup_deadline']);
const XAI_SETUP_HEADER = 'x-kanarek-xai-setup';
const XAI_CONTEXT_HEADER = 'x-kanarek-xai-context';
const XAI_CONTEXT_CODES = new Set(['xai_context_budget', 'agent_context_budget', 'agent_context_budget_incomplete']);

type XaiRpcResult = { status: number; payload: Record<string, unknown>; retryAfter?: string; billed?: true; partial?: true };

export async function xaiReviewRpcResponse(env: ReviewRouterEnv, input: JsonObject, paidOnce = false): Promise<Response> {
  if (!env.XAI_REVIEW_RPC) {
    return Response.json({ error: { message: 'xai_rpc_unavailable' } }, { status: 503 });
  }
  // Separate RPC method: older deployments fail closed instead of ignoring a flag.
  const result = paidOnce
    ? await env.XAI_REVIEW_RPC.completeReviewOnce?.(input, Date.now() + 285_000)
    : await env.XAI_REVIEW_RPC.completeReview(input, Date.now() + 285_000);
  if (!result) return Response.json({ error: { message: 'xai_once_unavailable' } }, { status: 503 });
  const status = Number.isInteger(result?.status) && result.status >= 200 && result.status <= 599
    ? result.status : 502;
  const headers = new Headers({ 'cache-control': 'no-store', 'content-type': 'application/json' });
  if (typeof result?.retryAfter === 'string' && /^[0-9]{1,6}$/.test(result.retryAfter)) {
    headers.set('retry-after', result.retryAfter);
  }
  const code = isObject(result?.payload) && isObject(result.payload.error) ? result.payload.error.code : null;
  if (typeof code === 'string' && (result.billed === true || XAI_BILLED_FAILURE_CODES.has(code))) {
    headers.set(XAI_BILLED_HEADER, code);
  }
  if (typeof code === 'string' && XAI_SETUP_FAILURE_CODES.has(code)) headers.set(XAI_SETUP_HEADER, code);
  if (status === 413 && typeof code === 'string' && XAI_CONTEXT_CODES.has(code)) headers.set(XAI_CONTEXT_HEADER, code);
  if (result.partial === true && status >= 200 && status < 300) headers.set('x-kanarek-review-scope', 'partial');
  return Response.json(result?.payload || { error: { message: 'xai_rpc_invalid' } }, { status, headers });
}

function deepSeekPaidProvider(
  env: ReviewRouterEnv,
  mode: 'review' | 'work',
): ReviewProvider {
  return {
    id: 'deepseek',
    url: 'https://api.deepseek.com/chat/completions',
    model: env.KANAREK_REVIEW_DEEPSEEK_MODEL?.trim() || '',
    apiKey: (providerEnv) => providerEnv.DEEPSEEK_API_KEY,
    timeoutMs: mode === 'work' ? workProviderTimeoutMs(env) : PAID_REVIEW_PROVIDER_TIMEOUT_MS,
    requestFields: {
      thinking: {
        type: configuredText(
          env.KANAREK_REVIEW_DEEPSEEK_THINKING,
          REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_DEEPSEEK_THINKING,
        ),
      },
      reasoning_effort: configuredText(
        env.KANAREK_REVIEW_DEEPSEEK_REASONING_EFFORT,
        REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_DEEPSEEK_REASONING_EFFORT,
      ),
      max_tokens: configuredInteger(
        env.KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS,
        Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS),
        1,
        131_072,
      ),
      ...(mode === 'review' ? { response_format: { type: 'json_object' } } : {}),
    },
  };
}

function mistralPaidProvider(
  env: ReviewRouterEnv,
  mode: 'review' | 'work',
): ReviewProvider {
  return {
    // Official OpenAI-compatible endpoint; billing is per token with no free lane,
    // so Mistral is only ever a paid reserve; KANAREK_REVIEW_PAID_PROVIDER_ORDER places it.
    id: 'mistral',
    url: 'https://api.mistral.ai/v1/chat/completions',
    model: env.KANAREK_REVIEW_MISTRAL_MODEL?.trim() || '',
    apiKey: (providerEnv) => providerEnv.MISTRAL_API_KEY,
    timeoutMs: mode === 'work' ? workProviderTimeoutMs(env) : PAID_REVIEW_PROVIDER_TIMEOUT_MS,
    requestFields: {
      reasoning_effort: configuredText(
        env.KANAREK_REVIEW_MISTRAL_REASONING_EFFORT,
        REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_MISTRAL_REASONING_EFFORT,
      ),
      max_tokens: configuredInteger(
        env.KANAREK_REVIEW_MISTRAL_MAX_TOKENS,
        Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_MISTRAL_MAX_TOKENS),
        1,
        131_072,
      ),
      ...(mode === 'review' ? { response_format: { type: 'json_object' } } : {}),
    },
  };
}

function geminiProvider(
  env: ReviewRouterEnv,
  id: 'gemini-standard' | 'gemini-flex',
): ReviewProvider {
  return {
    id,
    url: 'https://generativelanguage.googleapis.com/v1/interactions',
    model: env.KANAREK_REVIEW_GEMINI_MODEL?.trim() || '',
    apiKey: (providerEnv) => providerEnv.GEMINI_API_KEY,
    timeoutMs: MAX_TIMEOUT_MS,
    protocol: 'gemini-interactions',
    requestFields: {
      // Standard is the API default and supports the unbilled project free tier.
      ...(id === 'gemini-flex' ? { service_tier: 'flex' } : {}),
      thinking_level: configuredGeminiThinkingLevel(env.KANAREK_REVIEW_GEMINI_THINKING_LEVEL),
    },
  };
}

function xaiPaidProvider(env: ReviewRouterEnv): ReviewProvider {
  const selectedModel = env.KANAREK_REVIEW_XAI_MODEL?.trim() || GROK_PAID_MODEL;
  const model = /^grok-[a-z0-9][a-z0-9.-]{0,63}$/i.test(selectedModel)
    ? selectedModel : GROK_PAID_MODEL;
  const configuredEffort = env.KANAREK_REVIEW_XAI_REASONING_EFFORT?.trim().toLowerCase();
  const effort = configuredEffort && ['low', 'medium', 'high', 'xhigh'].includes(configuredEffort)
    ? configuredEffort : 'high';
  return {
    id: 'xai',
    url: 'https://api.x.ai/v1/responses',
    model,
    apiKey: (providerEnv) => providerEnv.XAI_REVIEW_RPC ? 'rpc' : undefined,
    timeoutMs: PAID_REVIEW_PROVIDER_TIMEOUT_MS,
    requestFields: { reasoning: { effort } },
  };
}

function paidProvidersForMode(
  env: ReviewRouterEnv,
  mode: 'review' | 'work',
): readonly ReviewProvider[] {
  const providersById: Record<PaidReviewProviderId, ReviewProvider> = {
    deepseek: deepSeekPaidProvider(env, mode),
    'gemini-flex': geminiProvider(env, 'gemini-flex'),
    xai: xaiPaidProvider(env),
    mistral: mistralPaidProvider(env, mode),
  };
  return configuredPaidProviderOrder(env.KANAREK_REVIEW_PAID_PROVIDER_ORDER)
    .filter((id) => mode === 'review' || id !== 'xai')
    .filter((id) => id !== 'gemini-flex' || !geminiUsesFreeTier(env))
    .map((id) => providersById[id]).filter((provider) => Boolean(provider.model.trim()));
}

function paidProviders(env: ReviewRouterEnv): readonly ReviewProvider[] {
  return paidProvidersForMode(env, 'review');
}

function workProviders(env: ReviewRouterEnv): readonly ReviewProvider[] {
  return paidProvidersForMode(env, 'work');
}


function workersAiInput(input: JsonObject, env: ReviewRouterEnv): ChatCompletionsInput | null {
  if (!Array.isArray(input.messages)) return null;
  const request = { ...input };
  delete request.model;
  delete request.models;
  delete request.stream_options;
  const requestedMax = typeof request.max_tokens === 'number' && Number.isFinite(request.max_tokens)
    ? request.max_tokens
    : typeof request.max_completion_tokens === 'number' && Number.isFinite(request.max_completion_tokens)
      ? request.max_completion_tokens
      : workersAiMaxOutputTokens(env);
  request.max_tokens = Math.min(
    Math.max(1, Math.ceil(requestedMax)),
    workersAiMaxOutputTokens(env),
  );
  delete request.max_completion_tokens;
  request.stream = false;
  return request as ChatCompletionsInput;
}

function workersAiFailureCategory(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'timeout';
  const value = error instanceof Error ? `${error.name} ${error.message}`.toLowerCase() : '';
  if (/\b429\b|quota|daily limit|usage limit|neuron/.test(value)) return 'soft_quota';
  if (/\b3040\b|capacity|\b503\b|temporar/.test(value)) return 'http_503';
  if (/\b403\b|\b5035\b|paid plan|billing/.test(value)) return 'http_403';
  return 'network';
}

function workersAiResponse(result: ChatCompletionsOutput, model: string): Response {
  return Response.json(
    { ...result, model },
    {
      headers: {
        'cache-control': 'no-store',
        'x-kanarek-review-provider': 'workers-ai',
      },
    },
  );
}

function diagnostic(provider: ReviewProvider | ReviewProviderId, category: string): string {
  const id = typeof provider === 'string' ? provider : provider.id;
  return `${id}:${category}`;
}

function diagnosticMessage(message: string, failures: readonly string[]): string {
  return failures.length ? `${message} (${failures.join(', ')})` : message;
}

function jsonError(message: string, code: string, status: number): Response {
  return Response.json(
    { error: { message, type: 'provider_error', code } },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

function isObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeProviderInput(input: JsonObject): JsonObject {
  if (!Array.isArray(input.messages)) return input;
  let changed = false;
  const messages = input.messages.map((message) => {
    if (!isObject(message) || message.role !== 'assistant' || message.refusal !== null) return message;
    const normalized = { ...message };
    delete normalized.refusal;
    changed = true;
    return normalized;
  });
  return changed ? { ...input, messages } : input;
}

// Provider-owned replay state that clients send back untouched with the assistant message.
const PROVIDER_STATE_KEY = 'kanarek_provider_state';

function stripProviderState(input: JsonObject): JsonObject {
  if (!Array.isArray(input.messages)) return input;
  let changed = false;
  const messages = input.messages.map((message) => {
    if (!isObject(message) || !(PROVIDER_STATE_KEY in message)) return message;
    const normalized = { ...message };
    delete normalized[PROVIDER_STATE_KEY];
    changed = true;
    return normalized;
  });
  return changed ? { ...input, messages } : input;
}

function mistralReplayContent(message: JsonObject): unknown[] | null {
  const state = message[PROVIDER_STATE_KEY];
  if (!isObject(state) || !isObject(state.mistral_chat)) return null;
  const content = state.mistral_chat.content;
  if (!Array.isArray(content) || content.length === 0) return null;
  return content.every((part) => isObject(part) && (part.type === 'thinking' || part.type === 'text'))
    ? content
    : null;
}

// Mistral wants its thinking chunks replayed; the client only holds the flattened string.
function restoreMistralReasoning(input: JsonObject): JsonObject {
  if (!Array.isArray(input.messages)) return input;
  const messages = input.messages.map((message) => {
    if (!isObject(message) || message.role !== 'assistant') return message;
    const content = mistralReplayContent(message);
    return content ? { ...message, content } : message;
  });
  return stripProviderState({ ...input, messages });
}

function providerBaseInput(provider: ReviewProvider, input: JsonObject): JsonObject {
  if (provider.id === 'mistral') return restoreMistralReasoning(input);
  if (provider.protocol !== 'gemini-interactions') return stripProviderState(input);
  const normalized = { ...input };
  delete normalized.temperature;
  delete normalized.top_p;
  delete normalized.top_k;
  delete normalized.thinking_budget;
  delete normalized.candidate_count;
  return normalized;
}

type GeminiInteractionConversation = {
  input: JsonObject[];
  systemInstruction?: string;
};

function geminiMessageText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const part of value) {
    if (!isObject(part) || part.type !== 'text' || typeof part.text !== 'string') return null;
    parts.push(part.text);
  }
  return parts.join('\n');
}

function geminiReplaySteps(message: JsonObject): JsonObject[] | null {
  const state = message[PROVIDER_STATE_KEY];
  if (state === undefined) return null;
  if (!isObject(state) || !isObject(state.gemini_interactions)) return null;
  const rawSteps = state.gemini_interactions.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.some((step) => !isObject(step))) {
    return null;
  }
  return rawSteps as JsonObject[];
}

function geminiInteractionConversation(messages: unknown): GeminiInteractionConversation | null {
  if (!Array.isArray(messages)) return null;
  const system: string[] = [];
  const steps: JsonObject[] = [];

  for (const message of messages) {
    if (!isObject(message) || typeof message.role !== 'string') return null;
    if (message.role === 'system' || message.role === 'developer') {
      const text = geminiMessageText(message.content);
      if (text === null) return null;
      if (text) system.push(text);
      continue;
    }

    if (message.role === 'user') {
      const text = geminiMessageText(message.content);
      if (text === null) return null;
      steps.push({ type: 'user_input', content: [{ type: 'text', text }] });
      continue;
    }

    if (message.role === 'assistant') {
      const replaySteps = geminiReplaySteps(message);
      if (replaySteps) {
        steps.push(...replaySteps);
        continue;
      }

      const text = message.content === null || message.content === undefined
        ? null
        : geminiMessageText(message.content);
      if (message.content !== null && message.content !== undefined && text === null) return null;
      if (text) {
        steps.push({ type: 'model_output', content: [{ type: 'text', text }] });
      }

      const toolCalls = message.tool_calls;
      if (toolCalls !== undefined) {
        if (!Array.isArray(toolCalls)) return null;
        for (const call of toolCalls) {
          if (!isObject(call) || typeof call.id !== 'string' || !isObject(call.function)) return null;
          const fn = call.function;
          if (typeof fn.name !== 'string' || !fn.name) return null;
          let args: JsonObject = {};
          if (typeof fn.arguments === 'string' && fn.arguments.trim()) {
            try {
              const parsed: unknown = JSON.parse(fn.arguments);
              if (!isObject(parsed)) return null;
              args = parsed;
            } catch {
              return null;
            }
          } else if (fn.arguments !== undefined) {
            if (!isObject(fn.arguments)) return null;
            args = fn.arguments;
          }
          steps.push({ type: 'function_call', id: call.id, name: fn.name, arguments: args });
        }
      }
      if (!text && (!Array.isArray(toolCalls) || toolCalls.length === 0)) return null;
      continue;
    }

    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id) return null;
      const text = geminiMessageText(message.content);
      if (text === null) return null;
      steps.push({
        type: 'function_result',
        call_id: message.tool_call_id,
        ...(typeof message.name === 'string' && message.name ? { name: message.name } : {}),
        result: [{ type: 'text', text }],
      });
      continue;
    }

    return null;
  }

  if (steps.length === 0) return null;
  return {
    input: steps,
    ...(system.length ? { systemInstruction: system.join('\n\n') } : {}),
  };
}

function geminiInteractionTools(value: unknown): JsonObject[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const tools: JsonObject[] = [];
  for (const tool of value) {
    if (!isObject(tool) || tool.type !== 'function' || !isObject(tool.function)) return null;
    const fn = tool.function;
    if (typeof fn.name !== 'string' || !fn.name) return null;
    if (fn.parameters !== undefined && !isObject(fn.parameters)) return null;
    tools.push({
      type: 'function',
      name: fn.name,
      ...(typeof fn.description === 'string' && fn.description
        ? { description: fn.description }
        : {}),
      ...(isObject(fn.parameters) ? { parameters: fn.parameters } : {}),
    });
  }
  return tools;
}

function geminiInteractionRequestBody(input: JsonObject, model: string): JsonObject | null {
  if (input.stream === true) return null;
  const conversation = geminiInteractionConversation(input.messages);
  if (!conversation) return null;
  const tools = geminiInteractionTools(input.tools);
  if (!tools) return null;

  const generationConfig: JsonObject = {};
  const maxOutputTokens = typeof input.max_tokens === 'number' && Number.isFinite(input.max_tokens)
    ? input.max_tokens
    : typeof input.max_completion_tokens === 'number' && Number.isFinite(input.max_completion_tokens)
      ? input.max_completion_tokens
      : undefined;
  if (maxOutputTokens !== undefined) generationConfig.max_output_tokens = Math.max(1, Math.ceil(maxOutputTokens));
  if (typeof input.thinking_level === 'string' && GEMINI_THINKING_LEVELS.has(input.thinking_level)) {
    generationConfig.thinking_level = input.thinking_level;
  }
  if (input.tool_choice === 'auto' || input.tool_choice === 'none') {
    generationConfig.tool_choice = input.tool_choice;
  } else if (input.tool_choice === 'required') {
    generationConfig.tool_choice = 'any';
  } else if (isObject(input.tool_choice)) {
    const choice = input.tool_choice;
    const fn = choice.function;
    if (choice.type !== 'function' || !isObject(fn) || typeof fn.name !== 'string' || !fn.name) {
      return null;
    }
    generationConfig.tool_choice = {
      allowed_tools: { mode: 'any', tools: [fn.name] },
    };
  } else if (input.tool_choice !== undefined) {
    return null;
  }

  const responseFormat = isObject(input.response_format) && input.response_format.type === 'json_object'
    ? [{ type: 'text', mime_type: 'application/json' }]
    : undefined;

  return {
    model,
    input: conversation.input,
    ...(conversation.systemInstruction ? { system_instruction: conversation.systemInstruction } : {}),
    ...(tools.length ? { tools } : {}),
    ...(Object.keys(generationConfig).length ? { generation_config: generationConfig } : {}),
    ...(typeof input.service_tier === 'string' && input.service_tier
      ? { service_tier: input.service_tier }
      : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
    stream: false,
    store: false,
  };
}

function geminiInteractionUsage(value: unknown): JsonObject | undefined {
  if (!isObject(value)) return undefined;
  const promptTokens = value.total_input_tokens;
  const completionTokens = value.total_output_tokens;
  const totalTokens = value.total_tokens;
  if (
    typeof promptTokens !== 'number' ||
    typeof completionTokens !== 'number' ||
    typeof totalTokens !== 'number'
  ) return undefined;
  const reasoningTokens = value.total_thought_tokens;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    ...(typeof reasoningTokens === 'number'
      ? { completion_tokens_details: { reasoning_tokens: reasoningTokens } }
      : {}),
  };
}

async function geminiInteractionChatCompletion(
  response: Response,
  provider: ReviewProvider,
): Promise<Response | null> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  if (!isObject(payload) || !Array.isArray(payload.steps)) return null;

  const text: string[] = [];
  const toolCalls: JsonObject[] = [];
  for (const step of payload.steps) {
    if (!isObject(step) || typeof step.type !== 'string') continue;
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (isObject(part) && part.type === 'text' && typeof part.text === 'string') {
          text.push(part.text);
        }
      }
      continue;
    }
    if (
      step.type === 'function_call' &&
      typeof step.id === 'string' &&
      typeof step.name === 'string' &&
      isObject(step.arguments)
    ) {
      toolCalls.push({
        id: step.id,
        type: 'function',
        function: { name: step.name, arguments: JSON.stringify(step.arguments) },
      });
    }
  }

  const content = text.join('\n').trim();
  if (!content && toolCalls.length === 0) return null;
  const status = typeof payload.status === 'string' ? payload.status : '';
  if (status === 'failed' || status === 'cancelled') return null;

  const model = typeof payload.model === 'string' && payload.model ? payload.model : provider.model;
  const usage = geminiInteractionUsage(payload.usage);
  const completion = {
    ...(typeof payload.id === 'string' ? { id: payload.id } : {}),
    object: 'chat.completion',
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: content || null,
        ...(toolCalls.length
          ? {
              tool_calls: toolCalls,
              [PROVIDER_STATE_KEY]: {
                gemini_interactions: { steps: payload.steps },
              },
            }
          : {}),
      },
      finish_reason: toolCalls.length ? 'tool_calls' : status === 'incomplete' ? 'length' : 'stop',
    }],
    ...(usage ? { usage } : {}),
  };

  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-kanarek-review-provider': provider.id,
  });
  for (const name of ['x-request-id', 'x-goog-request-id', 'request-id']) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(JSON.stringify(completion), { status: 200, headers });
}

function validChatToolCall(value: unknown): boolean {
  if (!isObject(value) || value.type !== 'function' || typeof value.id !== 'string' ||
      !value.id || !isObject(value.function)) return false;
  const fn = value.function;
  return typeof fn.name === 'string' && Boolean(fn.name) && typeof fn.arguments === 'string';
}

function usableCompletionPayload(value: unknown): boolean {
  if (!isObject(value) || !Array.isArray(value.choices)) return false;
  return value.choices.some((choice) => {
    if (!isObject(choice) || !isObject(choice.message)) return false;
    const message = choice.message;
    if (message.tool_calls !== undefined && message.tool_calls !== null) {
      if (!Array.isArray(message.tool_calls) || !message.tool_calls.every(validChatToolCall)) return false;
      if (message.tool_calls.length) return true;
    }
    if (message.function_call !== undefined && message.function_call !== null) {
      const fn = message.function_call;
      if (!isObject(fn) || typeof fn.name !== 'string' || !fn.name ||
          typeof fn.arguments !== 'string') return false;
      return true;
    }
    if (typeof message.content === 'string' && message.content.trim()) return true;
    return typeof message.refusal === 'string' && Boolean(message.refusal.trim());
  });
}

async function usableCompletionResponse(response: Response, input: JsonObject): Promise<boolean> {
  if (!validatedCompletionContract(input.model) || input.stream === true) return true;
  try {
    return usableCompletionPayload(await response.clone().json());
  } catch {
    return false;
  }
}

// Log-safe scalar: stringify, lowercase, keep [a-z0-9._-], collapse other runs
// to "_", max 64 chars. Free-form body text never passes through here.
function diagnosticLogValue(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const sanitized = String(value).toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 64);
  return sanitized || undefined;
}

// Why usableCompletionResponse rejected a 200. Reads a fresh clone before the
// response is discarded; logs only fixed reasons and sanitized scalars, never
// error.message, content, reasoning, refusal or any other body text.
async function invalidResponseDiagnostics(
  response: Response,
  signal: AbortSignal,
  startedAt: number,
): Promise<JsonObject> {
  const fields: JsonObject = { elapsedMs: Date.now() - startedAt };
  let payload: unknown;
  try {
    payload = await response.clone().json();
  } catch {
    // Attempt timer cut the body read short, or the body is not JSON.
    fields.reason = signal.aborted ? 'aborted' : 'unparseable';
    return fields;
  }
  const body: JsonObject = isObject(payload) ? payload : {};
  const choices = Array.isArray(body.choices) ? body.choices : [];
  const choice = isObject(choices[0]) ? choices[0] : null;
  const topError = body.error;
  const choiceError = choice?.error;
  if (topError != null || choiceError != null) {
    fields.reason = 'error_body';
    const errorCode = diagnosticLogValue(
      (isObject(topError) ? topError.code : undefined) ??
        (isObject(choiceError) ? choiceError.code : undefined),
    );
    if (errorCode !== undefined) fields.errorCode = errorCode;
  } else {
    fields.reason = 'empty_content';
  }
  if (choice) {
    const finishReason = diagnosticLogValue(choice.finish_reason);
    if (finishReason !== undefined) fields.finishReason = finishReason;
    const nativeFinishReason = diagnosticLogValue(choice.native_finish_reason);
    if (nativeFinishReason !== undefined) fields.nativeFinishReason = nativeFinishReason;
  }
  return fields;
}

// Mistral Large 4 always reasons and reports non-streaming messages as content
// chunks (thinking + text); flatten them to the plain string the shared
// completion contract and the companion parsers expect.
function mistralFlattenedContent(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  const text: string[] = [];
  for (const part of content) {
    if (isObject(part) && part.type === 'text' && typeof part.text === 'string') text.push(part.text);
  }
  return text.join('');
}

async function mistralChatCompletion(response: Response): Promise<Response | null> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  if (!isObject(payload) || !Array.isArray(payload.choices)) return null;
  for (const choice of payload.choices) {
    if (!isObject(choice) || !isObject(choice.message)) continue;
    const message = choice.message;
    if (!Array.isArray(message.content)) continue;
    // Tool turns come back in the next request: keep the original chunks alongside.
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      message[PROVIDER_STATE_KEY] = { mistral_chat: { content: message.content } };
    }
    message.content = mistralFlattenedContent(message.content);
  }
  if (!usableCompletionPayload(payload)) return null;
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  for (const name of ['x-request-id', 'request-id']) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(JSON.stringify(payload), { status: 200, headers });
}

function authorized(request: Request, env: ReviewRouterEnv): boolean {
  return bearerAuthorized(request, env.KANAREK_REVIEW_ROUTER_TOKEN);
}

function timeoutMs(env: ReviewRouterEnv): number {
  const raw = env.KANAREK_REVIEW_ROUTER_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_TIMEOUT_MS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_TIMEOUT_MS || parsed > MAX_TIMEOUT_MS) {
    return DEFAULT_TIMEOUT_MS;
  }
  return parsed;
}

// One slow candidate must not consume the whole task deadline.
export function modelAttemptTimeoutMs(
  remainingProviderMs: number,
  task: FreeTaskProfileId,
  hasNextModel: boolean,
  provider: ReviewProviderId,
): number {
  if (remainingProviderMs <= 0 || !hasNextModel || task === 'general') return remainingProviderMs;
  if (task === 'review') return Math.min(remainingProviderMs, REVIEW_MODEL_ATTEMPT_CAP_MS);
  // OpenRouter non-review attempts can already include an upstream fallback chain.
  if (provider === 'openrouter') return remainingProviderMs;
  if (task === 'shitpost') return Math.min(SHITPOST_MODEL_ATTEMPT_CAP_MS,
    remainingProviderMs - Math.min(15_000, Math.floor(remainingProviderMs / 4)));
  return remainingProviderMs - Math.min(15_000, Math.floor(remainingProviderMs / 4));
}

export function reviewFreeProbeTimeoutMs(
  raw: string | undefined,
  routerTimeoutMs = DEFAULT_TIMEOUT_MS,
): number {
  const value = raw?.trim();
  let configured = DEFAULT_FREE_PROBE_TIMEOUT_MS;
  if (value && /^\d+$/.test(value)) {
    const parsed = Number.parseInt(value, 10);
    if (
      Number.isSafeInteger(parsed)
      && parsed >= MIN_TIMEOUT_MS
      && parsed <= MAX_TIMEOUT_MS
    ) {
      configured = parsed;
    }
  }
  return Math.min(configured, routerTimeoutMs);
}

function boundedCooldownMs(raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_COOLDOWN_MS || parsed > MAX_COOLDOWN_MS) {
    return fallback;
  }
  return parsed;
}

function cooldownDurationMs(env: ReviewRouterEnv, category: string): number | null {
  // Out of credit / spend cap: does not recover in minutes. The store doubles it per repeat.
  if (category === 'http_402' || category === 'http_403_billing_cap') return MAX_COOLDOWN_MS;
  if (
    category === 'soft_quota' ||
    category === 'http_401' ||
    category.startsWith('http_401_') ||
    category === 'http_402' ||
    category === 'http_403' ||
    category.startsWith('http_403_') ||
    category === 'http_429' ||
    category.startsWith('http_429_')
  ) {
    return boundedCooldownMs(env.KANAREK_REVIEW_QUOTA_COOLDOWN_MS, DEFAULT_QUOTA_COOLDOWN_MS);
  }
  if (
    category === 'timeout' ||
    category === 'network' ||
    category === 'preview_timeout' ||
    category === 'http_405' ||
    category === 'http_408' ||
    category === 'http_410' ||
    category === 'http_415' ||
    category === 'http_409' ||
    category === 'http_425' ||
    /^http_5\d\d$/.test(category)
  ) {
    return boundedCooldownMs(
      env.KANAREK_REVIEW_TRANSIENT_COOLDOWN_MS,
      DEFAULT_TRANSIENT_COOLDOWN_MS,
    );
  }
  return null;
}

// Retry-After accepts seconds or an HTTP date; never trust unbounded upstream values.
export function retryAfterCooldownMs(value: string | null, now = Date.now()): number | null {
  if (!value?.trim()) return null;
  const seconds = Number(value.trim());
  const duration = Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1_000
    : Date.parse(value) - now;
  if (!Number.isFinite(duration) || duration < 0) return null;
  return Math.min(MAX_COOLDOWN_MS, Math.max(MIN_COOLDOWN_MS, Math.ceil(duration)));
}

// Provider-wide faults differ from individual model faults and local deadlines.
export function providerCooldownDurationMs(
  provider: ReviewProviderId,
  category: string,
  env: ReviewRouterEnv,
): number | null {
  const modelScoped = new Set([
    'http_404', 'http_404_model_retired', 'http_410', 'invalid_response',
    'model_cooldown', 'context_budget',
  ]);
  if (modelScoped.has(category) && ['aihubmix', 'orcarouter', 'openrouter', 'ollama', 'vercel'].includes(provider)) {
    return null;
  }
  if (provider === 'xai' && category === 'context_budget') return null;
  if (provider === 'aihubmix') {
    if (['timeout', 'preview_timeout', 'network', 'http_403', 'http_429_model_busy'].includes(category)) return null;
    if (category === 'http_429') return 60_000;
    if (category === 'http_429_daily_quota') return MAX_COOLDOWN_MS;
    return cooldownDurationMs(env, category);
  }
  if (provider === 'orcarouter') {
    if (['timeout', 'network', 'http_403'].includes(category)) return null;
    if (category === 'http_429') return 60_000;
  }
  if (provider === 'openrouter') {
    if (['timeout', 'network', 'http_403', 'http_429_model_busy'].includes(category)) return null;
    if (category === 'http_429') return 60_000;
  }
  if (provider === 'ollama' && category === 'http_429') return 60_000;
  if (provider === 'vercel' && ['timeout', 'network'].includes(category)) return null;
  if (provider === 'groq' && category === 'http_429') return 60_000;
  if (provider === 'gemini-standard' && category === 'http_503') return 30_000;
  return cooldownDurationMs(env, category);
}

function providerCooldownStub(
  env: ReviewRouterEnv,
  provider: ProviderCooldownId,
): DurableObjectStub | null {
  if (!env.KANAREK_REVIEW_COOLDOWNS) return null;
  const id = env.KANAREK_REVIEW_COOLDOWNS.idFromName(provider);
  return env.KANAREK_REVIEW_COOLDOWNS.get(id);
}

export function reviewWorkersAiExplicitlyDisabled(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  return value === 'false' || value === '0' || value === 'no' || value === 'off';
}

function workersAiEnabled(env: ReviewRouterEnv): boolean {
  return Boolean(
    env.AI &&
    env.KANAREK_REVIEW_COOLDOWNS &&
    workersAiModel(env) &&
    !reviewWorkersAiExplicitlyDisabled(env.KANAREK_REVIEW_WORKERS_AI_ENABLED)
  );
}

function workersAiDailyNeuronLimit(env: ReviewRouterEnv): number {
  const raw = env.KANAREK_REVIEW_WORKERS_AI_DAILY_NEURONS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_WORKERS_AI_DAILY_NEURONS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return DEFAULT_WORKERS_AI_DAILY_NEURONS;
  return Math.min(parsed, MAX_WORKERS_AI_DAILY_NEURONS);
}

function workersAiNeuronReservation(input: ChatCompletionsInput, env: ReviewRouterEnv): number {
  const maxTokens = typeof input.max_tokens === 'number'
    ? input.max_tokens
    : workersAiMaxOutputTokens(env);
  // UTF-8 bytes are deliberately used as a conservative upper bound for input tokens.
  // Over-reserving can only stop this free-tier guard earlier; under-reserving could spend.
  const conservativeInputTokens = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  const inputNeurons = conservativeInputTokens * WORKERS_AI_INPUT_NEURONS_PER_MILLION / 1_000_000;
  const outputNeurons = maxTokens * WORKERS_AI_HIDDEN_OUTPUT_TOKEN_FACTOR
    * WORKERS_AI_OUTPUT_NEURONS_PER_MILLION / 1_000_000;
  return Math.max(
    1,
    Math.ceil((inputNeurons + outputNeurons) * WORKERS_AI_RESERVATION_SAFETY_FACTOR),
  );
}

type WorkersAiReservation = {
  day: string;
  neurons: number;
  reservationId: string;
};
type WorkersAiReservationResult =
  | { status: 'reserved'; reservation: WorkersAiReservation }
  | { status: 'exhausted' | 'unavailable' };
type WorkersAiBudgetStatus = { day: string; limit: number; reserved: number; remaining: number };

async function reserveWorkersAiNeurons(
  env: ReviewRouterEnv,
  input: ChatCompletionsInput,
): Promise<WorkersAiReservationResult> {
  const stub = providerCooldownStub(env, 'workers-ai');
  if (!stub) return { status: 'unavailable' };
  const reservation: WorkersAiReservation = {
    day: new Date().toISOString().slice(0, 10),
    neurons: workersAiNeuronReservation(input, env),
    reservationId: crypto.randomUUID(),
  };
  try {
    const response = await stub.fetch(`${COOLDOWN_INTERNAL_ORIGIN}/reserve-neurons`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        day: reservation.day,
        neurons: reservation.neurons,
        reservationId: reservation.reservationId,
        limit: workersAiDailyNeuronLimit(env),
      }),
    });
    if (response.ok) return { status: 'reserved', reservation };
    return { status: response.status === 429 ? 'exhausted' : 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}

function workersAiActualNeurons(result: unknown): number | null {
  if (!isObject(result) || !isObject(result.usage)) return null;
  const usage = result.usage;
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens;
  const completionTokens = usage.completion_tokens ?? usage.output_tokens;
  if (
    typeof promptTokens !== 'number' ||
    !Number.isInteger(promptTokens) ||
    promptTokens < 0 ||
    typeof completionTokens !== 'number' ||
    !Number.isInteger(completionTokens) ||
    completionTokens < 0
  ) return null;
  const inputNeurons = promptTokens * WORKERS_AI_INPUT_NEURONS_PER_MILLION / 1_000_000;
  const outputNeurons = completionTokens * WORKERS_AI_OUTPUT_NEURONS_PER_MILLION / 1_000_000;
  return Math.max(1, Math.ceil(inputNeurons + outputNeurons));
}

async function settleWorkersAiNeurons(
  env: ReviewRouterEnv,
  reservation: WorkersAiReservation,
  actualNeurons: number,
): Promise<void> {
  const stub = providerCooldownStub(env, 'workers-ai');
  if (!stub) return;
  try {
    const response = await stub.fetch(`${COOLDOWN_INTERNAL_ORIGIN}/settle-neurons`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        day: reservation.day,
        reservationId: reservation.reservationId,
        actualNeurons,
      }),
    });
    if (!response.ok) {
      console.warn(JSON.stringify({
        kanarekReviewRouter: 'workers_ai_budget_settlement_failed',
        status: response.status,
      }));
    }
  } catch {
    console.warn(JSON.stringify({
      kanarekReviewRouter: 'workers_ai_budget_settlement_failed',
      status: null,
    }));
  }
}

async function workersAiBudgetStatus(env: ReviewRouterEnv): Promise<WorkersAiBudgetStatus | null> {
  const stub = providerCooldownStub(env, 'workers-ai');
  if (!stub) return null;
  const day = new Date().toISOString().slice(0, 10);
  const limit = workersAiDailyNeuronLimit(env);
  try {
    const response = await stub.fetch(
      `${COOLDOWN_INTERNAL_ORIGIN}/neuron-budget?day=${encodeURIComponent(day)}&limit=${limit}`,
    );
    if (!response.ok) return null;
    const payload = await response.json() as Partial<WorkersAiBudgetStatus>;
    if (
      payload.day !== day ||
      payload.limit !== limit ||
      typeof payload.reserved !== 'number' ||
      !Number.isInteger(payload.reserved) ||
      typeof payload.remaining !== 'number' ||
      !Number.isInteger(payload.remaining)
    ) return null;
    return payload as WorkersAiBudgetStatus;
  } catch {
    return null;
  }
}

export async function activeProviderCooldown(
  env: ReviewRouterEnv,
  provider: ProviderCooldownId,
): Promise<ProviderCooldown | null> {
  const stub = providerCooldownStub(env, provider);
  if (!stub) return null;
  try {
    const response = await stub.fetch(`${COOLDOWN_INTERNAL_ORIGIN}/active`);
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      (payload as { active?: unknown }).active === true &&
      validProviderCooldown(payload)
    ) {
      return payload;
    }
  } catch {
    console.warn(JSON.stringify({ kanarekReviewRouter: 'cooldown_read_failed', provider }));
  }
  return null;
}

export async function reviewProviderPoolHealth(env: ReviewRouterEnv): Promise<{
  available: number;
  configured: number;
  providers: Array<{
    available: boolean;
    budgetClass: ReviewProviderBudgetClass;
    configured: boolean;
    cooldown?: { category: string; until: number };
    provider: ReviewProviderId;
  }>;
  ready: boolean;
  freeOrder: ReviewProviderId[];
  strictFreeReviewSelector: true;
  taskOrders: Record<FreeTaskProfileId, ReviewProviderId[]>;
}> {
  const states = await Promise.all(
    providers(env, true).map(async (provider) => {
      const configured = Boolean(provider.apiKey(env)?.trim());
      if (!configured) {
        return {
          available: false,
          budgetClass: REVIEW_PROVIDER_BUDGET_CLASS[provider.id],
          configured: false,
          provider: provider.id,
        };
      }
      const cooldown = await activeProviderCooldown(env, provider.id);
      return cooldown
        ? {
            available: false,
            budgetClass: REVIEW_PROVIDER_BUDGET_CLASS[provider.id],
            configured: true,
            cooldown,
            provider: provider.id,
          }
        : {
            available: true,
            budgetClass: REVIEW_PROVIDER_BUDGET_CLASS[provider.id],
            configured: true,
            provider: provider.id,
          };
    }),
  );
  const workersAiConfigured = workersAiEnabled(env) &&
    (['general', 'quip', 'review', 'judge', 'shitpost'] as const)
      .some((task) => freeProviderOrder(env, task).includes('workers-ai'));
  const [workersAiCooldown, workersAiBudget] = workersAiConfigured
    ? await Promise.all([
        activeProviderCooldown(env, 'workers-ai'),
        workersAiBudgetStatus(env),
      ])
    : [null, null];
  states.push(
    !workersAiConfigured
      ? {
          available: false,
          budgetClass: REVIEW_PROVIDER_BUDGET_CLASS['workers-ai'],
          configured: false,
          provider: 'workers-ai',
        }
      : workersAiCooldown
        ? {
            available: false,
            budgetClass: REVIEW_PROVIDER_BUDGET_CLASS['workers-ai'],
            configured: true,
            cooldown: workersAiCooldown,
            provider: 'workers-ai',
          }
        : workersAiBudget && workersAiBudget.remaining > 0
          ? {
              available: true,
              budgetClass: REVIEW_PROVIDER_BUDGET_CLASS['workers-ai'],
              configured: true,
              provider: 'workers-ai',
            }
          : {
              available: false,
              budgetClass: REVIEW_PROVIDER_BUDGET_CLASS['workers-ai'],
              configured: true,
              provider: 'workers-ai',
            },
  );
  const configured = states.filter((state) => state.configured).length;
  const available = states.filter((state) => state.available).length;
  return {
    available,
    configured,
    providers: states,
    ready: available > 0,
    freeOrder: freeProviderOrder(env),
    strictFreeReviewSelector: true,
    taskOrders: {
      general: freeProviderOrder(env, 'general'),
      quip: freeProviderOrder(env, 'quip'),
      review: freeProviderOrder(env, 'review'),
      judge: freeProviderOrder(env, 'judge'),
      shitpost: freeProviderOrder(env, 'shitpost'),
    },
  };
}

export async function rememberProviderCooldown(
  provider: ProviderCooldownId,
  category: string,
  env: ReviewRouterEnv,
  baseMs: number | null = cooldownDurationMs(env, category),
): Promise<void> {
  const durationMs = baseMs;
  if (durationMs === null) return;
  const stub = providerCooldownStub(env, provider);
  if (!stub) return;
  try {
    const response = await stub.fetch(`${COOLDOWN_INTERNAL_ORIGIN}/extend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category, durationMs }),
    });
    if (!response.ok) {
      console.warn(JSON.stringify({
        kanarekReviewRouter: 'cooldown_write_failed', provider, status: response.status,
      }));
    }
  } catch {
    console.warn(JSON.stringify({ kanarekReviewRouter: 'cooldown_write_failed', provider }));
  }
}

// Base cooldown for one model that failed while its provider moved on to the
// next model. Gone/forbidden models start long, flaky ones short; the store
// escalates repeats, and a success clears them.
function modelCooldownDurationMs(
  env: ReviewRouterEnv, category: string, provider: ReviewProviderId,
): number | null {
  if (['aihubmix', 'openrouter'].includes(provider) && category === 'http_429_model_busy') return 30_000;
  if (provider === 'aihubmix' && category === 'http_404_model_retired') return MAX_COOLDOWN_MS;
  // Request-shape 400s (context length, parameters, messages) blame this request, not the model.
  if (isClientBadRequestCategory(category)) return null;
  if (
    category === 'http_404' ||
    category === 'http_403' ||
    category === 'http_400_invalid_model' ||
    category === 'http_400_fallback_models'
  ) {
    return boundedCooldownMs(env.KANAREK_REVIEW_QUOTA_COOLDOWN_MS, DEFAULT_QUOTA_COOLDOWN_MS);
  }
  return cooldownDurationMs(env, category) ??
    boundedCooldownMs(env.KANAREK_REVIEW_TRANSIENT_COOLDOWN_MS, DEFAULT_TRANSIENT_COOLDOWN_MS);
}

function modelCooldownId(provider: ReviewProviderId, model: string): ProviderCooldownId {
  return `${provider}#${model}`;
}

// Success forgets strikes. Best effort: an older store without /clear just 404s.
export async function clearProviderCooldown(
  provider: ProviderCooldownId,
  env: ReviewRouterEnv,
): Promise<void> {
  const stub = providerCooldownStub(env, provider);
  if (!stub) return;
  try {
    const response = await stub.fetch(`${COOLDOWN_INTERNAL_ORIGIN}/clear`, { method: 'POST' });
    await response.body?.cancel();
  } catch {
    // cooldown store unavailable; strikes age out on their own
  }
}

function isQuotaFailure(category: string): boolean {
  const normalized = category.startsWith('cooldown_') ? category.slice('cooldown_'.length) : category;
  return normalized === 'soft_quota' ||
    normalized === 'http_402' ||
    normalized === 'http_403_billing_cap' ||
    normalized === 'http_429' ||
    normalized === 'http_429_quota';
}

function upstreamResponse(response: Response, provider: ReviewProvider, partial = false): Response {
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  headers.delete('www-authenticate');
  headers.set('cache-control', 'no-store');
  headers.set('x-kanarek-review-provider', provider.id);
  if (partial) headers.set('x-kanarek-review-scope', 'partial');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cleanup only; never expose an upstream error body.
  }
}

function readPreviewChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadlineAt: number,
): Promise<ReadableStreamReadResult<Uint8Array> | null> {
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, remainingMs);
    const finish = (result: ReadableStreamReadResult<Uint8Array> | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    reader.read().then((result) => finish(result), () => finish(null));
  });
}

async function responsePreview(response: Response, deadlineAt: number): Promise<string | null> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.clone().body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder();
    let preview = '';
    while (preview.length < SOFT_FAILURE_PREVIEW_BYTES) {
      const chunk = await readPreviewChunk(reader, deadlineAt);
      if (!chunk) return null;
      const { done, value } = chunk;
      if (done) break;
      preview += decoder.decode(value, { stream: true });
      if (/(?:\r\n|\r|\n){2}/.test(preview)) break;
    }
    return preview.slice(0, SOFT_FAILURE_PREVIEW_BYTES);
  } catch {
    return null;
  } finally {
    reader?.cancel().catch(() => {
      // Best-effort preview cleanup; do not block the original tee branch.
    });
  }
}

function isAIHubMixSoftFailure(preview: string): boolean {
  const normalized = preview.toLowerCase();
  return AIHUBMIX_RETRYABLE_MESSAGES.some((message) => normalized.includes(message));
}

type ProviderAttempt = {
  model: string;
  fallbackModels?: readonly string[];
  label: 'default' | 'model_fallback' | 'fallback_chain' | 'primary_only';
  minimumMaxTokens?: number;
  maximumMaxTokens?: number;
  maximumContextTokens?: number;
  requestFields?: JsonObject;
  // Caller fields this model rejects; removed after merging.
  dropFields?: readonly string[];
};

function conservativeProviderInputTokens(input: JsonObject): number {
  const bytes = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  return Math.ceil(bytes / PROVIDER_CONTEXT_BYTES_PER_TOKEN) + PROVIDER_CONTEXT_SAFETY_TOKENS;
}

export function fitProviderAttemptTokenBudget(
  input: JsonObject,
  attempt: Pick<ProviderAttempt, 'minimumMaxTokens' | 'maximumMaxTokens' | 'maximumContextTokens'>,
): JsonObject | null {
  const request = { ...input };
  const requestedMaxTokens = Math.max(
    typeof request.max_tokens === 'number' && Number.isFinite(request.max_tokens)
      ? request.max_tokens
      : 0,
    typeof request.max_completion_tokens === 'number' &&
        Number.isFinite(request.max_completion_tokens)
      ? request.max_completion_tokens
      : 0,
  );
  const minimum = attempt.minimumMaxTokens ?? 1;
  let maximum = attempt.maximumMaxTokens ?? Number.MAX_SAFE_INTEGER;

  if (attempt.maximumContextTokens) {
    const available = attempt.maximumContextTokens - conservativeProviderInputTokens(request);
    if (available < minimum) return null;
    maximum = Math.min(maximum, available);
  }

  if (requestedMaxTokens > 0 || attempt.minimumMaxTokens) {
    let effective = Math.max(minimum, Math.ceil(requestedMaxTokens || minimum));
    effective = Math.min(effective, maximum);
    if (effective < minimum) return null;
    request.max_tokens = effective;
    delete request.max_completion_tokens;
  }
  return request;
}

function groqTokenLimits(model: string): {
  maximumContextTokens?: number;
  maximumMaxTokens?: number;
} {
  if (model === 'openai/gpt-oss-120b' || model === 'openai/gpt-oss-20b') {
    return {
      maximumContextTokens: GROQ_GPT_OSS_CONTEXT_TOKENS,
      maximumMaxTokens: GROQ_GPT_OSS_MAX_OUTPUT_TOKENS,
    };
  }
  return {};
}

// Nearest accepted level; ties go to the cheaper one.
export function nearestReasoningEffort(wanted: string, accepted: readonly string[]): string | undefined {
  const target = REASONING_EFFORT_RANK.indexOf(wanted);
  if (target < 0) return accepted.includes(wanted) ? wanted : undefined;
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const effort of accepted) {
    const rank = REASONING_EFFORT_RANK.indexOf(effort);
    if (rank < 0) continue;
    const distance = Math.abs(rank - target);
    if (distance < bestDistance) {
      best = effort;
      bestDistance = distance;
    }
  }
  return best;
}

function profiledAttemptLimits(
  profile: ModelProfile | undefined,
  task: FreeTaskProfileId,
  env: ReviewRouterEnv,
): Pick<ProviderAttempt, 'minimumMaxTokens' | 'maximumMaxTokens' | 'maximumContextTokens' | 'requestFields' | 'dropFields'> {
  if (!profile) return {};
  const effort = profile.efforts
    ? nearestReasoningEffort(taskUsesHighReasoning(task) ? configuredReasoningEffort(env) : 'low', profile.efforts)
    : undefined;
  const reasons = profile.thinks ||
    (effort !== undefined && REASONING_EFFORT_RANK.indexOf(effort) > REASONING_EFFORT_RANK.indexOf('minimal'));
  return {
    ...(profile.contextTokens ? { maximumContextTokens: profile.contextTokens } : {}),
    ...(profile.maxOutputTokens ? { maximumMaxTokens: profile.maxOutputTokens } : {}),
    ...(reasons ? { minimumMaxTokens: configuredReasoningMinimumMaxTokens(env) } : {}),
    // Injected effort wins over a caller budget (Qwen rejects both); models without
    // an effort list must not see a caller effort (K3 accepts max only).
    ...(effort
      ? { requestFields: { reasoning_effort: effort }, dropFields: ['thinking_budget'] }
      : { dropFields: ['reasoning_effort'] }),
  };
}

function providerAttempts(
  provider: ReviewProvider,
  env: ReviewRouterEnv,
  task: FreeTaskProfileId,
): readonly ProviderAttempt[] {
  if (provider.id === 'groq') {
    // The legacy/general lane keeps provider defaults for backward compatibility.
    // Task-specific aliases are the only place where this router adds reasoning_effort.
    if (task === 'general') return [{ model: provider.model, label: 'default' }];
    const supportsReasoning = groqSupportsReasoningEffort(provider.model);
    const effort = task === 'review'
      ? configuredGroqReasoningEffort(
          env.KANAREK_REVIEW_GROQ_REASONING_EFFORT,
          REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_GROQ_REASONING_EFFORT,
        )
      : task === 'judge' || task === 'shitpost'
        ? 'high'
        : task === 'quip'
          ? 'low'
          : 'medium';
    return [{
      model: provider.model,
      label: 'default',
      ...groqTokenLimits(provider.model),
      ...(supportsReasoning
        ? {
            minimumMaxTokens: task === 'review' ? 2_048 : configuredReasoningMinimumMaxTokens(env),
            ...(task === 'review' ? { maximumMaxTokens: 4_096 } : {}),
            requestFields: { reasoning_effort: effort },
          }
        : {}),
    }];
  }
  if (provider.id === 'openrouter') {
    const fallbackModels = provider.fallbackModels ?? [];
    const useReasoning = taskUsesHighReasoning(task);
    const reasoningEffort = configuredReasoningEffort(env);
    const individualAttempt = (
      model: string,
      label: 'default' | 'primary_only' | 'model_fallback',
    ): ProviderAttempt => {
      const profile = OPENROUTER_MODEL_PROFILES.get(model);
      const wanted = useReasoning ? reasoningEffort : 'low';
      const effort = profile?.efforts ? nearestReasoningEffort(wanted, profile.efforts) ?? profile.efforts[0] : wanted;
      return {
        model,
        label,
        ...(profile?.contextTokens ? { maximumContextTokens: profile.contextTokens } : {}),
        ...(profile?.maxOutputTokens ? { maximumMaxTokens: profile.maxOutputTokens } : {}),
        // Thinks either way; light tasks get low effort, still need the floor.
        ...(OPENROUTER_REASONING_MODELS.has(model)
          ? {
              minimumMaxTokens: configuredReasoningMinimumMaxTokens(env),
              requestFields: { reasoning: { effort } },
            }
          : {}),
      };
    };
    const primaryAttempt = individualAttempt(
      provider.model,
      fallbackModels.length ? 'primary_only' : 'default',
    );
    if (task === 'review') {
      // Review: one HTTP request per model; no opaque provider-side fallback chain.
      return [primaryAttempt, ...fallbackModels.map((model) => individualAttempt(model, 'model_fallback'))];
    }
    if (!fallbackModels.length) return [primaryAttempt];
    const chainModels = [provider.model, ...fallbackModels.slice(0, OPENROUTER_CHAIN_FALLBACKS)];
    const chainLimit = (field: 'contextTokens' | 'maxOutputTokens'): number =>
      Math.min(...chainModels.map((model) => OPENROUTER_MODEL_PROFILES.get(model)?.[field] ?? Number.POSITIVE_INFINITY));
    const chainContextLimit = chainLimit('contextTokens');
    const chainOutputLimit = chainLimit('maxOutputTokens');
    return [
      {
        model: provider.model,
        fallbackModels: chainModels.slice(1),
        label: 'fallback_chain',
        // Any fallback can serve this request: respect its lowest known ceiling.
        ...(Number.isFinite(chainContextLimit) ? { maximumContextTokens: chainContextLimit } : {}),
        ...(Number.isFinite(chainOutputLimit) ? { maximumMaxTokens: chainOutputLimit } : {}),
      },
      primaryAttempt,
      ...fallbackModels.map((model) => individualAttempt(model, 'model_fallback')),
    ];
  }
  if (provider.id === 'aihubmix' || provider.id === 'orcarouter') {
    const profiles = provider.id === 'aihubmix' ? AIHUBMIX_MODEL_PROFILES : ORCAROUTER_MODEL_PROFILES;
    return [provider.model, ...(provider.fallbackModels ?? [])].map((model, index) => ({
      model,
      label: index === 0 ? 'default' : 'model_fallback',
      ...profiledAttemptLimits(profiles.get(model), task, env),
    }));
  }
  if (provider.id === 'ollama' && provider.fallbackModels?.length) {
    return [provider.model, ...provider.fallbackModels].map((model, index) => ({
      model,
      label: index === 0 ? 'default' : 'model_fallback',
    }));
  }
  if (provider.id === 'vercel') {
    return [provider.model, ...(provider.fallbackModels ?? [])].map((model, index) => {
      const useReasoning = taskUsesHighReasoning(task) && VERCEL_REASONING_MODELS.has(model);
      const profile = VERCEL_MODEL_PROFILES.get(model);
      return {
        model,
        label: index === 0 ? 'default' : 'model_fallback',
        ...(profile?.contextTokens ? { maximumContextTokens: profile.contextTokens } : {}),
        ...(profile?.maxOutputTokens ? { maximumMaxTokens: profile.maxOutputTokens } : {}),
        ...(useReasoning
          ? {
              minimumMaxTokens: configuredReasoningMinimumMaxTokens(env),
              requestFields: {
                reasoning: { effort: configuredReasoningEffort(env) },
                ...(model === VERCEL_HY3_MODEL
                  ? {
                      temperature: configuredFloat(
                        env.KANAREK_REVIEW_VERCEL_HY3_TEMPERATURE,
                        Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_VERCEL_HY3_TEMPERATURE),
                        0,
                        2,
                      ),
                      top_p: configuredFloat(
                        env.KANAREK_REVIEW_VERCEL_HY3_TOP_P,
                        Number(REVIEW_ROUTER_TUNING_DEFAULTS.KANAREK_REVIEW_VERCEL_HY3_TOP_P),
                        0,
                        1,
                      ),
                    }
                  : {}),
              },
            }
          : {}),
      };
    });
  }
  if (provider.id === 'gemini-standard') {
    // Thinking counts against max_output_tokens. Free tier limits requests and
    // tokens per minute, not output length: use the model's 64K output ceiling and
    // the shared reasoning floor so thinking cannot starve the answer.
    const thinking = task === 'quip' ? 'low' : task === 'shitpost' ? 'medium'
      : configuredGeminiThinkingLevel(env.KANAREK_REVIEW_GEMINI_THINKING_LEVEL);
    return [{
      model: provider.model,
      label: 'default',
      minimumMaxTokens: task === 'quip' ? 2_048 : configuredReasoningMinimumMaxTokens(env),
      maximumMaxTokens: GEMINI_MAX_OUTPUT_TOKENS,
      requestFields: { thinking_level: thinking },
    }];
  }
  if (provider.id === 'gemini-flex') {
    return [{
      model: provider.model,
      label: 'default',
      minimumMaxTokens: configuredReasoningMinimumMaxTokens(env),
    }];
  }
  return [{ model: provider.model, label: 'default' }];
}

// AIHubMix uses 429 both for shared account quota and busy upstream models.
export function classifyAIHubMixError(status: number, preview: string | null): string {
  const message = preview ? badRequestText(preview).toLowerCase() : '';
  if (status === 429 && /rate limited by provider|model (?:is )?busy|upstream (?:is )?busy/.test(message)) {
    return 'http_429_model_busy';
  }
  if (status === 429 && /daily (?:quota|limit|token)|per.day.*limit/.test(message)) {
    return 'http_429_daily_quota';
  }
  if ((status === 404 || status === 410) && /model_retired/.test(message)) {
    return 'http_404_model_retired';
  }
  if (status === 403 && /insufficient balance|recharge.*account|billing cap/.test(message)) {
    return 'http_403_billing_cap';
  }
  return `http_${status}`;
}

// Account quota and upstream capacity require different fallback scopes.
function classifyOpenRouterRateLimit(preview: string | null, headers: Headers): string {
  if (preview) {
    try {
      const body: unknown = JSON.parse(preview);
      if (isObject(body) && isObject(body.error) && isObject(body.error.metadata)) {
        const source = body.error.metadata.limit_source;
        if (source === 'upstream_provider_shared_pool') return 'http_429_model_busy';
        if (typeof source === 'string' && source.startsWith('openrouter_')) return 'http_429';
      }
    } catch {
      // Bounded preview may be truncated.
    }
    if (!headers.has('x-ratelimit-limit') && !headers.has('x-ratelimit-reset') &&
        /temporarily rate.limited upstream/i.test(badRequestText(preview))) return 'http_429_model_busy';
  }
  return 'http_429';
}

function shouldTryNextAttempt(
  provider: ReviewProvider,
  status: number,
  category: string,
  attemptIndex: number,
  attemptCount: number,
  task: FreeTaskProfileId,
): boolean {
  if (attemptIndex + 1 >= attemptCount) return false;
  if (provider.id === 'openrouter') {
    if (task === 'review' && category === 'http_429_model_busy') return true;
    if (status === 404 || (task === 'review' && [410, 502, 503, 504].includes(status))) return true;
    if (status !== 400) return false;
    if (attemptIndex === 0) return true;
    return category === 'http_400_invalid_model';
  }
  if (provider.id === 'aihubmix') {
    if (status === 400) {
      return category === 'http_400_invalid_model' ||
        category === 'http_400_unsupported_parameter';
    }
    // Shared quota/balance will not recover by hammering all free model IDs.
    if (category === 'http_429' || category === 'http_429_daily_quota' ||
        category === 'http_403_billing_cap') return false;
    // A model-specific 403, 404/retirement or busy upstream can use another ID.
    return status === 402 || status === 403 || status === 404 || status === 410 ||
      status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  }
  if (provider.id === 'orcarouter') {
    // Pinned free models: one forbidden model must not stop the rest.
    return status === 402 || status === 403 || status === 404 || status === 408 || status === 409 ||
      status === 425 || status === 429 || status >= 500;
  }
  if (provider.id === 'ollama') {
    return status === 400 || status === 402 || status === 404 || status === 408 ||
      status === 409 || status === 425 || status === 429 || status >= 500;
  }
  if (provider.id === 'vercel') {
    // A Gateway budget rejection applies to the key/project/team, not one model.
    if (status === 402) return false;
    if (status === 400) {
      return category === 'http_400_invalid_model' ||
        category === 'http_400_context_length' ||
        category === 'http_400_unsupported_parameter' ||
        category === 'http_400_no_providers';
    }
    return status === 403 || status === 404 || status === 408 || status === 409 ||
      status === 425 || status === 429 || status >= 500;
  }
  return false;
}

function badRequestText(preview: string): string {
  try {
    const parsed: unknown = JSON.parse(preview);
    const root: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
    if (isObject(root)) {
      if (isObject(root.error) && typeof root.error.message === 'string') return root.error.message;
      if (typeof root.message === 'string') return root.message;
    }
  } catch {
    // Fall back to the bounded raw preview for non-JSON provider errors.
  }
  return preview;
}

function classifyBadRequest(preview: string | null): string {
  if (preview === null) return 'http_400_unreadable';
  if (!preview) return 'http_400';
  const normalized = badRequestText(preview).toLowerCase();
  if (
    normalized.includes('api key') &&
    (normalized.includes('not valid') || normalized.includes('invalid') ||
      normalized.includes('expired') || normalized.includes('revoked') || normalized.includes('blocked'))
  ) return 'http_400_invalid_api_key';
  if (
    normalized.includes('context length') ||
    normalized.includes('context window') ||
    normalized.includes('too many tokens') ||
    normalized.includes('token limit')
  ) return 'http_400_context_length';
  // Vercel: team data policy leaves this model without a provider.
  if (normalized.includes('no providers available')) return 'http_400_no_providers';
  if (
    normalized.includes('models') &&
    (normalized.includes('invalid') || normalized.includes('unknown') || normalized.includes('not found'))
  ) return 'http_400_fallback_models';
  if (
    normalized.includes('model') &&
    (normalized.includes('invalid') ||
      normalized.includes('not found') ||
      normalized.includes('does not exist') ||
      normalized.includes('unavailable'))
  ) return 'http_400_invalid_model';
  if (
    normalized.includes('unsupported parameter') ||
    normalized.includes('unknown parameter') ||
    normalized.includes('unknown field') ||
    normalized.includes('stream_options')
  ) return 'http_400_unsupported_parameter';
  if (
    normalized.includes('message') &&
    (normalized.includes('invalid') || normalized.includes('required') || normalized.includes('must'))
  ) return 'http_400_invalid_message';
  if (normalized.includes('moderation') || normalized.includes('safety')) {
    return 'http_400_moderation';
  }
  return 'http_400_invalid_request';
}

function isClientBadRequestCategory(category: string): boolean {
  return category === 'http_400' ||
    category === 'http_400_context_length' ||
    category === 'http_400_unsupported_parameter' ||
    category === 'http_400_invalid_message' ||
    category === 'http_400_moderation' ||
    category === 'http_400_invalid_request';
}

function classifyGeminiError(status: number, preview: string | null): string {
  if (status === 400) return classifyBadRequest(preview);
  if (status !== 401 && status !== 403 && status !== 429) return `http_${status}`;
  if (preview === null) return `http_${status}_unreadable`;
  const normalized = preview ? badRequestText(preview).toLowerCase() : '';
  if (status === 403) {
    if (
      normalized.includes('spend cap') ||
      normalized.includes('spend_cap') ||
      normalized.includes('billing') ||
      normalized.includes('budget') ||
      normalized.includes('suspended')
    ) return 'http_403_billing_cap';
    if (
      normalized.includes('api key') ||
      normalized.includes('api_key') ||
      normalized.includes('key blocked') ||
      normalized.includes('key restriction')
    ) return 'http_403_api_key_restriction';
    if (normalized.includes('permission denied') || normalized.includes('permission_denied')) {
      return 'http_403_permission_denied';
    }
  }
  if (
    status === 429 &&
    (normalized.includes('quota') ||
      normalized.includes('rate limit') ||
      normalized.includes('resource exhausted') ||
      normalized.includes('resource_exhausted'))
  ) return 'http_429_quota';
  return `http_${status}`;
}

export async function handleReviewRouterRequest(
  request: Request,
  env: ReviewRouterEnv,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === REVIEW_ROUTER_MODELS_PATH) {
    if (request.method !== 'GET') return jsonError('Method not allowed', 'method_not_allowed', 405);
    if (!authorized(request, env)) return jsonError('Unauthorized', 'unauthorized', 401);
    return Response.json({
      object: 'list',
      data: [
        { id: REVIEW_ROUTER_FREE_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_QUIP_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_CODE_REVIEW_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_JUDGE_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_SHITPOST_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_REVIEW_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_PAID_MODEL, object: 'model', owned_by: 'kanarek' },
        { id: REVIEW_ROUTER_WORK_MODEL, object: 'model', owned_by: 'kanarek' },
      ],
    }, { headers: { 'cache-control': 'no-store' } });
  }
  const paidOnce = url.pathname === REVIEW_ROUTER_PAID_ONCE_PATH;
  if (url.pathname !== REVIEW_ROUTER_PATH && !paidOnce) return null;
  if (request.method !== 'POST') return jsonError('Method not allowed', 'method_not_allowed', 405);
  if (!authorized(request, env)) return jsonError('Unauthorized', 'unauthorized', 401);

  let input: JsonObject;
  try {
    const value: unknown = await request.json();
    if (!isObject(value)) return jsonError('Invalid request body', 'invalid_request', 400);
    input = normalizeProviderInput(value);
  } catch {
    return jsonError('Invalid JSON body', 'invalid_json', 400);
  }

  const paidOnly = input.model === REVIEW_ROUTER_PAID_MODEL;
  if (paidOnce && (!paidOnly || input.stream === true)) {
    return jsonError('Single paid submission requires non-streaming paid review', 'invalid_request', 400);
  }
  let attemptedPaidProvider: string | null = null;
  const workOnly = input.model === REVIEW_ROUTER_WORK_MODEL;
  const includePaidReserves = input.model === REVIEW_ROUTER_REVIEW_MODEL;
  const task = reviewRouterTaskProfile(input.model);
  const excluded = excludedProviders(request);
  const onlyProvider = request.headers.get(REVIEW_PROVIDER_ONLY_HEADER)?.trim().toLowerCase();
  if (onlyProvider !== undefined && (input.model !== REVIEW_ROUTER_CODE_REVIEW_MODEL ||
    (!isFreeReviewProvider(onlyProvider) && onlyProvider !== 'workers-ai'))) {
    return jsonError('Invalid free-review provider selection', 'invalid_provider_selection', 400);
  }
  const allowPartial = request.headers.get('x-kanarek-review-partial-ok') === 'true';
  let configured = 0;
  let invalidRequests = 0;
  const failures: string[] = [];
  // Only these can have been charged.
  const submittedFailures: string[] = [];

  const selectedProviders = workOnly
    ? workProviders(env)
    : paidOnly
      ? paidProviders(env)
      : providers(env, includePaidReserves, task);
  const selectedFree = paidOnly || workOnly ? [] : freeProviderOrder(env, task);
  const orderedProviders: Array<ReviewProvider | 'workers-ai'> =
    paidOnly || workOnly ? [...selectedProviders] : [
      ...selectedFree.flatMap((id): Array<ReviewProvider | 'workers-ai'> =>
        id === 'workers-ai' ? ['workers-ai'] : selectedProviders.filter((item) => item.id === id)),
      ...(includePaidReserves
        ? selectedProviders.filter((item) => PAID_PROVIDER_IDS.some((id) => id === item.id))
        : []),
    ];
  for (const provider of orderedProviders) {
    if (paidOnce && attemptedPaidProvider !== null) break;
    if (onlyProvider && (provider === 'workers-ai' ? provider : provider.id) !== onlyProvider) continue;
    if (provider === 'workers-ai') {
      if (excluded.has(provider)) continue;
    configured += 1;
    const workersModel = workersAiModel(env);
    const cooldown = await activeProviderCooldown(env, provider);
    if (cooldown) {
      failures.push(diagnostic(provider, `cooldown_${cooldown.category}`));
      console.info(JSON.stringify({
        kanarekReviewRouter: 'provider_cooldown', task, provider, category: cooldown.category,
      }));
    } else {
      const bindingInput = workersAiInput(input, env);
      if (!bindingInput) {
        failures.push(diagnostic(provider, 'invalid_request'));
        invalidRequests += 1;
      } else {
        const reservationResult = await reserveWorkersAiNeurons(env, bindingInput);
        if (reservationResult.status !== 'reserved') {
          const category = reservationResult.status === 'exhausted' ? 'soft_quota' : 'network';
          await rememberProviderCooldown(provider, category, env);
          failures.push(diagnostic(provider, category));
          console.warn(JSON.stringify({
            kanarekReviewRouter: 'provider_failed', task, provider, category, model: workersModel,
          }));
        } else {
          const reservation = reservationResult.reservation;
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              env.AI!.run(workersModel, bindingInput),
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => reject(new DOMException('Workers AI timed out', 'AbortError')),
                  taskProviderTimeoutMs(timeoutMs(env), task),
                );
              }),
            ]) as ChatCompletionsOutput;
            await settleWorkersAiNeurons(
              env,
              reservation,
              workersAiActualNeurons(result) ?? reservation.neurons,
            );
            console.info(JSON.stringify({
              kanarekReviewRouter: 'selected', task, provider, attempt: 'binding', model: workersModel,
            }));
            await clearProviderCooldown(provider, env);
            return workersAiResponse(result, workersModel);
          } catch (error) {
            await settleWorkersAiNeurons(env, reservation, reservation.neurons);
            const category = workersAiFailureCategory(error);
            await rememberProviderCooldown(provider, category, env);
            failures.push(diagnostic(provider, category));
            console.warn(JSON.stringify({
              kanarekReviewRouter: 'provider_failed', task, provider, category, model: workersModel,
            }));
          } finally {
            if (timeout) clearTimeout(timeout);
          }
        }
      }
    }
      continue;
    }
    if (excluded.has(provider.id)) {
      console.info(JSON.stringify({
        kanarekReviewRouter: 'provider_excluded', task, provider: provider.id,
      }));
      continue;
    }
    const apiKey = provider.apiKey(env)?.trim();
    if (!apiKey) continue;
    configured += 1;
    const cooldown = await activeProviderCooldown(env, provider.id);
    if (cooldown && providerCooldownDurationMs(provider.id, cooldown.category, env) === null) {
      // Old provider-wide timeout/model cooldowns should not hide healthy models.
      await clearProviderCooldown(provider.id, env);
    } else if (cooldown) {
      const category = `cooldown_${cooldown.category}`;
      failures.push(diagnostic(provider, category));
      console.info(JSON.stringify({
        kanarekReviewRouter: 'provider_cooldown', task, provider: provider.id, category: cooldown.category,
      }));
      continue;
    }
    const providerTimeoutMs = taskProviderTimeoutMs(
      provider.timeoutMs ?? timeoutMs(env),
      task,
      provider.id,
    );
    const providerDeadlineAt = Date.now() + providerTimeoutMs;
    const attempts = providerAttempts(provider, env, task);
    // Multi-model providers keep per-model cooldowns so one dead model is skipped
    // instead of failing (or cooling down) the whole provider.
    const multiModel = attempts.length > 1;
    const supportsModelCooldown = ['aihubmix', 'openrouter', 'orcarouter', 'ollama', 'vercel']
      .includes(provider.id);
    let providerFailureCategory = 'unknown';
    let providerInvalidRequest = true;
    let providerRetryAfterMs: number | null = null;
    let outboundAttempts = 0;
    // Billed after an earlier round, while the category still describes the last rejection.
    let billedAfterRound = false;

    // Primaries cooling down will be skipped; they must not cap the live model's time.
    const cooledPrimaries = supportsModelCooldown && multiModel
      ? await Promise.all(attempts.map(async (item) =>
          Boolean(await activeProviderCooldown(env, modelCooldownId(provider.id, item.model)))))
      : attempts.map(() => false);

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
      if (supportsModelCooldown && outboundAttempts >= FREE_PROVIDER_REQUEST_CAP) {
        console.info(JSON.stringify({
          kanarekReviewRouter: 'provider_attempt_cap', task, provider: provider.id,
          attempts: outboundAttempts,
        }));
        break;
      }
      if (paidOnce && outboundAttempts > 0) break;
      const attempt = attempts[attemptIndex];
      if (paidOnce && attempt.fallbackModels?.length) continue;
      const modelKey = modelCooldownId(provider.id, attempt.model);
      // A fallback-chain attempt spans several models; its failure blames none.
      const singleModel = supportsModelCooldown && !attempt.fallbackModels?.length;
      // Never send a cooled-down model: skip the attempt when its primary is
      // cooling, and drop cooled models from a fallback chain. A chain left
      // with no fallbacks is skipped too: its primary-only attempt follows.
      let fallbackModels = attempt.fallbackModels;
      let primaryCooled = false;
      if (singleModel || attempt.fallbackModels?.length) {
        const cooled = await Promise.all(
          [attempt.model, ...(fallbackModels ?? [])].map((model) =>
            activeProviderCooldown(env, modelCooldownId(provider.id, model))),
        );
        primaryCooled = Boolean(cooled[0]);
        if (fallbackModels?.length) fallbackModels = fallbackModels.filter((_, index) => !cooled[index + 1]);
      }
      if (primaryCooled || (attempt.fallbackModels?.length && !fallbackModels?.length)) {
        providerFailureCategory = 'model_cooldown';
        providerInvalidRequest = false;
        console.info(JSON.stringify({
          kanarekReviewRouter: 'provider_skipped', task,
          provider: provider.id,
          category: providerFailureCategory,
          attempt: attempt.label,
          model: attempt.model,
        }));
        continue;
      }
      // Set when this model failed and the provider moves on to its next model.
      let modelFault: string | null = null;
      const succeeded = async (): Promise<void> => {
        await clearProviderCooldown(provider.id, env);
        if (singleModel) await clearProviderCooldown(modelKey, env);
      };
      const remainingProviderMs = Math.max(0, providerDeadlineAt - Date.now());
      const attemptTimeoutMs = modelAttemptTimeoutMs(
        remainingProviderMs, task,
        multiModel && (!supportsModelCooldown || outboundAttempts + 1 < FREE_PROVIDER_REQUEST_CAP) &&
          cooledPrimaries.slice(attemptIndex + 1).some((cooled) => !cooled),
        provider.id,
      );
      if (attemptTimeoutMs <= 0) {
        providerFailureCategory = 'timeout';
        providerInvalidRequest = false;
        break;
      }
      const attemptStartedAt = Date.now();
      const controller = new AbortController();
      const deadlineAt = Date.now() + attemptTimeoutMs;
      const timeout = setTimeout(() => controller.abort(), attemptTimeoutMs);
      try {
        const providerInput: JsonObject = {
          ...providerBaseInput(provider, input),
          ...provider.requestFields,
          ...attempt.requestFields,
          model: attempt.model,
          ...(fallbackModels?.length ? { models: fallbackModels } : { models: undefined }),
        };
        for (const field of attempt.dropFields ?? []) delete providerInput[field];
        const boundedGroq = provider.id === 'groq' && task === 'review'
          && groqSupportsReasoningEffort(attempt.model);
        const groqInput = boundedGroq ? prepareGroqFreeReview(providerInput) : null;
        // Older companion deployments do not understand the partial-review header.
        // Never let one of them certify a partial scan as a full clean review.
        if (groqInput?.partial && !allowPartial) {
          providerFailureCategory = 'partial_unsupported';
          providerInvalidRequest = false;
          break;
        }
        const scopedInput = boundedGroq ? groqInput?.input : providerInput;
        const fittedProviderInput = scopedInput
          ? fitProviderAttemptTokenBudget(scopedInput, attempt)
          : null;
        if (!fittedProviderInput) {
          providerFailureCategory = 'context_budget';
          providerInvalidRequest = false;
          console.info(JSON.stringify({
            kanarekReviewRouter: 'provider_skipped', task,
            provider: provider.id,
            category: providerFailureCategory,
            attempt: attempt.label,
            model: attempt.model,
          }));
          continue;
        }
        const outboundInput = provider.protocol === 'gemini-interactions'
          ? geminiInteractionRequestBody(fittedProviderInput, attempt.model)
          : fittedProviderInput;
        if (!outboundInput) {
          providerFailureCategory = input.stream === true ? 'unsupported_stream' : 'unsupported_input';
          providerInvalidRequest = false;
          console.info(JSON.stringify({
            kanarekReviewRouter: 'provider_skipped', task,
            provider: provider.id,
            category: providerFailureCategory,
            attempt: attempt.label,
            model: attempt.model,
          }));
          break;
        }
        outboundAttempts += 1;
        if (paidOnce) attemptedPaidProvider = provider.id;
        const response = provider.id === 'xai'
          ? await xaiReviewRpcResponse(env, outboundInput, paidOnce)
          : await fetcher(provider.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(provider.protocol === 'gemini-interactions'
              ? { 'x-goog-api-key': apiKey }
              : { Authorization: `Bearer ${apiKey}` }),
            ...provider.headers,
          },
          body: JSON.stringify(outboundInput),
          ...(paidOnce ? { redirect: 'error' as const } : {}),
          signal: controller.signal,
        });
        if (response.ok) {
          if (provider.id === 'xai' && response.headers.get('x-kanarek-review-scope') === 'partial' && !allowPartial) {
            await discard(response);
            providerFailureCategory = 'context_budget';
            providerInvalidRequest = false;
            billedAfterRound = true;
            break;
          }
          if (provider.protocol === 'gemini-interactions') {
            const translated = await geminiInteractionChatCompletion(response, provider);
            if (!translated) {
              providerFailureCategory = 'invalid_response';
              providerInvalidRequest = false;
              console.warn(JSON.stringify({
                kanarekReviewRouter: 'provider_failed', task,
                provider: provider.id,
                category: providerFailureCategory,
                attempt: attempt.label,
                model: attempt.model,
              }));
              break;
            }
            console.info(JSON.stringify({
              kanarekReviewRouter: 'selected', task,
              provider: provider.id,
              attempt: attempt.label,
              model: attempt.model,
            }));
            await succeeded();
            return translated;
          }
          if (provider.id === 'aihubmix') {
            const preview = await responsePreview(response, deadlineAt);
            if (preview === null) {
              await discard(response);
              providerFailureCategory = 'preview_timeout';
              providerInvalidRequest = false;
              console.warn(JSON.stringify({
                kanarekReviewRouter: 'provider_failed', task, provider: provider.id, category: 'preview_timeout',
              }));
              break;
            }
            if (isAIHubMixSoftFailure(preview)) {
              await discard(response);
              providerFailureCategory = 'soft_quota';
              providerInvalidRequest = false;
              console.warn(JSON.stringify({
                kanarekReviewRouter: 'provider_failed', task, provider: provider.id, category: 'soft_quota',
              }));
              break;
            }
          }
          if (provider.id === 'mistral' && input.stream !== true) {
            const translated = await mistralChatCompletion(response);
            if (!translated) {
              providerFailureCategory = 'invalid_response';
              providerInvalidRequest = false;
              console.warn(JSON.stringify({
                kanarekReviewRouter: 'provider_failed', task,
                provider: provider.id,
                category: providerFailureCategory,
                attempt: attempt.label,
                model: attempt.model,
              }));
              if (singleModel) modelFault = providerFailureCategory;
              break;
            }
            console.info(JSON.stringify({
              kanarekReviewRouter: 'selected', task, provider: provider.id, attempt: attempt.label, model: attempt.model,
            }));
            await succeeded();
            return upstreamResponse(translated, provider);
          }
          if (!(await usableCompletionResponse(response, input))) {
            // Reason read from a fresh clone before the body is discarded.
            const diagnostics = await invalidResponseDiagnostics(response, controller.signal, attemptStartedAt);
            await discard(response);
            if (diagnostics.reason === 'aborted') {
              // A 200 whose body stalled until the attempt timer aborted is a timeout,
              // exactly like a request that timed out before headers. Re-throw as
              // AbortError so the catch applies the usual timeout rules and logs once.
              throw Object.assign(
                new DOMException('Response body stalled until the attempt timer aborted', 'AbortError'),
                { reason: 'aborted', elapsedMs: diagnostics.elapsedMs },
              );
            }
            providerFailureCategory = 'invalid_response';
            providerInvalidRequest = false;
            console.warn(JSON.stringify({
              kanarekReviewRouter: 'provider_failed', task,
              provider: provider.id,
              category: providerFailureCategory,
              attempt: attempt.label,
              model: attempt.model,
              ...diagnostics,
            }));
            if (
              (provider.id === 'aihubmix' || provider.id === 'vercel' || provider.id === 'openrouter' ||
                provider.id === 'orcarouter')
              && attemptIndex + 1 < attempts.length
            ) {
              modelFault = providerFailureCategory;
              continue;
            }
            if (singleModel) modelFault = providerFailureCategory;
            break;
          }
          console.info(JSON.stringify({
            kanarekReviewRouter: 'selected', task, provider: provider.id, attempt: attempt.label, model: attempt.model,
          }));
          await succeeded();
          return upstreamResponse(response, provider, groqInput?.partial === true);
        }

        const status = response.status;
        providerRetryAfterMs = status === 429 || status === 503
          ? retryAfterCooldownMs(response.headers.get('retry-after'))
          : null;
        const preview = status === 400 || (
          provider.id === 'openrouter' && status === 429
        ) || (
          provider.id === 'aihubmix' && [403, 404, 410, 429].includes(status)
        ) || (
          provider.protocol === 'gemini-interactions' && (status === 401 || status === 403 || status === 429)
        )
          ? await responsePreview(response, deadlineAt)
          : null;
        providerFailureCategory = provider.protocol === 'gemini-interactions'
          ? classifyGeminiError(status, preview)
          : status === 400
            ? classifyBadRequest(preview)
            : provider.id === 'aihubmix'
              ? classifyAIHubMixError(status, preview)
              : provider.id === 'openrouter' && status === 429
                ? classifyOpenRouterRateLimit(preview, response.headers)
                : `http_${status}`;
        // xAI RPC reports a billed failure as 502/504; keep it distinguishable from an outage.
        const billedCode = provider.id === 'xai' ? response.headers.get(XAI_BILLED_HEADER) : null;
        const xaiContext = provider.id === 'xai' ? response.headers.get(XAI_CONTEXT_HEADER) : null;
        if (xaiContext) {
          providerFailureCategory = 'context_budget';
          billedAfterRound = Boolean(billedCode);
          // Strict RPC local rejection: no provider submission consumed.
          if (paidOnce && xaiContext === 'xai_context_budget' && !billedCode) {
            attemptedPaidProvider = null;
            outboundAttempts -= 1;
          }
        } else if (billedCode && XAI_BILLED_FAILURE_CODES.has(billedCode)) {
          providerFailureCategory = 'invalid_response';
        } else if (billedCode) {
          billedAfterRound = true;
        } else if (provider.id === 'xai' && response.headers.has(XAI_SETUP_HEADER)) {
          providerFailureCategory = 'setup_failed';
        }
        // After a billed round the request was evidently valid.
        if (billedAfterRound || status !== 400 || !isClientBadRequestCategory(providerFailureCategory)) {
          providerInvalidRequest = false;
        }
        if (singleModel && (['http_404', 'http_404_model_retired', 'http_410', 'http_400_invalid_model',
          'http_429_model_busy'].includes(providerFailureCategory) ||
          (provider.id === 'orcarouter' && providerFailureCategory === 'http_403'))) {
          modelFault = providerFailureCategory;
        }
        await discard(response);
        console.warn(JSON.stringify({
          kanarekReviewRouter: 'provider_failed', task,
          provider: provider.id,
          status,
          category: providerFailureCategory,
          attempt: attempt.label,
          model: attempt.model,
        }));

        if (shouldTryNextAttempt(
          provider,
          status,
          providerFailureCategory,
          attemptIndex,
          attempts.length,
          task,
        )) {
          modelFault = providerFailureCategory;
          continue;
        }
        // Every upstream rejection belongs to this provider, not the caller.
        // Fail over even on unexpected 4xx codes (e.g. disabled endpoint).
        break;
      } catch (error) {
        const category = error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'network';
        providerFailureCategory = category;
        providerInvalidRequest = false;
        // Only the re-thrown stalled-body abort carries diagnostics; a plain
        // timeout or network error logs without them.
        const stalledBody = error instanceof DOMException && error.name === 'AbortError' &&
          (error as unknown as JsonObject).reason === 'aborted'
          ? { reason: 'aborted', elapsedMs: (error as unknown as JsonObject).elapsedMs }
          : {};
        console.warn(JSON.stringify({
          kanarekReviewRouter: 'provider_failed', task, provider: provider.id, category,
          attempt: attempt.label, model: attempt.model,
          ...stalledBody,
        }));
        const localBudgetCutoff = category === 'timeout' && controller.signal.aborted &&
          attemptTimeoutMs < remainingProviderMs;
        if (
          (provider.id === 'aihubmix' || provider.id === 'orcarouter' ||
            provider.id === 'ollama' || provider.id === 'vercel' ||
            (provider.id === 'openrouter' && task === 'review'))
          && (category !== 'timeout' || task !== 'general')
          && attemptIndex + 1 < attempts.length
          && Date.now() < providerDeadlineAt
        ) {
          // A deliberate time slice is not evidence that this model is unhealthy.
          modelFault = localBudgetCutoff ? null : category;
          continue;
        }
        break;
      } finally {
        clearTimeout(timeout);
        if (modelFault && singleModel) {
          await rememberProviderCooldown(modelKey, modelFault, env, modelCooldownDurationMs(env, modelFault, provider.id));
        }
      }
    }
    const defaultCooldownMs = providerCooldownDurationMs(provider.id, providerFailureCategory, env);
    await rememberProviderCooldown(
      provider.id, providerFailureCategory, env,
      defaultCooldownMs === null ? null : (providerRetryAfterMs ?? defaultCooldownMs),
    );
    failures.push(diagnostic(provider, providerFailureCategory));
    const billingCategory = billedAfterRound ? 'invalid_response' : providerFailureCategory;
    if (outboundAttempts > 0) submittedFailures.push(diagnostic(provider, billingCategory));
    if (providerInvalidRequest) invalidRequests += 1;
    // A submitted paid review that likely billed ends the queue: another reserve would
    // charge for the same review. Work turns keep failing over.
    if ((paidOnly || includePaidReserves) && outboundAttempts > 0 &&
        likelyBilledFailure(provider.id, billingCategory)) break;
  }



  if (!configured) {
    return jsonError('Review router is not configured', 'review_router_unconfigured', 503);
  }
  if (invalidRequests === configured && attemptedPaidProvider === null) {
    return jsonError(diagnosticMessage('Invalid review request', failures), 'invalid_request', 400);
  }
  const likelyBilled = billedPaidProvider(submittedFailures);
  const billed = attemptedPaidProvider ?? likelyBilled;
  // A billed outcome is final: never answer it with a retry-me 429.
  const quotaOnly = !likelyBilled && failures.length > 0 &&
    failures.every((failure) => isQuotaFailure(failure.split(':', 2)[1] ?? ''));
  const exhausted = jsonError(
    diagnosticMessage('Review providers unavailable', failures),
    'review_router_exhausted',
    quotaOnly ? 429 : 502,
  );
  if (billed) exhausted.headers.set(REVIEW_BILLED_PROVIDER_HEADER, billed);
  return exhausted;
}

// Paid provider that generated (unusable 200) or was cut off mid-generation:
// the caller must not retry it, or the same review is billed twice.
export function billedPaidProvider(failures: readonly string[]): string | null {
  for (const failure of failures) {
    const [id, category] = failure.split(':', 2);
    if (likelyBilledFailure(id, category)) return id;
  }
  return null;
}

function likelyBilledFailure(id: string | undefined, category: string | undefined): boolean {
  return PAID_PROVIDER_IDS.some((paid) => paid === id) &&
    (category === 'invalid_response' || category === 'timeout');
}
