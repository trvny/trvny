# Anchor

Shared MCP transport: [gh-apps/core/anchor-transport.ts](../../gh-apps/core/anchor-transport.ts). Kept on existing Worker build watch paths. Gremlin retains user OAuth, folder containment and mutation replay guards.

Bot client: `client.ts`. Server/CI only. `ANCHOR_BOT_KEY` from secret manager; 15-minute token, in-memory refresh before calls. Direct bot tools/call per Anchor bot docs. OAuth session setup remains in Gremlin. HTTP 401 invalidates the cached token; no mutation retries. Share only required files/folders with bot.

Read-only smoke: `node mcp/anchor/smoke.ts`. Verifies access to existing CodeRabbit anthology. [CI](../../.github/workflows/anchor-ci.yml) runs mocked tests on PRs; bot smoke on default-branch push or manual dispatch. No secrets in PR jobs. Smoke runs only in trvny/trvny; missing key is a configuration failure.

[Anchor bot docs](https://anchor.cc/bot-users).
