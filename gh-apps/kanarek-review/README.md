# Kanarek Review

[![GitHub Apps CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** Private review provider Worker; only Companion calls it through a Service Binding.
> **Validate:** `cd gh-apps/kanarek-review && npm ci && npm run check`.
> **Boundary:** owns routing/model ordering and cooldowns, **not** GitHub review publication (Companion owns that).

Private review-provider Worker for `kanarek-companion`. Owns provider credentials, routing, cooldowns, model fallback. Free-first pool (Gemini Standard when unbilled), optional paid DeepSeek/Mistral reserves. Does **not** own GitHub webhook handling, PR context collection, review publication, status comments, quip-bank semantics. Boundary keeps provider credential set and deploy cadence independent from the shared automation Worker.

## Who owns what

| Concern | Owner | Main knobs |
| --- | --- | --- |
| PR status quips | `kanarek-companion` | `../kanarek-companion/wrangler.jsonc` |
| PR review policy/context | `kanarek-companion` | `KANAREK_WEBHOOK_REVIEW_*` |
| Free/paid model routing | `kanarek-review` | this `wrangler.jsonc` |
| Shitpost generation contract | Shitpost Reactor Action | `../shitpost-reactor/limits.mjs` |
| Shitpost provider choice | `kanarek-shitpost-free` task policy | this Worker |

Quips, reviews, shitposts are clients of one routing layer. Quips also use direct provider slots; shared `free-router` slot (when companion enables it), PR reviews, Shitpost Reactor converge on `kanarek-review`. Paid reserves only for review/work synthetic contracts, never `kanarek-review-free`.

Gemini: native stable `v1/interactions` endpoint, explicit thinking level. Unbilled Standard in free pool; Flex paid only when `KANAREK_REVIEW_GEMINI_SERVICE_TIER=flex`. Router translates OpenAI-compatible text/tool contract to Interactions steps and back. Stateless (`store: false`), API key via `x-goog-api-key`. Tool-call responses carry private Kanarek replay metadata for resending model-generated thought/signature steps; stripped before other providers. Non-streaming: streaming request skips it.

## Grok paid-review settings

`wrangler.jsonc` owns `KANAREK_REVIEW_XAI_MODEL` (default `grok-4.7`) and `KANAREK_REVIEW_XAI_REASONING_EFFORT` (`low`/`medium`/`high`/`xhigh`; default `high`).

Paid review initial output budget from `../kanarek-companion/wrangler.jsonc` via `KANAREK_WEBHOOK_REVIEW_PAID_MAX_OUTPUT_TOKENS` (currently `65536`, accepted 512–65536; invalid uses default). Grok clamps: direct/terminal 32768 output tokens, tool rounds 16384, sum of requested output limits 114688 per agent session. Reserve full terminal allowance before evidence calls: up to five evidence rounds plus final, subject to input/deadline limits. Lower requested limits preserved; malformed RPC request limits rejected. Larger review budget leaves room for reasoning/tool calls; quip settings unchanged. Larger reported output usage consumes additional budget. Missing usage never releases reservation. Record numeric usage, reasoning, reported cost even on incomplete responses. Provider-side limits/accounting not a hard billing guarantee; validate in live recovery gates. Input limits: 64 KiB/request, 192 KiB/session, 12 KiB/tool page. HTTP 403 stops review; no second submission (some rejections may incur fees). No redirects. Request ceilings, not guaranteed monetary ceiling. DeepSeek overrides: `KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS` (currently `131072`).

No independent Grok Actions reviewer. `KANAREK_XAI_MAX_OUTPUT_TOKENS` on companion config is for **quip** generation, not review. API key bound to automation Worker; router invokes private `XAI_REVIEW_RPC` service binding. Model selected by private router. Automation RPC not an HTTP endpoint; accepts validated Grok model name from trusted binding, no mirrored provider-model allowlist.

### Grok recovery gates (disabled in production)

Run from `gh-apps/kanarek-companion` on Node 26. One stage per invocation; dry-run unless `--live` explicit. Key via existing environment only. No CI inference, retries, production PR data, web search, publication.

| Stage | Command (append `--live` only for authorized probe) | Pass |
| --- | --- | --- |
| 0 | `node scripts/xai-probe.ts models` | Model visible; no inference |
| 1 | `node scripts/xai-probe.ts text` | Plain Responses API returns OK |
| 2 | `node scripts/xai-probe.ts json` | Small strict schema |
| 3 | `node scripts/xai-probe.ts review` | Review schema; synthetic defect |

Each generation: low reasoning, max 1024 output tokens (2048 for review). Usage retained in sanitized stdout even on incomplete output. Rejection metadata only; no raw provider body. At current Grok 4.7 output rates, token caps ≈ $0.006/$0.012 output before input and provider fees. Not a guaranteed monetary ceiling. See [pricing](https://docs.x.ai/developers/models/grok-4.7) and [Responses API](https://docs.x.ai/developers/rest-api-reference/inference/responses).

Manual validation (2026-12-06): stages 0–3 passed. Synthetic custom-tool round and stateless continuation passed after omitting both `tools` and `tool_choice` on terminal request; empty tools plus choice `none` returned HTTP 400. Production remains disabled.

Do not advance on failure. Remaining gates:

- Tiny known PR via existing private RPC; verify findings and billing.
- Validate bounded agent session on tiny controlled fixture; measure actual cost.
- Durable per-head paid receipt; no replay after ambiguous submission.
- Keep quip xAI disabled; restore review queue only after successful gates.

## How it is called

Public GitHub webhook lands in `kanarek-companion`. Review-eligible PRs debounced/contextualized by `../kanarek-companion/src/companion/webhook-review.ts`, sent to this Worker via same-account `KANAREK_REVIEW_SERVICE` Service Binding.

Shared runtime also uses router for quip generation through `free-router` slot. Place in `KANAREK_PROVIDER_ORDER` and whether it runs (`KANAREK_FREE_ROUTER_ENABLED`) are companion settings; deployed config sends all quips through it. Review and quips share only provider routing/cooldowns; prompts, validation, persistence, retry semantics separate.

Internal OpenAI-compatible surface:

- `POST /review-router/v1/chat/completions`
- `POST /review-router/v1/systemone` for private rotating System One L2 pool
- `GET /review-router/v1/models`
- `GET` or `HEAD /health`

Task contracts over one shared provider inventory. Legacy `kanarek-review-free` = backward-compatible general free lane for Telegram, lightweight Pet Dispatcher work, other existing callers. `kanarek-quip-free`, `kanarek-code-review-free`, `kanarek-judge-free`, `kanarek-shitpost-free` reuse same credentials/cooldowns with different provider/model order and reasoning settings. `kanarek-review` = combined free-first review contract; `kanarek-review-paid` = paid-only review escalation; `kanarek-work-paid` = paid agent-work contract for Pet Dispatcher explicit multi-step work.

`x-kanarek-review-exclude-provider`: one provider id or comma-separated list. Companion sweeps free pool one provider at a time on unusable review output; escalates to `kanarek-review-paid` only after sweep exhausted.

Non-streaming free, combined, paid-review and paid-work calls reject HTTP 200 with no assistant text, refusal, or tool call. Prevents paid DeepSeek JSON-mode whitespace response treated as successful; allows next eligible provider. Valid tool calls with null content accepted only with valid function-call shapes; streamed calls preserve pass-through.

Free PR reviews request up to 65,536 output tokens by default. Upstream generation budget, not post-generation length filter; known model output/context ceilings take precedence; Groq separate free TPM allowance requires smaller, sometimes partial review. Paid review headroom independent. Invalid free completions log `finishReason` and token usage metadata (never response text); token exhaustion distinguishable from wrong-language/malformed JSON. Clean reviews (`no_findings`) recorded without posting GitHub comment; absence of comment not a provider failure.

`workers_dev` and preview URLs disabled. Shared Worker adds internal trust header/bearer before invoking service binding; callers do not receive provider credentials.

## Provider chain

Production provider/model order maintained **only** in [`wrangler.jsonc`](wrangler.jsonc) under `KANAREK_REVIEW_ROUTING` JSON binding. Code defines supported provider IDs, API adapters, per-model safety limits; no second queue or model catalog.

- `providerOrders.general` = general free lane; `quip`, `review`, `judge`, `shitpost` override for respective tasks. Omitted task orders inherit `general`; `[]` disables that free lane. Omit unused provider/model pools. CI validates supplied entries, not fixed roster.
- `taskModels.<provider>.<task>` lists preferred models first, then appends unique models from `taskModels.<provider>.general`. Missing task lists inherit `general`; explicit empty task list disables that provider for the task.
- `decisionModels` = separate, free decision-only System One pool.
- `KANAREK_REVIEW_PAID_PROVIDER_ORDER` controls paid review queue; runs only after free review phase or when explicitly requested. Empty/omitted paid order disables paid queue. Empty/omitted decision order/model lists use decision adapter defaults.

Provider order exact. Model preferences use only configured task and general lists (deduplicated); no hidden catalogs or extra providers. Multi-model free gateways: max three outbound requests per router call. Cooldown and context skips do not consume request budget. Non-review OpenRouter fallback chains can contain multiple models in one request.

Production deadlines per provider (wall time, not CPU): general 120s, quip 90s, judge 180s, free review 360s (180s model slice when another attempt remains), shitpost 25min (10min model slice when another attempt remains, except OpenRouter upstream fallback chain). Paid review retains existing deadline. Caller deadlines can end earlier: companion review 810s sweep budget, Reactor 30min overall. No timeout is evidence of exhausted account quota by itself. Legacy model/order env variables accepted only for callers without corresponding structured task/general list; production does not set duplicated global model lists.

Provider and individual model cooldowns skip unavailable entries without reordering. API key per provider is a Worker secret. Optional `workers-ai` entry follows same explicit ordering if enabled. Production keeps Workers AI disabled to preserve shared account neuron budget for Botek; no Workers AI route in production queues.

Private System One route separate from OpenAI-compatible chat router. Forwards at most 16 typed `choice`/`noul`/`score` questions through rotating decision-only pool:

1. AIHubMix `decision-model-preview`, then `mammoth-1-free` (27B), `elephant-1-free` (9B), both 16K context, and `span-01-lite-free`
2. OpenRouter Decisions: `decisionModels.openrouter` queue
3. QwenCloud `decision-model-preview`

Vercel AI Gateway adapter in code but out of provider order: free `laya-free` ID gone, `laya` billed.

Primary provider rotated deterministically from review state so all three access paths receive real traffic while free; remaining configured providers are fallbacks. AIHubMix uses `/v1/systemone`; decision models never enter chat pool. OpenRouter uses native `/api/alpha/decisions` runtime. Answers must match each requested question type and criteria, finite probabilities in `0..1`. Free model IDs may resolve to versioned response IDs. Each decision provider keeps independent short-lived cooldown. Experimental decision pool has own 25-second total budget. If entire decision pool fails, Companion still gives existing generative L2 judge normal pass; if that also fails, verified L1 findings published unchanged. Paid review skips L2 (larger context can exceed decision runtimes' input windows).

Review sends **one request per model**, never hidden upstream `models` chain. Companion bounds each sweep and L2 by 15-minute alarm wall time.

Free first, then paid: Companion sweeps free queue (each provider excluded after unusable answer; clean verdict needs two free providers); only exhausted free sweep or rejected findings escalate to `kanarek-review-paid`. Paid pass makes one router call: paid review queue fails over on rejections before generation, stops at first submitted provider that likely billed (unusable answer or timeout; `kanarek-work-paid` still fails over). Anything billed is final, never retried — unusable answer (`invalid_output`/`invalid_findings`, also when router discarded it, Grok returned truncated/empty output, or provider timed out mid-generation; router names it in `x-kanarek-review-billed-provider`), paid call cut off by alarm budget (`paid_timeout`), or failed GitHub publication (`publish_failed`). These outcomes settle the head; redelivered webhook does not pay again. Only paid pass where no provider answered retries with backoff.

Router moves to next listed model/provider on unusable responses, request rejections, quota exhaustion, authentication failures, upstream unavailability. Never tries omitted provider. Live `/health` payload lists effective general and task queues in `providerPool.freeOrder` and `providerPool.taskOrders`; readiness signal reflects configuration/cooldowns, not guaranteed successful inference. Paid providers follow own explicitly configured order.

Vercel AI Gateway classified as `monthly-free-credit`. Account-level $5/month spend cap is guardrail; zero-price models and models consuming included monthly allowance both part of free budget. Cap enforced at Vercel, not duplicated here. Gateway HTTP 402 stops gateway sweep, activates provider cooldown; other models cannot restore exhausted scope. Context/output limits checked before dispatch; model-specific context rejection can fall through without cooling that model for smaller requests. Model rejected by team data policy (400 `no_providers_available`, 403) skipped. `beam-contributor` and `glyph-cluster` keep or train on prompts; only in `review` and `judge` lists, never `general`.

Hugging Face PublicAI omitted from production queues: Hub provider catalog returned no PublicAI models, former Bielik model has no inference-provider mapping (2026-12-03). Keep adapter for verified future route; do not silently select different, potentially billed provider.

Reasoning capability-aware, not provider-wide. Review, judge, shitpost lanes give known reasoning-capable Vercel and OpenRouter models high reasoning with at least 16K completion-token headroom. Heterogeneous OpenRouter fallback chains do not inherit that optional field. Groq task lanes keep task-specific effort, same floor when reasoning enabled; large Groq requests conservatively fitted to model context window before dispatch, skipped if 16K reasoning floor cannot fit. AIHubMix and OrcaRouter pinned models carry per-model profiles (`*_MODEL_PROFILES` in `src/review-router.ts`, from providers' model catalogs): context window (oversized payloads skip to next model), output ceiling, 16K floor for models that think by default, `reasoning_effort` snapped to model's accepted levels (low for quips, configured effort for reasoning lanes). Models without effort list never get the field; unknown models pass through unchanged. Gemini Flex uses `KANAREK_REVIEW_GEMINI_THINKING_LEVEL` with same floor, strips deprecated sampling/thinking-budget/candidate-count fields from shared OpenAI-compatible callers. DeepSeek keeps separate high-effort 128K contract. Dormant Workers AI fallback configured for 16K output headroom; production keeps disabled while account neuron budget belongs to Botek.

Vercel AI Gateway uses model chain, not one fixed model. HY4 Flash, Ultramarine 1 Flash, Inkling 2 Small join credit-backed reasoning pool. Prefer affordable task models; keep Laguna Free within three-request cap. General holds backups, not unlimited sweep. Expired Ling Free replaced by credit-backed Ling variants; Vercel NVIDIA Lightning Free endpoint trial-only, omitted from Vercel routing. Muse Spark Open omitted for cost. Parallel Decisions Fast is web-grounded, not code-only L2 judge; keep out of review prompts. Free promotion ends 2026-11-23. Hy3 (`tencent/hy3`), Qwen 3.8 Omni, Ling 3.1 Flash, Laguna S 2.1 receive shared reasoning policy for reasoning-heavy tasks. Hy3 alone keeps Tencent recommended `temperature: 0.9`/`top_p: 1.0` sampling overrides. Qwen 3 Coder does not receive synthetic reasoning fields; requests clamped to 8K output limit. Known lower per-model output ceilings applied before dispatch; callers asking for larger supported ceiling keep it.

OrcaRouter calls named free models only (currently `deepseek/deepseek-v4.1-flash-1214-free` and `z-ai/glm-5.3-flash-free`); `orcarouter/auto` and `orcarouter/free` routes unreliable, not used. Per-model cooldowns skip model that rotates out until it recovers. Spend limits and routing policy must remain enforced in OrcaRouter itself.

DeepSeek: official OpenAI-compatible endpoint with `deepseek-flash`. Both paid contracts enable high-effort thinking with 128K generation ceiling; paid review allows 300 s per request. Review contract forces JSON output, uses expanded review context profile; work contract deliberately does not force JSON (native tool calls remain available), allows longer model-turn timeout. Both kept out of `kanarek-review-free` so lightweight callers cannot spend user's DeepSeek balance. HTTP 402 balance exhaustion enters normal quota cooldown/fallback path.

Deployed paid queue: DeepSeek alone. Mistral, Gemini, Grok supported in code but not configured.

Mistral: paid reserve; paid queue order from `KANAREK_REVIEW_PAID_PROVIDER_ORDER` in `wrangler.jsonc` (work contract skips Grok, `gemini-flex` drops out on Standard tier). Official OpenAI-compatible endpoint with `mistral-large-4`. `KANAREK_REVIEW_MISTRAL_MODEL` default empty only when variable missing; production pins model in `wrangler.jsonc`. Paid review contract forces JSON output, `reasoning_effort` at `KANAREK_REVIEW_MISTRAL_REASONING_EFFORT` (default `high`), caps generation at `KANAREK_REVIEW_MISTRAL_MAX_TOKENS` (currently `65536`); work contract keeps native tool calls without JSON mode. Mistral never serves `kanarek-review-free`; without `MISTRAL_API_KEY` router skips it without failing queue.

Gemini: native Interactions endpoint. `KANAREK_REVIEW_GEMINI_SERVICE_TIER=standard` omits `service_tier` (Standard is Google default), joins free pool. Free tier limits requests and tokens per minute, not output length; thinking counts against `max_output_tokens`, so non-quip tasks get 16K reasoning floor up to model's 64K ceiling (quips: low thinking, 2K floor). `gemini-flex` paid fallback omitted in this mode to avoid retrying same unbilled key after free attempts. Reactor candidates use `thinking_level: medium`; judges and review tasks keep configured reasoning level. Provider keys in shared private router. Switching back to `flex` restores old paid reserve; neither mode overrides project's actual Google billing status. Quota 429s continue through shared cooldowns.

Quota-limited providers use `KANAREK_REVIEW_COOLDOWNS`, a Durable Object hosted by shared `automation` Worker. Cooldown not a health verdict: free quota, capacity, authentication, transient failures are expected operational states, only suppress repeated calls for bounded period. Deterministic request-shape/context incompatibilities handled by admission/fallback policy instead of long-lived provider state.

Cooldowns escalate: failure after previous cooldown expired doubles base (quota 10 min, out-of-credit `http_402`/`http_403_billing_cap` 30 min, transient 30 s) up to 6 h; failures during active cooldown count once. Success clears strikes; also age out after 12 h without failures. Multi-model providers (OpenRouter, AIHubMix, Vercel) keep same per-model state (`<provider>#<model>`): model that fails while provider moves on is skipped next time. Fallback-chain attempts blame no single model.

Workers AI fallback (when enabled): guarded daily-neuron budget. Currently disabled in production so Botek has exclusive use of account allocation. Provider health exposed in `/health` without leaking upstream response bodies or credentials.

## Review contract versus provider routing

This Worker does not decide whether a PR should be reviewed or whether a finding is publishable.

`../kanarek-companion/src/companion/webhook-review.ts` owns:

- repository and PR eligibility;
- one-minute-by-default debounce and exact-head dedupe;
- bounded diff/repository/dependency context;
- stale head/base revalidation;
- Simplified-Chinese JSON review contract;
- finding count, path, RIGHT-side line-anchor validation;
- final PR revalidation and native GitHub review publication;
- bounded retry scheduling when providers fail or output cannot be normalized.

Provider routing returns completion plus provider metadata. Caller decides whether completion can mutate GitHub.

## Configuration

`wrangler.jsonc` defines Worker, version metadata, provider model defaults, dormant Workers AI settings, cooldown binding, observability. No Workers AI binding while allocation reserved for Botek.

Important variables:

- `KANAREK_REVIEW_ROUTER_TIMEOUT_MS`
- `KANAREK_REVIEW_DECISION_TIMEOUT_MS`
- `KANAREK_REVIEW_QUOTA_COOLDOWN_MS`
- `KANAREK_REVIEW_TRANSIENT_COOLDOWN_MS`
- `KANAREK_REVIEW_WORKERS_AI_ENABLED`
- `KANAREK_REVIEW_WORKERS_AI_DAILY_NEURONS`
- `KANAREK_REVIEW_WORKERS_AI_MODEL`
- `KANAREK_REVIEW_WORKERS_AI_MAX_OUTPUT_TOKENS`
- `KANAREK_REVIEW_AIHUBMIX_MODELS`
- `KANAREK_REVIEW_OPENROUTER_MODELS`
- `KANAREK_REVIEW_ORCAROUTER_MODELS`
- `KANAREK_REVIEW_OLLAMA_MODELS`
- `KANAREK_REVIEW_GROQ_MODEL`
- `KANAREK_REVIEW_GROQ_REASONING_EFFORT`
- `KANAREK_REVIEW_VERCEL_MODELS`
- `KANAREK_REVIEW_REASONING_MIN_MAX_TOKENS`
- `KANAREK_REVIEW_REASONING_EFFORT`
- `KANAREK_REVIEW_VERCEL_HY3_TEMPERATURE`
- `KANAREK_REVIEW_VERCEL_HY3_TOP_P`
- `KANAREK_REVIEW_HUGGINGFACE_MODEL`
- `KANAREK_REVIEW_PAID_PROVIDER_ORDER`
- `KANAREK_REVIEW_DEEPSEEK_MODEL`
- `KANAREK_REVIEW_DEEPSEEK_THINKING`
- `KANAREK_REVIEW_DEEPSEEK_REASONING_EFFORT`
- `KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS`
- `KANAREK_REVIEW_MISTRAL_MODEL`
- `KANAREK_REVIEW_MISTRAL_REASONING_EFFORT`
- `KANAREK_REVIEW_MISTRAL_MAX_TOKENS`
- `KANAREK_REVIEW_GEMINI_MODEL`
- `KANAREK_REVIEW_GEMINI_SERVICE_TIER`
- `KANAREK_REVIEW_GEMINI_THINKING_LEVEL`
- `KANAREK_REVIEW_WORK_TIMEOUT_MS`

Shared runtime independently controls webhook review enablement, repository eligibility, debounce/context/output limits, Workers AI usage.

## Secrets

Provider credentials belong here. Deployed set: AIHubMix, OpenRouter, OrcaRouter, Groq, Vercel AI Gateway, DeepSeek. Other names supported by code but not configured. `automation-sync` does not upload `AIHUBMIX_API_KEY`; set on Worker directly.

- `AIHUBMIX_API_KEY`
- `OPENROUTER_API_KEY`
- `QWEN_API_KEY` (optional QwenCloud Decision path)
- `OLLAMA_API_KEY`
- `GROQ_API_KEY`
- `AI_GATEWAY_API_KEY`
- `ORCAROUTER_API_KEY`
- `HUGGINGFACE_API_KEY`
- `DEEPSEEK_API_KEY` (optional direct paid PR-review reserve)
- `MISTRAL_API_KEY` (optional paid Mistral review reserve)
- `GEMINI_API_KEY` (free Standard if billing disabled; paid Flex only when explicitly configured)

Shared runtime keeps only `KANAREK_REVIEW_ROUTER_TOKEN` for private proxy contract. Direct quip slots disabled; gets no provider credentials from `automation-sync`.

Repository copies of provider secrets, when present, exist only for manual credential-sync workflow. Target repositories do not need provider credentials.

## Source map

- `src/index.ts`: health surface, trusted service-binding request adaptation.
- `src/review-router.ts`: provider definitions, model chains, error categorization, cooldown handling, health, completion routing.
- `test/`: provider routing, fallback, cooldown, protocol regression tests.
- `../kanarek-companion/src/companion/review-service.ts`: caller-side Service Binding adapter.
- `../core/review-service-protocol.ts`: internal paths, trust headers, health types.
- `../core/review-cooldown-store.ts`: shared Durable Object implementation used by this Worker.
- `../core/auth.ts`: shared bearer check.

## Build

From `gh-apps/kanarek-review`:

```sh
npm run check
npm run deploy
```

Workers Builds: root directory `gh-apps/kanarek-review`, watch `gh-apps/kanarek-review/**` plus `gh-apps/core/**`.

## Operator routing settings

Edit [`wrangler.jsonc`](wrangler.jsonc). Single `KANAREK_REVIEW_ROUTING` binding holds all free queues:

- `providerOrders`: `general`, `quip`, `review`, `judge`, `shitpost`. Each list exact and ordered. Missing task lists inherit `general`.
- `taskModels`: per-provider `general` pool and task preferences. Nonempty task lists prepend preferences to deduplicated general pool; `[]` disables that pool for the task.
- `decisionModels`: independent decision model queue per provider.

Cloudflare caps each var at 5 KiB (CI checks); in task list name only what must run before `general` order.

Provider lists never append omitted providers. Model lists append only explicit `general` entries, max three outbound requests per free multi-model provider per router call. Keep Workers AI absent unless deliberately enabled with binding, model, neuron budget. Provider API credentials are secrets, never routing variables.

`KANAREK_REVIEW_PAID_PROVIDER_ORDER` separate top-level setting for paid escalation queue. Other top-level variables configure timeouts, cooldowns, reasoning, provider-specific API behavior, **not duplicate model-order lists**. For legacy callers with no structured route, router accepts old env settings without modifying production configuration.

Grouped JSON object counts as one Worker binding, leaves room for provider secrets under Workers Free plan limits. Tests validate actual Wrangler values rather than duplicating inventories in TypeScript.
