# State, replay, and mutation invariants

Shared runtime performs remote side effects; complexity avoids duplicate work, stale-state writes, accidental spend, cross-subsystem privilege creep. These invariants matter more than any single route name.

## Webhooks and PR coordination

`index.ts` and its Durable Objects must preserve:

- HMAC verification before GitHub delivery accepted;
- bounded request bodies;
- repository allowlists;
- supported event/action filtering;
- delivery dedupe;
- per-PR companion coalescing for normal review/CI/status churn;
- immediate GPTomek control handling.

Companion coalescing and code-review scheduling are separate mechanisms.

`pull_request_review_thread` (`resolved`, `unresolved`) uses same per-PR queue with 15s non-sliding deadline; expedites existing later alarm. Normal activity retains 10min window. GPTomek control and review-job completion immediate. Refresh only; no new review job. Current-head findings or recovered posted outcome: read actual GitHub review threads (root review author, marker, commit). All matched findings resolved → `AI review ✅ resolved`; open finding restores `AI review 🐤 findings`. No match, stale head, incomplete pagination or API failure → keep historical badge. Clean/in-flight jobs need no extra thread query. Changing one must not silently change timing or dedupe behavior of the other.

## Companion request budget

Ordinary refresh: 30 wrapped external fetches for evidence, 44 wrapped fetches including GitHub writes and direct AI fallback. Shared counter across parallel lists; redirects fail rather than consume uncounted hops. Internal service bindings and KV calls not counted here; still consume platform subrequests under applicable internal limit. GPTomek control mailbox exempt.

Incomplete required pagination or changed-file count mismatch → keep existing comment; no branch update or paid quip. Live thread badge retains historical fallback on incomplete evidence. Budget stop logged, not alarm-retried indefinitely; subsequent events may retry. Mutation exhaustion may leave partial writes; paid receipts stay recoverable. Reconcile reactions on next refresh even if comment unchanged. >1,000 changed files: scan at most 8 pages per invocation, checkpoint in existing per-PR object, resume via alarm (5s; max 12 yields). Ordinary refresh failures: separate 6-attempt limit, 30s recovery wake, armed before evidence collection on alarm and immediate review-completion paths. After exhaustion, only unattempted delivery can renew budget. Retain up to 4,096 delivery fingerprints across queue eviction and renewal until terminal cleanup; saturation blocks renewal rather than forgetting history. Retry renewal and terminal delivery recording batch related DO writes atomically; restart cannot observe reset counters without matching IDs. Only file fingerprints and area labels persist (10min validity, head/base/count match); no raw patches or tokens. Bind checkpoints to PR update timestamp. Recheck head/base/count and timestamp before saving each batch. 15s timeout per scan request. Live GitHub files endpoint cannot guarantee SHA-pinned snapshot. Timestamp changes unrelated to diff may restart scan; prefer incomplete evidence over mixed revisions, with bounded retries. Fresh CI/reviews/comments and head/base recheck before mutation. Reject incomplete evidence and GitHub's >3,000-file limit. Oversized mutable lists remain fail-closed. Log `kanarek_companion_requests` with counts by request kind, never URLs, bodies or credentials.

## Review job invariants

`WebhookReviewJob` treats queued PR head/base as evidence, not promise.

Before provider work and again before publication: re-check PR still open, still refers to expected repository/head/base. New pushes replace stale queued work by resetting debounce alarm.

Context intentionally bounded. Missing caller, dependency, test, or file outside supplied context = unknown, not proof of absence.

Review text mutates GitHub only after:

- provider completion parseable;
- output matches expected JSON shape;
- finding count within hard limit;
- every finding references allowed changed path;
- every finding anchors to added RIGHT-side line;
- PR still matches expected target immediately before submit.

Provider routing lives separately from review publication for this reason.

## Quip bank invariants

Active learned bank: `kanarek:companion:quip-bank:v2`.

Separate concepts:

- `quipKey`: reusable semantic context, repository-scoped;
- `stateHash`: exact transient PR/comment state;
- archive: append-only recovery/audit copy;
- receipt: short-lived idempotency record for AI result;
- preset: built-in fallback, never stored.

AI quip prompt carries only `quipKey` facts (status, blockers, area, size, language) plus previous quip. No PR title/body: banked quip replayed on every PR with same `quipKey`, PR-specific wording leaks across PRs. `QUIP_PROMPT_SCOPE` only marks status comments made under state-only prompt (gates which previous quip feeds prompt); not part of `quipKey`.

`genericQuip` (quip.ts) gates every read and generation: quips naming versions, paths, packages, features or product names (mostly pre-scope-2 leftovers) skipped on read, never deleted. Change-specific AI answer not banked.

