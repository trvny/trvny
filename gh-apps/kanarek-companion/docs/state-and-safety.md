# State, replay, and mutation invariants

The shared runtime performs remote side effects, so most of its complexity is
there to avoid duplicate work, stale-state writes, accidental spend, and
cross-subsystem privilege creep. These invariants are more important than any
single route name.

## Webhooks and PR coordination

`index.ts` and its Durable Objects must preserve:

- HMAC verification before a GitHub delivery is accepted;
- bounded request bodies;
- repository allowlists;
- supported event/action filtering;
- delivery dedupe;
- per-PR companion coalescing for normal review/CI/status churn;
- immediate GPTomek control handling.

Companion coalescing and code-review scheduling are separate mechanisms.

`pull_request_review_thread` (`resolved`, `unresolved`) uses the same per-PR
queue with a 15s non-sliding deadline; expedites an existing later alarm.
Normal activity retains the 10min window. GPTomek control and review-job
completion remain immediate. Refresh only; no new review job. For a current-head findings or recovered
posted outcome, read actual GitHub review threads (root review author, marker,
commit). All matched findings resolved -> `AI review ✅ resolved`; an open
finding restores `AI review 🐤 findings`. No match, stale head, incomplete
pagination or API failure -> keep historical badge. Clean/in-flight jobs
need no extra thread query.
Changing one must not silently change the timing or dedupe behavior of the
other.

## Companion request budget

Ordinary refresh: 30 wrapped external fetches for evidence, 44 wrapped fetches
including GitHub writes and direct AI fallback. Shared counter across parallel
lists; redirects fail rather than consume uncounted hops. Internal service
bindings and KV calls are not counted here; they still consume platform
subrequests under the applicable internal limit. GPTomek control mailbox exempt.

Incomplete required pagination or changed-file count mismatch -> keep
existing comment; no branch update or paid quip. Live thread badge retains its
historical fallback on incomplete evidence. Budget stop is logged and not
alarm-retried indefinitely; subsequent events may retry. Mutation exhaustion
may leave partial writes; paid receipts stay recoverable. Reconcile reactions
on the next refresh even if the comment is unchanged. For >1,000 changed
files, scan at most 8 pages per invocation, checkpoint in the existing
per-PR object, resume via its alarm (5s; max 12 yields). Ordinary refresh
failures have a separate 6-attempt limit and a 30s recovery wake, armed
before evidence collection on alarm and immediate review-completion paths.
After exhaustion, only an unattempted delivery can renew the budget. Retain
up to 4,096 delivery fingerprints across queue eviction and renewal until
terminal cleanup; saturation blocks renewal rather than forgetting history.
Retry renewal and terminal delivery recording batch related DO writes
atomically; restart cannot observe reset counters without the matching IDs.
Only file fingerprints and area labels persist (10min validity, head/base/count
match); no raw patches or tokens.
Bind checkpoints to PR update timestamp. Recheck head/base/count and timestamp
before saving each batch. 15s timeout per scan request. The live
GitHub files endpoint cannot guarantee a SHA-pinned snapshot. Timestamp
changes unrelated to the diff may restart a scan; prefer incomplete evidence
over mixed revisions, with bounded retries. Fresh
CI/reviews/comments and head/base recheck before mutation. Reject
incomplete evidence and GitHub's >3,000-file limit. Oversized mutable lists
remain fail-closed. Log `kanarek_companion_requests` with counts by request
kind, never URLs, bodies or credentials.

## Review job invariants

`WebhookReviewJob` treats the queued PR head/base as evidence, not a promise.

Before provider work and again before publication, the job re-checks that the
PR is still open and still refers to the expected repository/head/base. New
pushes replace stale queued work by resetting the debounce alarm.

Context is intentionally bounded. A missing caller, dependency, test, or file
outside the supplied context is unknown, not proof of absence.

Review text can mutate GitHub only after:

- provider completion is parseable;
- output matches the expected JSON shape;
- finding count stays within the hard limit;
- every finding references an allowed changed path;
- every finding anchors to an added RIGHT-side line;
- the PR still matches the expected target immediately before submit.

This is why provider routing lives separately from review publication.

## Quip bank invariants

The active learned bank is
`kanarek:companion:quip-bank:v2`.

Keep these concepts separate:

- `quipKey`: reusable semantic context, repository-scoped;
- `stateHash`: exact transient PR/comment state;
- archive: append-only recovery/audit copy;
- receipt: short-lived idempotency record for an AI result;
- preset: built-in fallback that is never stored.

The AI quip prompt carries only `quipKey` facts (status, blockers, area, size,
language) plus the previous quip. No PR title/body: a banked quip is replayed on
every PR with the same `quipKey`, so PR-specific wording leaks across PRs.
`QUIP_PROMPT_SCOPE` only marks status comments made under the state-only prompt
(gates which previous quip feeds the prompt); it is not part of `quipKey`.

`genericQuip` (quip.ts) gates every read and generation: quips naming versions,
paths, packages, features or product names (mostly pre-scope-2 leftovers) are
skipped on read, never deleted. A change-specific AI answer is not banked.

