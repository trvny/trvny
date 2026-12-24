# Review Workflow prototype

Draft. No webhook activation, paid inference, status mutation or review publication.

## Flow

```mermaid
flowchart TD
  A[Manual workflow instance] --> B[Prepare immutable head and base snapshot]
  B --> C[Persist free provider order and 45 min deadline]
  C --> D[Check target still current]
  D --> E[One selected free gateway]
  E --> F[Persist outcome]
  F --> G{Shared verdict reducer}
  G -->|More evidence needed| D
  G -->|Publishable findings| L[Checkpoint decision judge]
  G -->|Invalid findings: escalate| H
  L -->|Unavailable| J[Checkpoint generative judge]
  L -->|Validated| H[Recheck target]
  J --> H
  G -->|Clean or budget exhausted| H
  H --> P[Checkpoint publication preview]
```

- Existing context collection, review prompt, verifier, cooldown store, provider order.
- Shared sweep verdict reducer; legacy DO scheduling unchanged.
- One provider per durable step; 7 min request ceiling, 8 min step timeout.
- No automatic Workflow step retry; router model fallback remains enabled. Completed checkpoints replay without new API calls.
- Persisted snapshot/outcome: outer JSON under 900 KB, line sets explicitly serialized.
- Empty or malformed free order fails closed; unavailable gateways advance to next step.
- Freshness checks: at most 30 seconds, bounded by remaining sweep budget.
- Deadline expiry during freshness or last request persists budget stop.
- Free-only alias + strict provider selection. Workers AI disabled for L1/L2.
- Route checkpoint requires router capability flag; old deployments fail closed.
- L2 decision: 40s; generative fallback: 5 min, separate from free budget.
- Head freshness before each judge; fail open on inference errors only.
- Shared publication planner, legacy GitHub submission unchanged.
- Preview checkpoints metadata only: comment, silent, escalate or skip.
- Manual instances enforce both repository allowlists.
- GitHub fetches read-only except installation-token minting.
- Integration test: real preparation, strict binding calls, checkpoint replay.
- Diagnostic result not a published or certified review.

## Manual binding smoke

Start instance with params `{"mode":"binding-smoke"}` once both Workers deployed and router health reports at least one configured non-Workers-AI free review provider. Expect mode `binding-smoke`, status `completed`, positive provider count. Only router health and synthetic checkpoint serialization; no GitHub access or inference. Legacy alarms remain active.

## Managed lifecycle (inactive)

- Private `KanarekReviewWorkflowControl.manage(start|status|cancel|resume, job)`.
- `KANAREK_REVIEW_WORKFLOW_MANAGED_ENABLED=false` by default; no public route.
- Bind trusted operator Worker to service `automation`, entrypoint `KanarekReviewWorkflowControl` before using control; no caller binding or public route in this rollout.
- Per-PR review DO persists reservation and observed terminal receipt; stable SHA-256 instance ID (repo, PR, head, base). Unknown create reconciles by ID, never recreates. Concurrent missing status does not revoke in-flight create. Poll status before instance retention expires.
- One active instance; new target rejected until previous termination. Freshness check before start/resume. Accepted legacy enqueue invalidates overlapping reservations and cancels stale managed work only when control enabled. No Workflow restart of completed/errored instances.
- Managed payload binds to actual Workflow instance ID; DO permission required before preparation and each new inference stage. Revocation survives restart. In-flight requests may finish; cancellation cannot undo sent provider I/O.
- Final managed Workflow step persists bounded completion metadata in its PR DO without operator polling. Exact replay idempotent; conflicting replay fails. Recheck GitHub freshness and enqueue generation before write; cancellation or supersession rejects it. Missing persistence retries and fails closed. Not engine completion, paid authorization or publication; reconcile engine status separately with same guarded backfill.
- Terminal receipts retain metadata only. Unknown create with no retrievable instance needs explicit operator reconciliation; no automatic reset.
- No automatic starts, paid calls, status gating or publication.

## Paid-stage receipt (not activated)

- Reserve in PR DO before paid submission. Existing reserved, settled or uncertain record blocks every replay, even after crash.
- Private versioned paid-once router path; skip unavailable candidates before I/O, no fallback after first submission. Legacy routes unchanged.
- Store bounded verified publication plan or stop receipt; no GitHub writes.
- Activation requires exclusive DO ownership and verified free escalation in reservation transaction. Paid stage refuses active/unset legacy flag. No callable paid entrypoint in this rollout.
- Failed paid-once router responses conservatively uncertain, even if billed provider identified. Successful, parsed but invalid review can settle.
- xAI uses separate non-agentic single-submission RPC; older bindings fail closed.
- Reserved/uncertain receipt requires manual reconciliation, never retry.

## Rollback

- Keep existing `WebhookReviewJob` alarm and `runWebhookReview` live.
- No production scheduler switch in this prototype. Manual Workflow only.
- Future opt-in must default to alarm path; drain or cancel Workflow instances before switching back. Never publish from both runners.

## Before activation

- Deploy router with strict selector before manual smoke. Keep deployed while prototype instances run. Cancel or drain instances before rollback.
- Validate Workflow CPU and state size on Free tier with real review. If context collection exceeds CPU budget: move expensive work behind existing service/DO; consider R2 for larger snapshots.
- Measure real free provider latency, context size, step consumption.
- Validate managed lifecycle against live binding before enabling control.
- Reconcile engine-terminal failures and cancellation without operator polling; bridge settled results to DO-owned status and publication. Managed final step already persists logical completion metadata.
- Connect shared publication plan to DO-owned submission gate.
- Paid inference: no automatic retry; durable receipt before live activation.
- Keep stored source/evidence private; define retention and deletion before production use.
- No second routing config. Wrangler review order remains canonical.

References:

- [API](https://developers.cloudflare.com/workflows/build/workers-api/)
- [Rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- [Limits](https://developers.cloudflare.com/workflows/reference/limits/)