Generated quip archived before GitHub mutation. If receipt persistence fails: active-bank persistence attempted before GitHub work so paid result still has durable protection.

Never reset bank: no bumping/clearing namespace, no new fields in `scopedBankKey` (golden-tested). Each reset refills bank with paid AI calls. Schema changes must preserve or explicitly migrate learned data. Reads filter entries failing current validators (length, language, scope) and keep them; only values with no entry shape at all deleted, individually. Learned data never orphaned wholesale.

Selection order: bank, then AI, then preset; AI only when no stored quip fits. Borrowing from other PR sizes is read-only, never a key change or migration.

AI selection capped by `KANAREK_AI_PERCENT`, decays as retainable context fills. If bank occupancy is unmeasurable: generation fails closed, companion falls back to retained/preset text. Archive occupancy never changes AI percentage.

## Provider boundaries

Kanarek Review owns free-provider credentials and cooldowns. Shared Worker talks over `KANAREK_REVIEW_SERVICE`.

Review and quip requests may share provider pool, must not share:

- prompt contracts;
- output validators;
- quip bank/archive/receipts;
- review line-anchor validation;
- review publication state.

Direct Gemini/OpenAI/xAI/Anthropic credentials = quip-only fallbacks. Not hidden reserve for free PR review.

Provider error diagnostics bounded; must not log secret values or raw upstream bodies that may contain sensitive data.

## GPTomek command replay

GPTomek commands carry caller-supplied IDs. Command input hashed and checkpointed.

Required behavior:

- same ID + same input safely replayed;
- same ID + different input rejected;
- comments/review replies carry hidden command markers so replay checks verify bot-authored side effects;
- expected head SHA required where branch state can move;
- ambiguous remote outcomes fail closed as `command_outcome_uncertain` instead of blindly repeating mutation;
- Issue #203 = maintained primary mailbox;
- closed PR #176 and `gptomek/control` remain documented fallback until explicit retirement change removes them.

Do not bypass GPTomek typed command/checkpoint/result-envelope path with parallel bot-write mechanism.

## Operator checkpoints

`OperatorCheckpointStore` backs resumable Gremlin operations.

Checkpoint records:

- `operationId`;
- stable input hash;
- `running`, `paused`, `complete`, or `uncertain` state;
- lease expiry;
- bounded progress;
- bounded final result.

Live lease returns in-progress response rather than starting another copy. Completed operation returns stored result. Stale/incomplete lease can enter controlled recovery. Input-hash mismatch rejected.

Store has bounded result/progress sizes, seven-day retention. Keep operation IDs stable across retries/failover for same logical operation.

## Guarded GitHub mutations

Low-level GitHub access supports operator, not general admin tunnel.

`github-gateway.ts` (shared by `gpt-actions.ts` routes and in-process callers) and `gremlin-router.ts` enforce repository/path/method allowlists, route sensitive families toward guarded high-level operations.

Examples:

- file/ref writes should use commit/branch helpers rather than arbitrary raw REST requests;
- workflow control should use workflow operation;
- release writes should use release orchestration;
- protected/default branches and `gptomek/control` cannot be casually deleted;
- PR finalization re-inspects CI, review state, unresolved threads, expected head/base evidence.

Where GitHub lacks an atomic expected-SHA precondition, narrow races still exist. Code should reduce that window and fail closed when evidence moves rather than pretending mutation is transactional.

## Policy and maintenance budgets

Gremlin maintenance policy-driven and bounded.

Hard repository/action ceilings remain defense-in-depth even when repository policy asks for more. Autofix, workflow retries, cache cleanup, lifecycle actions should route through `policy-enforcement.ts` rather than duplicating policy logic in each caller.

Policy file can narrow behavior. Must not expand hard-coded security boundary beyond what runtime allows.

## Cloudflare mutations

`cloudflare-actions.ts` = operator adapter, not unrestricted Cloudflare API proxy.

Reads may cover inventory and observability needed for diagnosis. Mutations are narrow and should require fresh expected identifiers/state/snapshot hashes. Existing-version rollback, workers.dev state changes, route changes, DNS updates must fail closed on stale evidence.

Never return Worker secret values or Pages build variables.

## Composition and privilege

`runtime.ts` (composition root), route tables in `entry.ts` and `gremlin-router.ts`, `runtime-entry.ts` should remain mostly wiring. Domain mutation logic directly in composition root makes it too easy to bypass guard that owning subsystem maintains.

Two subsystems need same helper: extract transport/evidence code only. Do not merge policy or state machines just because they share a Worker.

A subsystem should become a separate Worker when it needs materially different secrets/permissions, exposure, resource limits, deploy cadence, or independent consumers. `kanarek-review` = current example: owns provider credentials while shared runtime keeps GitHub state and publication.
