# Shared automation Worker

[![gh apps ci CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/) [![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org/)

> **Agent entry:** `src/runtime.ts` composes route groups for Companion, GPTomek, Gremlin and specialists.
> **Validate:** `cd gh-apps/kanarek-companion && npm ci && npm run check`.
> **Boundary:** deployed Worker is **Automation**; `kanarek-companion` is source/package/App slug. [Architecture](docs/architecture.md) and [scoped agent rules](AGENTS.md) own state/transport invariants.

**Automation** = deployed Cloudflare Worker at `https://automation.travny.workers.dev`. `kanarek-companion` remains source directory/package and separate Kanarek GitHub App slug. Hosts related subsystems reusing GitHub auth, policy, Durable Objects, bounded network plumbing, one deployment.

## Runtime boundaries

Use these names in code, docs, PRs, logs:

| Subsystem | Owns | Details |
| --- | --- | --- |
| **Kanarek Companion** | GitHub webhook handling, PR status comment, quips/reactions, review queueing/context, review publication | This README |
| **Kanarek Review** | Private free-provider router behind `KANAREK_REVIEW_SERVICE` | [`../kanarek-review/README.md`](../kanarek-review/README.md) |
| **GPTomek Bridge** | `gptomek[bot]` identity, installation auth, control transport, bot-authored GitHub writes | [`../gptomek/README.md`](../gptomek/README.md) |
| **Gremlin** | Guarded GPT Actions, coding, maintenance, workflow, release, Cloudflare operations, policy | [`../gremlin/README.md`](../gremlin/README.md) |
| **Specialist Intelligence** | Bounded package, docs, Engram, Context7, Feedseek, similar domain lookups | [`docs/architecture.md`](docs/architecture.md) |
| **Shared runtime core** | Common auth, transport, OpenAPI, safety helpers, health/capability metadata, Durable Object plumbing | [`docs/architecture.md`](docs/architecture.md) |

Physical Worker named `automation`. Entire runtime = **Automation** or **shared automation Worker**. Reserve Kanarek for companion/review behavior, GPTomek for bot identity/transport, Gremlin for guarded operator behavior.

## PR flow

1. `src/index.ts` verifies GitHub webhook signature, bounds request body, applies repository scope, routes supported events.
2. Companion activity coalesced per PR by `CommentProbeLock`; bursts of review/CI/status events produce one refreshed status comment. GPTomek control traffic immediate.
3. `src/companion/companion.ts` reads PR, branch, checks, reviews, files, existing Kanarek comment. `src/companion/companion-view.ts` reduces evidence to rendered semantic state.
4. Review-eligible `pull_request` deliveries queued separately in `WebhookReviewJob`. Each new head resets short debounce window; stale queued work replaced, not reviewed in parallel.
5. Review job revalidates exact open PR head/base, assembles bounded diff and repository context, calls private Kanarek Review Worker through service binding.
6. Provider output accepted only after review contract and line anchors validate. Free pass: rotating System One provider pool gets short experimental L2 budget first, then existing generative judge gets normal independent pass. Both L2 layers unavailable: verified L1 findings publish unchanged. PR revalidated immediately before one native GitHub review published.
   - Free webhook reviews also recheck up to six older, open, own marked review threads. Explicit fixed verdict + unique new RIGHT-side code present at current head and absent at reviewed commit; conflicting verdict, same-file finding, partial scan, missing evidence, permissions or stale thread/head → no resolve. No extra inference call; paid escalation and read-only workflow prototype do not resolve threads.
7. Quip generation separate from code review. May reuse same private free-provider router; bank, receipts, validation, fallback policy independent.

`no-goblin` label silences Kanarek on a PR. Removing restores companion and makes later review-eligible activity eligible again.

Full routing/source map: [`docs/architecture.md`](docs/architecture.md). State, replay, mutation invariants: [`docs/state-and-safety.md`](docs/state-and-safety.md).

## Grok review bridge (disabled)

Actions bridge off: `GROK_REVIEW_DISPATCH_ENABLED` = `false` in `wrangler.jsonc`; there is no central `grok-review.yml` workflow in `travnie/.github`. Paid Grok review runs through router's private `XAI_REVIEW_RPC` service binding (see [`../kanarek-review/README.md`](../kanarek-review/README.md)).

Dispatch code and OIDC token route (`/grok-review/token`) still in tree. Re-enabling needs central workflow restored first; flag alone does nothing useful.

## Companion state and quips

Active phrase bank: Workers KV under `kanarek:companion:quip-bank:v2`.

- One active bank scoped by normalized repository + semantic `quipKey`. Complete transient PR state in `stateHash`; not a second bank namespace.
- Up to 256 learned quips per `quipKey`, 4096 total.
- Live selection reads at most 24 entries from current context. Fewer than 3 usable: also borrows from same repo, status, blockers, area and language at other PR sizes, skipping quips with size words. All candidates share one draw, so one or two own quips do not repeat on every PR. Borrowed quips (`kanarek-source:borrowed`) are not remembered in comments or copied into the current context.
- Learned entries must pass length (45-110 characters; text with at least 8 Han characters from 16) and language contract. Presets intentionally exempt, not persisted.
- Every valid AI-generated quip copied to append-only `kanarek:companion:quip-archive:v1:` namespace before GitHub mutation.
- Recovery/archive data = backup/audit only. Selectable only after safe migration into normal v2 bank entries.
- Retry receipts keyed by repository, PR, semantic state, exact head SHA; GitHub failure after generation reuses same result instead of paying for another generation.

Order: fitting bank quip, then AI, then preset. AI runs only when neither current nor borrowed context has a quip other than the one already shown.

`KANAREK_AI_PERCENT` = chance to generate on such a miss, a ceiling. Deployed at 100% because the only enabled slot is the free router; lower it before enabling a paid slot. Code default 25%. Effective percentage decreases as current context fills what it can retain (filtered entries count). New PR heads get independent rollout decisions, capped at one AI attempt per PR per hour. Persistent bank unmeasurable: AI generation skipped.

Anthropic direct quips: Claude Haiku 5.5, low effort, thinking explicitly disabled. Short output within existing token budget; model overrides keep own API parameter behavior. No sampling overrides.

Quip provider order in `wrangler.jsonc` (`KANAREK_PROVIDER_ORDER`). `free-router` slot delegates to private free router, runs only when `KANAREK_FREE_ROUTER_ENABLED` is not `false`. Deployed config uses that slot only: direct Gemini/OpenAI/xAI/Anthropic slots disabled, Worker needs no provider key for quips. Free-provider details and secrets: [`../kanarek-review/README.md`](../kanarek-review/README.md).

## HTTP and runtime surface

- `GET` or `HEAD /health` — deployment, companion, review, gateway health.
- `POST /webhooks/github` — verified GitHub App deliveries.
- `GET /gpt-actions/openapi.json` — curated operator/specialist action surface.
- `GET /gpt-actions/operator/capabilities` — exact live capability manifest and version metadata.
- `POST /gpt-actions/operator/smoke` — harmless authenticated end-to-end operator smoke test.

OpenAI-compatible review router belongs to [`kanarek-review`](../kanarek-review/README.md). Shared Worker only proxies through private `KANAREK_REVIEW_SERVICE` binding.

`KANAREK_REPOSITORIES` controls status-companion scope. `KANAREK_REVIEW_REPOSITORIES` controls review scope independently.

### Repository bootstrap

Repositories in configured owner scope: GitHub App `repository.created` delivery bridged to canonical settings workflow in `trvny/.github` via `repository_dispatch`. Worker carries only new `owner/repo` name; settings baseline owned by central workflow.

GitHub App registration must subscribe to **Repository** event. Metadata read access enough to receive event; dispatching to `trvny/.github` uses existing `Contents: write` permission.

Safe same-repository PRs may be updated to base branch when CI green, no review requests changes, no Kanarek review job in flight for current head. Bot-authored PRs (Dependabot and friends) never updated. Finished review job pokes companion so update does not wait for another GitHub event. GitHub App needs `Pull requests: write` and `Contents: write`. `KANAREK_UPDATE_BRANCH=false` disables.

## GPTomek

Shared Worker hosts separate [`gptomek`](../gptomek/) GitHub App bridge for bot-authored commits, comments, review replies, reactions. Maintained Issue `trvny/trvny#203` = normal control mailbox. Closed PR `#176` and `gptomek/control` = independent fallback transport (GPTomek README).

Normal pull requests opened as `trvny` so external automatic review triggers. Do not bypass GPTomek checkpoint/result-envelope contract or casually clean up fallback PR/ref.

## Where to look

### Kanarek Companion

- `src/index.ts`: webhook verification, event routing, delivery dedupe, companion coalescing.
- `src/companion/companion.ts`: companion orchestration, quip lifecycle.
- `src/companion/companion-bank.ts`: active bank, archive, migration, retention, AI fill calculations.
- `src/companion/companion-view.ts`: semantic PR state, single rendered status comment.
- `src/companion/webhook-review.ts`: review debounce/dedupe, stale-head validation, retry policy, provider sweep, native review publication.
- `src/companion/webhook-review-context.ts`: shared review types, bounded diff, file, tree, caller, dependency context.
- `src/companion/webhook-review-judge.ts`: finding verification, review judge, L2 decision judge.
- `src/companion/quip.ts`: presets, direct quip providers, prompt/validation contract, base AI rollout.

### GPTomek Bridge

- `../core/github-app.ts`: GitHub App signing, installation auth (shared).
- `src/gptomek/gptomek.ts`, `src/gptomek/gptomek-issue.ts`: control mailbox parsing, checkpoints, bot-authored operations.
- `src/gptomek/github-gateway.ts`: GitHub read/bot/GraphQL policy and transport; in-process `githubGateway` for guarded actions (no synthetic `/gpt-actions` requests).
- `src/gptomek/gpt-actions.ts`: GPT Actions HTTP routes over gateway, commit-files and pull-request helpers.

### Shared runtime and specialists

- `src/runtime.ts`: composition root (ordered route segments: runtime → `entry.ts` gateway → `gremlin-router.ts` operator → `index.ts`); `src/route.ts` first-match dispatch; `src/paths.ts` shared ingress paths; `src/runtime-entry.ts`: deployed entrypoint and RPC classes.
- `src/runtime-openapi.ts`: curated live OpenAPI assembly.
- `src/action-context.ts`: request-local GitHub transport/caching.
- `src/specialists/docs-actions.ts`, `src/specialists/context7-actions.ts`, `src/specialists/engram-actions.ts`, `src/specialists/feedseek-actions.ts`, `src/specialists/package-intelligence.ts`: bounded specialist adapters.
- `src/specialists/botek-specialists.ts`: narrow RPC surface for same-account Botek.
- `test/`: regression coverage across subsystem boundaries.

Gremlin source physically imported from this package; maintained operator documentation: [`../gremlin/README.md`](../gremlin/README.md). Kanarek Review provider implementation and configuration: [`../kanarek-review/README.md`](../kanarek-review/README.md).

## Cloudflare Workers Builds

Connect `trvny/trvny`:

- production branch: `main`
- root directory: `gh-apps/kanarek-companion`
- build command: `npm run check`
- deploy command: `npm run deploy`
- build watch paths: `gh-apps/kanarek-companion/**`, `gh-apps/core/**`

GitHub Actions validates, does not deploy. `npm run deploy` (`scripts/deploy.ts`) uses `../core/worker-deploy.mjs`: deploys only while commit is newest `main` commit for watch paths (keep `paths` in sync with trigger), verifies `/health` (`ok`, `reviewWebhook.ready`, version tag = commit), applies triggers, restores previous deployment on failure while own version still active. Durable Object lifecycle changes use plain `wrangler deploy`, cannot be rolled back. Deploys and credential sync (`automation-sync.yml`) serialize on D1 lease in `../core/deploy-lock.mjs`; both Cloudflare tokens need D1 Edit.

## Secrets and configuration

Required shared-Worker secrets:

- `GITHUB_WEBHOOK_SECRET`
- `GITHUB_PRIVATE_KEY`
- `GPTOMEK_PRIVATE_KEY` for GPTomek operations
- `KANAREK_REVIEW_ROUTER_TOKEN` for private review-service proxy

Optional direct quip secrets:

- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`
- `GEMINI_API_KEY`
- `XAI_API_KEY`

Free-review provider credentials belong to private `kanarek-review` Worker: [`../kanarek-review/README.md`](../kanarek-review/README.md). Gremlin-specific deployment and operator notes: [`../gremlin/README.md`](../gremlin/README.md).

GitHub App metadata, companion/review repository scopes, quip provider controls, AI percentage ceiling, review debounce/context limits, decision-L2 rollout switch, Durable Object bindings, service bindings, KV bindings defined in `wrangler.jsonc`.

## Operator controls

[`wrangler.jsonc`](wrangler.jsonc) = single operator entry point for production settings. TypeScript constants = fallback values for missing bindings and tests; changing production defaults requires no source edit.

- Quips: `KANAREK_AI_PERCENT`, `KANAREK_PROVIDER_ORDER`, `KANAREK_*_MODEL`, `KANAREK_*_ENABLED`, reasoning, output limits, `KANAREK_PROVIDER_TIMEOUT_MS`.
- PR reviews: `KANAREK_WEBHOOK_REVIEW_*` configures scheduling, context limits, output budgets, judge and decision flags.
- Retry timing: `KANAREK_WEBHOOK_REVIEW_RETRY_DELAYS_MS` sets three backoff waits in milliseconds. Default: `120000,600000,1800000`. Invalid values use defensive defaults. Three retries per phase (four attempts each). Paid escalation resets counter, allowing up to eight attempts across both phases. Do not change list length.
- Scope and CI: `KANAREK_REPOSITORIES`, `KANAREK_REVIEW_REPOSITORIES`, `KANAREK_REQUIRE_CI`.

Keep credentials in Worker secrets, never in `vars`. Review provider and model priorities: [private review Worker config](../kanarek-review/wrangler.jsonc). No Feedseek watchdog here; do not add a scheduled handler for one.