A generated quip is archived before GitHub mutation. If receipt persistence
fails, active-bank persistence is attempted before GitHub work so a paid result
still has durable protection.

Never reset the bank: no bumping/clearing the namespace, no new fields in
`scopedBankKey` (golden-tested). Each reset refills the bank with paid AI calls.
Schema changes must preserve or explicitly migrate learned data. Reads filter
entries that fail the current validators (length, language, scope) and keep them;
only values with no entry shape at all are deleted, individually. Learned data is
never orphaned wholesale.

AI selection is capped by `KANAREK_AI_PERCENT` and decays as the retainable
context fills. If bank occupancy cannot be measured, generation fails closed and
the companion falls back to retained/preset text. Archive occupancy never
changes the AI percentage.

## Provider boundaries

Kanarek Review owns free-provider credentials and cooldowns. The shared Worker
talks to it over `KANAREK_REVIEW_SERVICE`.

Review and quip requests may share the provider pool, but they must not share:

- prompt contracts;
- output validators;
- quip bank/archive/receipts;
- review line-anchor validation;
- review publication state.

Direct Gemini/OpenAI/xAI/Anthropic credentials are quip-only fallbacks. They are
not a hidden reserve for free PR review.

Provider error diagnostics must remain bounded and must not log secret values or
raw upstream bodies that may contain sensitive data.

## GPTomek command replay

GPTomek commands carry caller-supplied IDs. The command input is hashed and
checkpointed.

Required behavior:

- same ID + same input can be safely replayed;
- same ID + different input is rejected;
- comments/review replies carry hidden command markers so replay checks can
  verify bot-authored side effects;
- expected head SHA is required where branch state can move;
- ambiguous remote outcomes fail closed as `command_outcome_uncertain` instead
  of blindly repeating a mutation;
- Issue #203 is the maintained primary mailbox;
- closed PR #176 and `gptomek/control` remain the documented fallback until an
  explicit retirement change removes them.

Do not bypass GPTomek's typed command/checkpoint/result-envelope path with a
parallel bot-write mechanism.

## Operator checkpoints

`OperatorCheckpointStore` backs resumable Gremlin operations.

A checkpoint records:

- `operationId`;
- stable input hash;
- `running`, `paused`, `complete`, or `uncertain` state;
- lease expiry;
- bounded progress;
- bounded final result.

A live lease returns an in-progress response rather than starting another copy.
A completed operation returns the stored result. A stale/incomplete lease can
enter controlled recovery. Input-hash mismatch is rejected.

The store has bounded result/progress sizes and seven-day retention. Keep
operation IDs stable across retries/failover for the same logical operation.

## Guarded GitHub mutations

Low-level GitHub access exists to support the operator, not to provide a general
admin tunnel.

`github-gateway.ts` (shared by `gpt-actions.ts` routes and in-process callers)
and `gremlin-router.ts` enforce repository/path/method
allowlists and route sensitive families toward guarded high-level operations.

Examples:

- file/ref writes should use commit/branch helpers rather than arbitrary raw
  REST requests;
- workflow control should use the workflow operation;
- release writes should use release orchestration;
- protected/default branches and `gptomek/control` cannot be casually deleted;
- PR finalization re-inspects CI, review state, unresolved threads, and expected
  head/base evidence.

Where GitHub lacks an atomic expected-SHA precondition, narrow races still exist.
The code should reduce that window and fail closed when evidence moves rather
than pretend the mutation is transactional.

## Policy and maintenance budgets

Gremlin maintenance is policy-driven and bounded.

Hard repository/action ceilings remain defense-in-depth even when a repository
policy asks for more. Autofix, workflow retries, cache cleanup, and lifecycle
actions should route through `policy-enforcement.ts` rather than duplicating
policy logic in each caller.

A policy file can narrow behavior. It must not expand a hard-coded security
boundary beyond what the runtime allows.

## Cloudflare mutations

`cloudflare-actions.ts` is an operator adapter, not an unrestricted Cloudflare
API proxy.

Reads may cover inventory and observability needed for diagnosis. Mutations are
narrow and should require fresh expected identifiers/state/snapshot hashes.
Existing-version rollback, workers.dev state changes, route changes, and DNS
updates must fail closed on stale evidence.

Never return Worker secret values or Pages build variables.

## Composition and privilege

`runtime.ts` (composition root), the route tables in `entry.ts` and
`gremlin-router.ts`, and `runtime-entry.ts` should remain mostly wiring.
Putting domain mutation logic directly into a composition root makes it too easy
to bypass the guard that the owning subsystem already maintains.

When two subsystems need the same helper, extract transport/evidence code only.
Do not merge their policy or state machines just because they share a Worker.

A subsystem should become a separate Worker when it needs materially different
secrets/permissions, exposure, resource limits, deploy cadence, or independent
consumers. `kanarek-review` is the current example: it owns provider credentials
while the shared runtime keeps GitHub state and publication.
