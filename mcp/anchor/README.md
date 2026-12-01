# Anchor

Shared MCP transport: [gh-apps/core/anchor-transport.ts](../../gh-apps/core/anchor-transport.ts). Kept on existing Worker build watch paths. Gremlin retains user OAuth, folder containment and mutation replay guards.

Bot client: `client.ts`. Server/CI only. `ANCHOR_BOT_KEY` from secret manager; 15-minute token, in-memory refresh before calls. Direct bot tools/call per Anchor bot docs. OAuth session setup remains in Gremlin. HTTP 401 invalidates the cached token; no mutation retries. Share only required files/folders with bot.

Read-only smoke: `node mcp/anchor/smoke.ts`. Verifies access to existing CodeRabbit anthology. [CI](../../.github/workflows/anchor-ci.yml) runs mocked tests on PRs; bot smoke on default-branch push or manual dispatch. No secrets in PR jobs. Smoke runs only in trvny/trvny; missing key is a configuration failure.

[Anchor bot docs](https://anchor.cc/bot-users).

## Rabbit Collector

`collect-rabbit.ts`: daily 04:17 UTC, main pushes affecting Anchor, or manual dispatch. Scans paginated public PR comments in `trvny/*` and `travnie/*`; GitHub Actions token, no PAT. Two-day overlap from archive update; original footer text, URL and normalized-text dedupe. Existing anthology only. Bot needs Editor access. Exact old-content replacement; fail closed on malformed archive, scan failure or concurrent edit. Verify stored bytes; no mutation on zero additions. No LLM. Archive cap: 2 MB; split/migrate deliberately before limit.
