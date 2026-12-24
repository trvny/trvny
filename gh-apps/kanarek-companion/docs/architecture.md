# Shared automation runtime architecture

Map for the large `src/` tree. Physical co-location does not erase subsystem boundaries.

## Worker identity and state preservation

Production Cloudflare Worker: **`automation`** (`https://automation.travny.workers.dev`). It is the Worker built from `kanarek-companion`: one immutable Worker ID and deployment lineage, five SQLite Durable Object namespace IDs, `KANAREK_QUIP_KV` namespace, 14 secret bindings. Never add a second Worker or KV bank, reset state, or duplicate DO class migrations.

Maintained source directory and npm package: `gh-apps/kanarek-companion/` and `kanarek-companion`. Source/package paths, **not** deployed Worker name. GitHub App slug `kanarek-companion`, both App IDs and GitHub App identities unchanged. GPTomek has no separate webhook; Kanarek's GitHub App webhook uses `https://automation.travny.workers.dev/webhooks/github`.

Keep boundaries and references aligned:

- `gh-apps/kanarek-companion/wrangler.jsonc`: sole declaration of Worker name, DO classes, service binding, shared KV namespace.
- `gh-apps/gremlin/wrangler.jsonc`: `GPTOMEK_SIGNER` service binding, `OPERATOR_CHECKPOINTS` and `ANCHOR_MUTATION_REPLAYS` external DOs.
- `gh-apps/kanarek-review/wrangler.jsonc`: binds review cooldown DO.
- `tg-bots/cloudflare-assistant/wrangler.jsonc`, `mcp/pet-dispatcher/control-plane/wrangler.jsonc`: shared `automation` service through existing binding names.
- HTTP consumers and CI invoke `automation.travny.workers.dev`. Cloudflare Workers Builds watches `main`, root `gh-apps/kanarek-companion`, `npm run check`, `npm run deploy`. Non-Markdown changes in watched runtime/core paths may deploy directly.
- Preserve existing quip-bank key and archive/retry receipts. Bank growth reduces paid generation toward zero at capacity; never reset.

Class storage owned by `automation`; **no transfer tombstones** or duplicate class migrations. Namespace-list response proves namespace ownership, not every scheduled alarm's timestamp. Verify live webhook delivery, review job/alarm execution, dependent service calls when changing runtime behavior.

