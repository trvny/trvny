# Anchor

Shared MCP transport: [gh-apps/core/anchor-transport.ts](../../gh-apps/core/anchor-transport.ts). Kept on existing Worker build watch paths. Gremlin retains user OAuth, folder containment and mutation replay guards.

Bot client: `client.ts`. Server/CI only. `ANCHOR_BOT_KEY` from secret manager; 15-minute token, in-memory refresh before calls. Direct bot tools/call per Anchor bot docs. OAuth session setup remains in Gremlin. HTTP 401 invalidates the cached token; no mutation retries. Share only required files/folders with bot.

Read-only smoke: `node mcp/anchor/smoke.ts`. Verifies access to existing CodeRabbit anthology. [CI](../../.github/workflows/anchor-ci.yml) runs mocked tests on PRs; bot smoke on the collector schedule, matching default-branch pushes, or manual CI dispatch. No secrets in PR jobs. Smoke runs only in trvny/trvny; missing key is a configuration failure.

[Anchor bot docs](https://anchor.cc/bot-users).

## Rabbit Collector

`collect-rabbit.ts`: Tue/Fri at 04:17 UTC via the existing Automation Worker
(GPTomek `repository_dispatch`); 08:17 UTC checks for a missing dispatch and
retries only if no run exists for that slot. No GitHub-native cron. Main pushes
affecting Anchor and manual CI dispatch also run the collector. Scans paginated public PR comments in `trvny/*` and `travnie/*`;
GitHub Actions token, no PAT. Two-day overlap from archive update; original
footer text, URL and normalized-text dedupe. Existing anthology only. Bot needs
Editor access. Exact old-content replacement; fail closed on malformed archive,
scan failure or concurrent edit. Verify stored bytes; no mutation on zero
additions. No LLM. Archive cap: 2 MB; split/migrate deliberately before limit.

## CoCzyDziennik publisher

`publish-digest.ts`: [Anchor CI workflow](../../.github/workflows/anchor-ci.yml),
manual only. Select `operation: publish` (also implied by `issue_date` or
`verify_only`), optional issue date;
default previous Warsaw day relative to original run creation, including reruns.
`verify_only`: read access + envelope checks, not full magazine schema or API validation.
Checks an explicit issue date if supplied; otherwise checks the current handoff.

Read existing `CoCzyDziennik/handoff.json` (bot Viewer access).
Contract: version 1, status ready, issue_date, completed_at (ISO timestamp),
edition_markdown. Expected date must match handoff and edition. Prefer
[coczydziennik-v2](https://bartek.lol/przeglad/llms.txt) envelope with rich media.
Legacy v1 or scalar front matter converted to API JSON (compact Markdown
envelope if needed); warning for non-v2. Inline JSON magazine accepted as v2.
Known Mistral car tuple (year, km, power, automatic gearbox) mapped to labeled
facts; values preserved, other lists left for API validation. No invented media.
Stale/draft/malformed content rejected. No LLM.

Existing `ANCHOR_BOT_KEY` and `DIGEST_PUBLISH_TOKEN` Actions secrets.
Direct owner publish; verify receipt and public permalink. API deduplicates
identical content; date conflicts fail without overwrite. No Anchor writes,
no credential or content logs. Retry failed run manually once handoff ready.
