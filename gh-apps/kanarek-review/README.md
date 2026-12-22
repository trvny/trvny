# Kanarek Review

[![GitHub Apps CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** Private review provider Worker; only Companion calls it through a Service Binding.
> **Validate:** `cd gh-apps/kanarek-review && npm ci && npm run check`.
> **Boundary:** owns routing/model ordering and cooldowns, **not** GitHub review publication (Companion owns that).

`kanarek-review` is the private review-provider Worker used by the shared
`kanarek-companion` runtime. It owns provider credentials, routing, cooldowns,
and model fallback. The normal pool is free-first, including Gemini Standard when
the project is unbilled, with optional paid DeepSeek and Mistral reserves. It does **not** own
GitHub webhook handling, PR context collection, review publication, status
comments, or quip-bank semantics.

Keeping this boundary separate means the provider credential set and deploy
cadence can evolve without turning the shared automation Worker into a bag of
provider secrets.

## Who owns what

| Concern | Owner | Main knobs |
| --- | --- | --- |
| PR status quips | `kanarek-companion` | `../kanarek-companion/wrangler.jsonc` |
| PR review policy/context | `kanarek-companion` | `KANAREK_WEBHOOK_REVIEW_*` |
| Free/paid model routing | `kanarek-review` | this `wrangler.jsonc` |
| Shitpost generation contract | Shitpost Reactor Action | `../shitpost-reactor/limits.mjs` |
| Shitpost provider choice | `kanarek-shitpost-free` task policy | this Worker |

Quips, reviews, and shitposts are clients of one routing layer rather than
separate provider stacks. Quips can also use their direct provider slots; the
shared `free-router` slot (when companion enables it), PR reviews, and Shitpost
Reactor all converge on `kanarek-review`. Paid reserves are available only to the review/work synthetic
contracts, never to `kanarek-review-free`.

Gemini uses Google's native stable `v1/interactions` endpoint with explicit
thinking level. The unbilled Standard route is in the free pool; Flex is an optional
paid mode only when `KANAREK_REVIEW_GEMINI_SERVICE_TIER=flex`. The router translates its existing
OpenAI-compatible text/tool contract to Interactions steps and converts Gemini
model output/function-call steps back to the same OpenAI-compatible response
shape, so callers do not need a second protocol. Gemini requests are stateless
(`store: false`) and send the API key through `x-goog-api-key`. Tool-call
responses carry private Kanarek replay metadata so subsequent Gemini turns can
resend model-generated thought/signature steps exactly as required; that metadata
is stripped before requests reach any other provider. Gemini Interactions is
intentionally non-streaming: a streaming request skips it rather than receiving
a fake or incompatible stream.

## Grok paid-review settings

`wrangler.jsonc` owns the paid Grok provider's `KANAREK_REVIEW_XAI_MODEL`
(default `grok-4.7`) and `KANAREK_REVIEW_XAI_REASONING_EFFORT`
(`low`, `medium`, `high`, or `xhigh`; default `high`).

Paid review requests get their initial output budget from
`../kanarek-companion/wrangler.jsonc` via
`KANAREK_WEBHOOK_REVIEW_PAID_MAX_OUTPUT_TOKENS` (currently `65536`,
accepted 512–65536; invalid configuration uses its default). Grok clamps
direct or terminal requests to 32768 output tokens, tool rounds to 16384,
and the sum of requested output limits to 114688 per agent session.
Reserve the full terminal allowance before evidence calls: up to five
evidence rounds plus final, subject to input/deadline limits. Lower requested
limits are preserved; malformed RPC request limits rejected. The larger
review budget leaves room for reasoning and tool calls; quip settings unchanged.
Larger reported output usage consumes additional budget. Missing usage never
releases reservation. Record numeric usage, reasoning and reported cost even
on incomplete responses. Provider-side limits and accounting are not a hard
billing guarantee; validate actual usage in the live recovery gates. Existing input
limits: 64 KiB/request, 192 KiB/session, 12 KiB/tool page. HTTP 403 stops the
review; no second submission, since some rejections may incur fees. No redirects.
These are request ceilings, not a guaranteed monetary ceiling.
Other paid providers may override the request: DeepSeek uses
`KANAREK_REVIEW_DEEPSEEK_MAX_TOKENS` (currently `131072`).

The independent Grok Actions reviewer was retired. The existing
`KANAREK_XAI_MAX_OUTPUT_TOKENS` on the companion config is for **quip**
generation, not review. The API key stays bound to the automation Worker;
the router invokes its private `XAI_REVIEW_RPC` service binding.
The model is selected by the private router. The automation RPC is not
an HTTP endpoint; it accepts the validated Grok model name from that trusted
binding, without mirroring another provider-model allowlist.

### Grok recovery gates (disabled in production)

Run from `gh-apps/kanarek-companion` on Node 26. One stage per invocation;
dry-run unless `--live` is explicit. Key via existing environment only.
No CI inference, retries, production PR data, web search, or publication.

| Stage | Command (append `--live` only for an authorized probe) | Pass |
| --- | --- | --- |
| 0 | `node scripts/xai-probe.ts models` | Model visible; no inference |
| 1 | `node scripts/xai-probe.ts text` | Plain Responses API returns OK |
| 2 | `node scripts/xai-probe.ts json` | Small strict schema |
| 3 | `node scripts/xai-probe.ts review` | Review schema; synthetic defect |

Each generation uses low reasoning and at most 1024 output tokens
(2048 for review). Usage retained in sanitized stdout even on incomplete
output. Rejection metadata only; no raw provider body. At current Grok
4.7 output rates, token caps correspond to about $0.006/$0.012 output
before input and any provider fees. Not a guaranteed monetary ceiling.
See [pricing](https://docs.x.ai/developers/models/grok-4.7) and
[Responses API](https://docs.x.ai/developers/rest-api-reference/inference/responses).

Manual validation (2026-12-06): stages 0–3 passed. Synthetic custom-tool
round and stateless continuation also passed after omitting both `tools`
and `tool_choice` on the terminal request; empty tools plus choice
`none` returned HTTP 400. Production remains disabled.

Do not advance on failure. Remaining gates:

- Tiny known PR via existing private RPC; verify findings and billing.
- Validate bounded agent session on a tiny controlled fixture; measure actual cost.
- Durable per-head paid receipt; no replay after ambiguous submission.
- Keep quip xAI disabled; restore review queue only after successful gates.

## How it is called

The public GitHub webhook lands in `kanarek-companion`. Review-eligible PRs are
debounced and contextualized by `../kanarek-companion/src/companion/webhook-review.ts`,
then sent to this Worker through the same-account `KANAREK_REVIEW_SERVICE`
Service Binding.

The shared runtime can also use this router for quip generation through its
`free-router` slot. Its place in `KANAREK_PROVIDER_ORDER` and whether it runs
(`KANAREK_FREE_ROUTER_ENABLED`) are companion settings; the deployed config
sends all quips through it. Review and quips share only provider
routing/cooldowns. Their prompts, validation, persistence, and retry semantics
remain separate.

The internal OpenAI-compatible surface is:

- `POST /review-router/v1/chat/completions`
- `POST /review-router/v1/systemone` for the private rotating System One L2 pool
- `GET /review-router/v1/models`
- `GET` or `HEAD /health`

It exposes task contracts over one shared provider inventory. The legacy
`kanarek-review-free` stays as the backward-compatible general free lane for
Telegram, lightweight Pet Dispatcher work, and other existing callers.
`kanarek-quip-free`, `kanarek-code-review-free`, `kanarek-judge-free`, and
`kanarek-shitpost-free` reuse those same credentials and cooldowns but choose
different provider/model order and reasoning settings. `kanarek-review`
preserves the combined free-first review contract, `kanarek-review-paid` is the
paid-only review escalation path, and `kanarek-work-paid` is the paid
agent-work contract used by Pet Dispatcher for explicit multi-step work.

`x-kanarek-review-exclude-provider` takes one provider id or a comma-separated
list. The companion uses it to sweep the free pool one provider at a time when a
provider answers with unusable review output, and escalates to
`kanarek-review-paid` only after that sweep is exhausted.

Non-streaming free, combined, paid-review and paid-work calls reject HTTP 200 responses
that contain no assistant text, refusal, or tool call. This prevents a paid
DeepSeek JSON-mode whitespace response from being treated as successful and
allows the next eligible provider to run. Valid tool calls with null content
remain accepted only with valid function-call shapes; streamed calls preserve their existing pass-through behavior.

Free PR reviews request up to 65,536 output tokens by default. This is an
upstream generation budget, not a post-generation length filter; known model
output/context ceilings still take precedence, and Groq's separate free TPM
allowance requires a smaller, sometimes partial review. Paid review headroom
stays independent. Invalid free completions log `finishReason` and token usage
metadata (never response text), making token exhaustion distinguishable from
wrong-language or malformed JSON. Clean reviews (`no_findings`) are recorded
without posting a GitHub comment; absence of a comment is not a provider failure.

`workers_dev` and preview URLs are disabled. The shared Worker adds an internal
trust header/bearer before invoking the service binding; callers do not receive
provider credentials.

## Provider chain

Production provider and model order is maintained **only** in
[`wrangler.jsonc`](wrangler.jsonc), under the `KANAREK_REVIEW_ROUTING`
JSON binding. The code defines supported provider IDs, API adapters, and
per-model safety limits, but no second queue or model catalog to append.

- `providerOrders.general` is the general free lane; `quip`, `review`,
  `judge` and `shitpost` override it for their respective tasks.
  Omitted task orders inherit `general`; `[]` disables that free lane. Omit
  unused provider/model pools. CI validates supplied entries, not a fixed roster.
- `taskModels.<provider>.<task>` lists preferred models first, then appends
  unique models from `taskModels.<provider>.general`. Missing task lists inherit
  `general`; an explicit empty task list disables that provider for the task.
- `decisionModels` is a separate, free decision-only System One pool.
- `KANAREK_REVIEW_PAID_PROVIDER_ORDER` controls the paid review queue,
  which runs only after the free review phase or when explicitly requested.
  An empty or omitted paid order disables the paid queue. Empty or omitted
  decision order/model lists instead use the decision adapter defaults.

Provider order stays exact. Model preferences use only the configured task and
general lists (deduplicated); no hidden catalogs or extra providers.
Multi-model free gateways get at most three outbound requests per router call.
Cooldown and context skips do not consume the request budget. Non-review
OpenRouter fallback chains can contain multiple models in one request.

Production deadlines per provider (wall time, not CPU): general 120s, quip 90s,
judge 180s, free review 360s (300s model slice when another attempt remains),
shitpost 25min (10min model slice when another attempt remains, except
OpenRouter's upstream fallback chain). Paid review
retains its existing deadline. Caller deadlines can end the request earlier:
companion review currently has a 810s sweep budget, Reactor 30min overall.
No timeout is evidence of exhausted account quota by itself.
Legacy model/order env variables are accepted only for callers without a
corresponding structured task/general list; production no longer sets
duplicated global model lists.

Provider and individual model cooldowns can skip unavailable entries without
reordering other entries. The API key for each provider is a Worker secret.
The optional `workers-ai` entry follows the same explicit ordering if enabled.
Production keeps Workers AI disabled to preserve the shared account's neuron
budget for Botek; no Workers AI route is present in production queues.

The private System One routeThe private System One route is intentionally separate from the OpenAI-compatible
chat router. It forwards at most 16 typed `choice` / `noul` / `score`
questions through a rotating decision-only pool:

1. AIHubMix `decision-model-preview`, then `mammoth-1-free` (27B),
   `elephant-1-free` (9B), both with 16K context, and `span-01-lite-free`
2. OpenRouter Decisions: `inception/mercury-decide:free`, then free fallbacks `baseten/mammoth-1:free` (27B, 16K context), `baseten/elephant-1:free` (9B), `respan/span-01-lite:free`
3. QwenCloud `decision-model-preview`
4. Vercel AI Gateway `convaiinnovations/laya-free` through its TypeSafe-compatible System One API

The primary provider is rotated deterministically from the review state so all
four access paths receive real traffic while they are free; the remaining
configured providers are fallbacks. AIHubMix uses `/v1/systemone`; its decision
models never enter the chat pool.
OpenRouter uses its native `/api/alpha/decisions` runtime and tries Mercury,
Mammoth, Elephant, then Span-01 Lite before abandoning OpenRouter.
Answers must match each requested question type and criteria, with finite
probabilities in `0..1`. Free model IDs may resolve to versioned response IDs.
Vercel uses the promotional `laya-free` model ID so the
route stops serving when the free promotion ends instead of silently becoming
billable. Each decision provider keeps an independent short-lived cooldown. The experimental decision pool has its own 25-second total budget so
it cannot consume the normal generative judge's time. If the entire decision
pool fails, Kanarek Companion still gives the existing generative L2 judge its
normal pass; if that judge also fails, verified L1 findings are published
unchanged. Paid review skips L2 because its larger context can exceed the
decision runtimes' input windows.

Review sends **one request per model**, never a hidden upstream `models` chain.
See the production deadlines above. Kanarek Companion bounds each sweep and L2
by its 15-minute alarm wall time.

Free first, then paid: Companion sweeps the free queue (each provider excluded
after an unusable answer; a clean verdict needs two free providers), and only
an exhausted free sweep or rejected findings escalate to `kanarek-review-paid`.
The paid pass makes one router call: the paid review queue fails over on
rejections before generation, but stops at the first submitted provider that
likely billed (unusable answer or timeout; `kanarek-work-paid` still fails
over). Anything billed is final and never retried — an unusable answer
(`invalid_output`/`invalid_findings`, also when the router discarded it, Grok
returned truncated/empty output, or a provider timed out mid-generation; the
router names it in `x-kanarek-review-billed-provider`), a paid call cut off by
the alarm budget (`paid_timeout`), or a failed GitHub publication
(`publish_failed`). These outcomes also settle the head, so a redelivered
webhook does not pay again. Only a paid pass where no provider answered
retries with backoff.

The router moves to the next listed model/provider on unusable responses,
request rejections, quota exhaustion, authentication failures, or upstream
unavailability. It never tries an omitted provider. The live `/health`
payload lists the effective general and task queues in
`providerPool.freeOrder` and `providerPool.taskOrders`, but its readiness
signal reflects configuration/cooldowns rather than a guaranteed successful
inference. Paid providers follow their own explicitly configured order.

Vercel AI Gateway is intentionally classified as `monthly-free-credit`. The
account-level $5/month spend cap is the guardrail, so both zero-price models and
models consuming that included monthly allowance are part of the free budget.
The cap stays enforced at Vercel instead of being duplicated here.
A Gateway HTTP 402 stops the gateway sweep and activates provider cooldown;
other models cannot restore the exhausted scope. Context/output limits are
checked before dispatch, and a model-specific context rejection can fall
through without cooling that model for smaller requests.

Hugging Face PublicAI is omitted from production queues: the Hub provider
catalog returned no PublicAI models and the former Bielik model has no
inference-provider mapping (2026-12-03). Keep the adapter for a verified
future route; do not silently select a different, potentially billed provider.

Reasoning is capability-aware rather than provider-wide. Review, judge, and
shitpost lanes give known reasoning-capable Vercel and OpenRouter models high
reasoning with at least 16K completion-token headroom. Heterogeneous OpenRouter
fallback chains do not inherit that optional field.
Groq task lanes keep their task-specific effort and receive the same floor
whenever reasoning is enabled; large Groq requests are conservatively fitted to
the model context window before dispatch and skipped if the 16K reasoning floor
cannot fit.
AIHubMix and OrcaRouter pinned models carry per-model profiles
(`*_MODEL_PROFILES` in `src/review-router.ts`, from the providers' model
catalogs): context window (oversized payloads skip to the next model), output
ceiling, the 16K floor for models that think by default, and `reasoning_effort`
snapped to the model's accepted levels (low for quips, configured effort for
reasoning lanes). Models without an effort list never get the field; unknown
models pass through unchanged.
Gemini Flex uses `KANAREK_REVIEW_GEMINI_THINKING_LEVEL` with the same floor and strips deprecated
sampling, thinking-budget, and candidate-count fields inherited from shared
OpenAI-compatible callers. DeepSeek keeps its separate high-effort 128K contract. The dormant Workers AI fallback is configured for 16K output
headroom, but production keeps it disabled while the account neuron budget belongs to Botek.

Vercel AI Gateway uses a model chain rather than one fixed model. HY4 Flash,
Ultramarine 1 Flash and Inkling 2 Small join the credit-backed reasoning pool.
Prefer affordable task models and keep Laguna Free within the three-request
cap. General holds backups, not an unlimited sweep. Expired Ling Free replaced
by credit-backed Ling variants; the Vercel NVIDIA Lightning Free endpoint is
trial-only and omitted from Vercel routing. Muse Spark Open is omitted for cost.
Parallel Decisions Fast is web-grounded, not a code-only L2 judge; keep it out
of review prompts. Its free promotion ends 2026-11-23. Hy3
(`tencent/hy3`), Qwen 3.8 Omni, Ling 3.1 Flash, and Laguna S 2.1 receive the
shared reasoning policy when used by a reasoning-heavy task. Hy3 alone keeps
Tencent's recommended `temperature: 0.9` / `top_p: 1.0` sampling overrides.
Qwen 3 Coder does not receive synthetic reasoning fields and its requests are
clamped to its 8K output limit. Known lower per-model output ceilings are applied
before dispatch, while callers asking for a larger supported ceiling keep it.

OrcaRouter calls named free models only (`deepseek/deepseek-v4.1-flash-free`,
`z-ai/glm-5.3-flash-free`, `tencent/hy4-preview-free`, `tencent/hy3-free`); the
`orcarouter/auto` and `orcarouter/free` routes were unreliable and are not used. Per-model cooldowns skip a model that
rotates out until it recovers. Spend limits and routing policy
must remain enforced in OrcaRouter itself.

DeepSeek uses the official OpenAI-compatible endpoint with `deepseek-flash`.
Both paid contracts enable high-effort thinking with a 128K generation ceiling;
paid review allows 300 s per request.
The review contract additionally forces JSON output and uses the expanded
review context profile; the work contract deliberately does not force JSON so
native tool calls remain available and allows a longer model-turn timeout.
Both are kept out of `kanarek-review-free`, so lightweight callers cannot spend
the user's DeepSeek balance. HTTP 402 balance exhaustion enters the normal quota
cooldown/fallback path.

The deployed paid queue is DeepSeek alone. Mistral, Gemini and Grok stay
supported in code but are not configured.

Mistral is a paid reserve; the paid queue order comes only from
`KANAREK_REVIEW_PAID_PROVIDER_ORDER` in `wrangler.jsonc` (the work contract skips
Grok, and `gemini-flex` drops out on the Standard tier). It uses the official
OpenAI-compatible endpoint with `mistral-large-4`. The
`KANAREK_REVIEW_MISTRAL_MODEL` default is empty only when the variable is
missing: production pins the model in `wrangler.jsonc`. The paid review contract
forces JSON output, keeps `reasoning_effort` at `KANAREK_REVIEW_MISTRAL_REASONING_EFFORT`
(default `high`) and caps generation at `KANAREK_REVIEW_MISTRAL_MAX_TOKENS`
(currently `65536`); the work contract keeps native tool calls available without
JSON mode. Like DeepSeek, Mistral never serves `kanarek-review-free`, and without
`MISTRAL_API_KEY` the router skips it without failing the queue.

Gemini uses the native Interactions endpoint. When
`KANAREK_REVIEW_GEMINI_SERVICE_TIER=standard`, the request omits `service_tier`
(Standard is Google's default) and joins the free pool. The free tier limits
requests and tokens per minute, not output length, and thinking counts against
`max_output_tokens`, so non-quip tasks get the 16K reasoning floor up to the
model's 64K ceiling (quips: low thinking, 2K floor).
The `gemini-flex` paid fallback is omitted in this mode to avoid retrying the
same unbilled key after free attempts.
Reactor candidates use `thinking_level: medium`; judges and review tasks keep
their configured reasoning level. Provider keys stay in the shared private
router. Switching this setting back to `flex`
restores the old paid reserve instead; neither mode overrides the project's
actual Google billing status. Quota 429s continue through shared cooldowns.

Quota-limited providers use `KANAREK_REVIEW_COOLDOWNS`, a Durable Object hosted
by the shared `automation` Worker. A cooldown is intentionally not a
health verdict: free quota, capacity, authentication, and transient failures are
expected operational states and only suppress repeated calls for a bounded
period. Deterministic request-shape/context incompatibilities are handled by
admission/fallback policy instead of long-lived provider state.

Cooldowns escalate: a failure after the previous cooldown expired doubles the
base (quota 10 min, out-of-credit `http_402`/`http_403_billing_cap` 30 min,
transient 30 s) up to 6 h; failures during an active cooldown count once. A
success clears the strikes; they also age out after 12 h without failures.
Multi-model providers (OpenRouter, AIHubMix, Vercel) keep the same per-model
state (`<provider>#<model>`): a model that fails while its provider moves on is
skipped next time, so one dead or flaky model never cools down the provider.
Fallback-chain attempts blame no single model.

When enabled, the Workers AI fallback uses a guarded daily-neuron budget. It is currently
disabled in production so Botek has exclusive use of the account allocation. Provider
health is exposed in `/health` without leaking upstream response bodies or credentials.

## Review contract versus provider routing

This Worker does not decide whether a PR should be reviewed or whether a finding
is publishable.

`../kanarek-companion/src/companion/webhook-review.ts` owns:

- repository and PR eligibility;
- one-minute-by-default debounce and exact-head dedupe;
- bounded diff/repository/dependency context;
- stale head/base revalidation;
- the Simplified-Chinese JSON review contract;
- finding count, path, and RIGHT-side line-anchor validation;
- final PR revalidation and native GitHub review publication;
- bounded retry scheduling when providers fail or output cannot be normalized.

Provider routing here returns a completion plus provider metadata. The caller
remains responsible for deciding whether that completion can mutate GitHub.

## Configuration

`wrangler.jsonc` defines the Worker, version metadata, provider model defaults,
the dormant Workers AI settings, cooldown binding, and observability. The Worker has no
Workers AI binding while that allocation is reserved for Botek.

Important variables include:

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

The shared runtime independently controls whether webhook review is enabled,
which repositories are eligible, debounce/context/output limits, and whether its
calls may use Workers AI.

## Secrets

Provider credentials belong here. Deployed set: AIHubMix, OpenRouter,
OrcaRouter, Groq, Vercel AI Gateway and DeepSeek. The other names are supported
by the code but not configured. `automation-sync` does not upload
`AIHUBMIX_API_KEY`; set it on the Worker directly.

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
- `GEMINI_API_KEY` (free Standard if billing is disabled; paid Flex only when explicitly configured)

The shared runtime keeps only `KANAREK_REVIEW_ROUTER_TOKEN` for its private
proxy contract. Its direct quip slots are disabled, so it gets no provider
credentials from `automation-sync`.

Repository copies of provider secrets, when present, exist only for the manual
credential-sync workflow. Target repositories do not need provider credentials.

## Source map

- `src/index.ts`: health surface and trusted service-binding request adaptation.
- `src/review-router.ts`: provider definitions, model chains, error
  categorization, cooldown handling, health, and completion routing.
- `test/`: provider routing, fallback, cooldown, and protocol regression tests.
- `../kanarek-companion/src/companion/review-service.ts`: caller-side Service Binding
  adapter.
- `../core/review-service-protocol.ts`: internal paths, trust headers, and
  health types.
- `../core/review-cooldown-store.ts`: shared Durable Object implementation used
  by this Worker.
- `../core/auth.ts`: shared bearer check.

## Build

From this directory:

```sh
npm run check
npm run deploy
```

Workers Builds should use `gh-apps/kanarek-review` as the root directory and
watch `gh-apps/kanarek-review/**` plus `gh-apps/core/**`.

## Operator routing settings

Edit [`wrangler.jsonc`](wrangler.jsonc). The single
`KANAREK_REVIEW_ROUTING` binding holds all free queues:

- `providerOrders`: `general`, `quip`, `review`, `judge`, `shitpost`.
  Each list is exact and ordered. Missing task lists inherit `general`.
- `taskModels`: per-provider `general` pool and task preferences. Nonempty
  task lists prepend preferences to the deduplicated general pool; `[]` disables
  that pool for the task.
- `decisionModels`: independent decision model queue per provider.

Cloudflare caps each var at 5 KiB (CI checks it). The routing binding is close:
in a task list name only what must run before the `general` order.

Provider lists never append omitted providers. Model lists append only explicit
`general` entries, with at most three outbound requests per free multi-model
provider per router call. Keep Workers AI absent unless deliberately
enabled with its binding, model and neuron budget. Provider API credentials
are secrets, never routing variables.

`KANAREK_REVIEW_PAID_PROVIDER_ORDER` stays a separate top-level setting
for the paid escalation queue. Other top-level variables configure timeouts,
cooldowns, reasoning and provider-specific API behavior, **not duplicate
model-order lists**. For legacy callers with no structured route, the router
accepts the old env settings without modifying the production configuration.

The grouped JSON object counts as one Worker binding and leaves room for
provider secrets under Workers Free plan limits. Tests validate the actual
Wrangler values rather than duplicating their inventories in TypeScript.