References: [Worker API and stable UUIDs](https://developers.cloudflare.com/changelog/post/2025-09-03-new-workers-api/), [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [GPTomek control transport](../../gptomek/docs/REFERENCE.md).

## Composition layers

`runtime.ts` = single composition root. Requests pass ordered route segments, outermost first; each returns `Response` or `null` (`route.ts` `firstMatch`); segment's `below` reaches only later segments:

1. `runtimeRoutes` (`runtime.ts`): coding/release/investigation operations; unmatched requests get health/capability/smoke decoration, webhook review scheduling, conflict enrichment on the way out.
2. `gatewayRoutes` (`entry.ts`): specialists, capability metadata, smoke, MCP adaptation, private Kanarek Review proxy.
3. `operatorRoutes` (`gremlin-router.ts`): guarded operator actions, `/gpt-actions/**` catch-all.
4. `index.ts`: Kanarek/GitHub webhook base worker, GPTomek wake, terminal 404.

`runtime-openapi.ts` curates final action surface. `runtime-entry.ts` = deployed entrypoint: exports Durable Object classes, narrow `BotekSpecialistEntrypoint` and `GptomekSignerEntrypoint` RPC classes. Signer mints GPTomek App JWTs for `gremlin`; GPTomek PEM stays in this Worker; any Worker bound to it holds full GPTomek App authority.

New domain behavior lives in owning module, wired into route table; shared ingress paths in `paths.ts`.

## Source layout

`src/` root: composition (`runtime*.ts`, `entry.ts`, `index.ts`, `route.ts`, `paths.ts`, `custom-gpt-surface.ts`) and shared core. Domain code in one folder per owner:

- `companion/`: Kanarek Companion, quips, webhook review.
- `gptomek/`: GPTomek Bridge, GitHub gateway, GPT Actions routes.
- `operator/`: Gremlin operator, policy, change, maintenance, release, Cloudflare.
- `investigation/`: read-only code investigation and review lenses.
- `specialists/`: Specialist Intelligence adapters, MCP, Anchor; `tools/` holds specialist registry plus shared `tools/common.ts`.

`test/import-cycles.test.ts` fails on any runtime import cycle in `src/`.

## Runtime topology

```text
GitHub webhook
    |
    v
runtime-entry.ts
    |
    +--> index.ts --> CommentProbeLock --> companion.ts --> one status comment
    |
    +--> WebhookReviewJob --> bounded PR context
    |                         |
    |                         v
    |                   review-service.ts
    |                         |
    |                    Service Binding
    |                         |
    |                         v
    |                   kanarek-review
    |
    +--> gremlin-router.ts --> guarded GitHub/Cloudflare/operator actions
    |
    +--> specialist adapters --> docs / Context7 / Engram / packages / Feedseek

Botek (same account)
    |
    v
BotekSpecialistEntrypoint RPC

Gremlin (same account)
    |
    v
GptomekSignerEntrypoint RPC (GPTomek App JWT)
```

Cloudflare Service Bindings: Worker-to-Worker private calls. `WorkerEntrypoint`: small Botek RPC surface. Durable Objects: per-logical-unit coordination for PR refresh/review jobs, provider cooldowns, operator checkpoints.

## Kanarek Companion

Primary files (`src/companion/`, except root `index.ts`):

- `index.ts`: verifies `X-Hub-Signature-256`, limits webhook body size, parses metadata, applies repository allowlists, deduplicates deliveries, routes supported events.
- `companion.ts`: orchestration for PR evidence, semantic state, comments, reactions, quips, branch updates, GPTomek control.
- `companion-github.ts`: bounded GitHub reads/writes used by companion.
- `companion-view.ts`: derives status/blockers/areas/size, renders single comment.
- `companion-bank.ts`: active KV bank, archive, recovery migration, retention, pool rotation, AI-fill capacity.
- `companion-language.ts`: language selection/classification, reusable quip rules.
- `companion-paid.ts`: retry receipts for generated quips.
- `companion-reactions.ts`: state-driven reaction synchronization.
- `companion-update.ts`: guarded branch-update eligibility.
- `quip.ts`: presets, prompt building, direct quip providers, sanitization, length/language checks, base AI rollout.

Companion's reusable semantic key (`quipKey`) and exact rendered-state hash (`stateHash`) intentionally different. Do not merge: first controls reusable bank context; second prevents stale comment or receipt reuse.

## Webhook review

Files in `src/companion/`.

`webhook-review.ts` deliberately caller-side rather than part of `kanarek-review`: owns GitHub state, not provider routing. Context gathering in `webhook-review-context.ts`; finding verification/judges in `webhook-review-judge.ts`; neither imports back from `webhook-review.ts`.

Responsible for:

- review-eligible PR actions;
- exact-head debounce/dedupe with `WebhookReviewJob`;
- bounded diff, file, tree, nearby-code, caller, test, dependency context;
- compact free review and expanded paid escalation in separate Durable Object alarm invocations (heavier pass gets fresh Cloudflare subrequest budget);
- repository content as untrusted data except scoped `AGENTS.md` guidance;
- strict output contract, at most eight findings;
- deterministic claim policy (`webhook-review-policy.ts`): compile and import-breakage claims about compiled sources and script tests dropped before verification. Reply holding only those reads as clean, not unverifiable; partial scan follows partial-coverage rule;
- memory of pull request (`webhook-review-dedup.ts`): earlier Kanarek findings and replies go into prompt; finding on already-commented line withheld. Review holding only repeats settles as `duplicate_findings`; unreadable comment list fails open;
- Simplified-Chinese human-facing review text;
- RIGHT-side added-line anchors only;
- PR revalidation immediately before publication;
- L2 precision pass on free review only: rotating System One pool (AIHubMix Decision, OpenRouter Decisions with Mercury → Span-01 Lite, QwenCloud Decision, Vercel Laya Free) gets short experimental total budget for typed validity/duplicate decisions, then existing generative judge gets normal independent pass; both L2 layers fail: verified L1 findings publish unchanged; paid pass skips L2;
- bounded retry scheduling for provider/job failures; findings failing verification escalate to paid once, never retried.

`review-service.ts` translates internal router calls into private `KANAREK_REVIEW_SERVICE` binding. `../../core/review-service-protocol.ts` = small shared protocol. Provider credentials and model chains: `../../kanarek-review/`.

## GPTomek Bridge

Primary files (`src/gptomek/`; `github-app.ts` is `../../core/`):

- `github-app.ts`: App JWT signing, installation tokens, shared GitHub I/O.
- `gptomek.ts`: typed bot operations, checkpointed command execution, branch protection, result envelopes.
- `gptomek-issue.ts`: Issue #203 control-mailbox transport and wake handling.
- `github-gateway.ts`: scoped GitHub read/bot/GraphQL access; modules call `githubGateway`, `gpt-actions.ts` exposes same policy as HTTP routes. Every module needing GitHub (incl. operator auth in `action-auth.ts`, MCP, specialist actions, capability/smoke) takes `GithubGateway` built in `runtime.ts`/`entry.ts`; `below` only for composing other internal actions. Tests adapt route-shaped fixtures via `test/support/loopback-gateway.ts`.

Maintained transport documentation: `../../gptomek/docs/REFERENCE.md`.

## Gremlin

Deployable `../gremlin` package imports core from this tree. Operator modules in `src/operator/`, investigation helpers in `src/investigation/`. Canonical implementation:

- `gremlin-router.ts`: operator route composition, OAuth wiring, OpenAPI assembly, low-level route restrictions.
- `../../gremlin/src/operator-mcp-surface.ts`: Gremlin-owned OpenAPI-to-MCP descriptors, guarded Action dispatch.
- `operator-actions.ts`: composed PR inspection/finalization.
- `autopilot-actions.ts`, `autopilot-checkpoint.ts`: multi-step operator execution, resumability.
- `policy-actions.ts`, `policy-enforcement.ts`, `policy-merge-release.ts`: policy model and enforcement.
- `change-actions.ts`, `code-change-orchestration.ts`, `code-history.ts`, `focused-code-review.ts`, `bug-investigation.ts`, `symbol-investigation.ts`, `dependency-graph.ts`, `test-discovery.ts`: bounded coding/investigation support.
- `maintenance-actions.ts`, `maintenance-account.ts`, `maintenance-autofix.ts`, `workflow-actions.ts`, `workflow-diagnosis-enhanced.ts`, `issue-actions.ts`, `lifecycle-actions.ts`: repository/account operations.
- `release-actions.ts`, `release-orchestration.ts`, `release-entry-action.ts`, `release-replace-action.ts`, `zip-entry.ts`: guarded release pipeline.
- `cloudflare-actions.ts`: bounded Cloudflare inspection, narrow mutations.

Maintained operator overview: `../../gremlin/README.md`.

## Specialist Intelligence

Specialists (`src/specialists/`) = narrow adapters, not arbitrary network proxies:

- `package-intelligence.ts`, `package-registry.ts`: package metadata, advisories, release/upstream evidence, registry adapters.
- `docs-actions.ts`: bounded documentation lookup.
- `context7-actions.ts`: Context7 bridge.
- `engram-actions.ts`: Engram memory bridge.
- `feedseek-actions.ts`: bounded Feedseek access.
- `agents-guidance*.ts`: repository instruction/guidance lookup.
- `account-attention.ts`: bounded attention summaries.
- `mcp-adapter.ts`: specialist surface builder, scoped manifest metadata.
- `mcp-protocol.ts`: shared authenticated MCP/JSON-RPC handling, surface combination. Gremlin owns combined surface wiring in `../../gremlin/src/mcp-runtime.ts`.
- `botek-specialists.ts`: same-account RPC adapter exposing only intentionally shared Botek operations.

New artifact/feed/web inspection should start here if primarily bounded read/intelligence feature. Split into another Worker only when permissions, secrets, resource limits, deploy cadence, or independent consumers materially justify it.

## Shared core

Files with intentionally cross-subsystem responsibility (`src/` root):

- `action-context.ts`: request-local GitHub transport and caching.
- `conflict-response.ts`: normalized stale/conflict evidence.
- `git-tree.ts`: common tree helpers.
- `review-thread-pagination.ts`: shared review-thread traversal.
- `runtime-entry.ts`: deployed composition and exported runtime classes.
- `runtime-openapi.ts`: final action-surface assembly.
- `auth.ts`: small auth helpers.

Avoid adding product-specific behavior here merely because several subsystems need access.

## Adding a feature

Choose owner first:

- PR presentation, quips, webhook state: Companion.
- free model routing/cooldowns: Kanarek Review.
- bot identity/transport: GPTomek.
- repository/workflow/release/Cloudflare mutation: Gremlin.
- bounded package/docs/memory/feed lookup: Specialist Intelligence.

Then:

1. put domain logic in that boundary;
2. reuse shared transport/safety helpers instead of creating parallel client;
3. wire route/export in nearest composition root;
4. add regression tests near owning behavior;
5. keep secrets in narrowest Worker that actually needs them;
6. update owning README/doc, not every README mentioning the subsystem.
