# Architecture

`trvny/trvny` is a mixed repository of small independent tools and services. There is no shared application runtime at the root.

For a cross-repository operational view, see the published interactive [TRVNY / TRAVNIE universe map](https://bartek.lol/teksty/githubowa-kraina/universe). It visualizes repository ownership, deployed Cloudflare runtimes, service bindings and state dependencies without becoming a second source of runtime configuration.

## Runtime components

```text
GitHub webhook / GPT action
  -> gh-apps/kanarek-companion
  -> guarded GitHub / Cloudflare / AI capabilities

MCP request
  -> mcp/status-mcp
  -> service bindings + public GitHub reads
  -> compact health roll-up

Remote task / direct tool call
  -> mcp/pet-dispatcher/control-plane
  -> Queue + Durable Object task state
  -> outbound-only Legion poller
  -> workspace-confined local session / MXC process sandbox

Page request
  -> pages/ (Worker `bartek`)
  -> shared router in functions/ + embedded reactor (pages/reactor/)
  -> bartek.lol hub pages and feeds

Telegram update
  -> tg-bots/cloudflare-assistant
  -> Queue + Durable Object delivery/chat state
  -> model reply: local Workers AI, Kanarek router binding as fallback
  -> heavy work: Pet Dispatcher task handoff

Review request (Companion service binding)
  -> gh-apps/kanarek-review
  -> provider routing, cooldowns, model fallback

GPT action / specialist MCP call
  -> gh-apps/gremlin
  -> guarded operator mutations (GPTomek transport/replay contract)

MCP request (Claude)
  -> gh-apps/claudiusz
  -> GitHub comments, reactions and reviews as claudiusz69[bot]

Bot command
  -> gh-apps/kanarek-companion/src/gptomek (Automation Worker)
  -> bot-authored commits, patches, comments, review replies, reactions

Anchor bot call (server/CI only)
  -> mcp/anchor client
  -> shared transport gh-apps/core/anchor-transport.ts
  -> Anchor MCP, direct tools/call (not via Gremlin's OAuth and replay guards)
```

Shared runtime modules live in `gh-apps/core/`: dependency-free, imported relatively by two or more Workers, with no independent build. Apps do not import each other's `src/`; the exception is `gh-apps/gremlin/`, which reuses the `kanarek-companion` runtime.

## Boundaries

| Component | Owns | Must not own |
| --- | --- | --- |
| `gh-apps/kanarek-companion/` | Kanarek Companion, GPTomek identity, review/operator/release actions | unguarded privileged mutations |
| `mcp/status-mcp/` | authenticated read-only health aggregation | mutations of monitored projects |
| `mcp/pet-dispatcher/src/` | local workspace confinement, Git sessions, provider/tool execution | unrestricted host-shell access |
| `mcp/pet-dispatcher/control-plane/` | authenticated remote task state, Queue delivery, direct tool sessions | local filesystem authority |
| `.ai/` | AI configuration core, overlays and reference material | application runtime code |
| `pages/` | Hub Worker `bartek` (bartek.lol), shared Functions router, embedded reactor | TV stream data (stays in the tvpi Worker) |
| `tg-bots/cloudflare-assistant/` | Telegram webhook, chat/RSS flows, Queue consumer, local Workers AI calls | privileged host/repository work or its own free-provider stack (reuses Kanarek + Pet Dispatcher) |
| `mcp/anchor/` | Anchor bot client and CI scripts | user OAuth, folder containment, replay guards (kept in Gremlin) |
| `gh-apps/core/` | dependency-free modules shared by two or more Workers | an independent build or app-specific code |
| `gh-apps/kanarek-review/` | provider credentials, routing, cooldowns, model fallback | GitHub review publication (Companion owns that) |
| `gh-apps/gremlin/` | guarded operator surface: GPT actions, specialist MCP/routes (on the `kanarek-companion` runtime) | unguarded mutations |
| `gh-apps/claudiusz/` | remote MCP server acting on GitHub as `claudiusz69[bot]` | other GitHub identities (Workers and Manufact share one App installation) |
| `gh-apps/gptomek/` | GPTomek operator guide and transport contract | runtime code (lives in `gh-apps/kanarek-companion/`) |

## Design rules

- Privileged paths fail closed and keep expected-state/idempotency checks close to the mutation.
- Cloudflare Workers own transport, authentication and coordination; local machine authority stays in Pet Dispatcher.
- Remote Pet Dispatcher traffic is outbound-only from the Legion. The public Worker does not expose a host shell.
- Package boundaries are deliberate. Each runnable component owns its manifest, config and validation commands.
- Generated artifacts keep a maintained source nearby: the Quarto report uses its `.qmd`; status-mcp generates its connector icon from `assets/status-mcp.svg`. Loopling's generator now lives in [`travnie/twojstar/pets/loopling`](https://github.com/travnie/twojstar/tree/main/pets/loopling).
