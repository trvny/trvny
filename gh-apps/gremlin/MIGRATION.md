# MechaGremlin migration parity

> Repository-only migration and acceptance documentation. Not bundled into the runtime skill.

This is the migration checklist for the private plugin created from the legacy
MechaGremlin Custom GPT. Live Gremlin schemas and runtime policy remain the
source of truth for tool behavior.

## OpenAI migration mechanics

OpenAI's migration flow treats each GPT surface differently:

- GPT Builder instructions become a skill;
- GPT knowledge files become skill reference files;
- connected apps remain plugin apps;
- Custom Actions do **not** transfer and must be rebuilt as an app or MCP;
- the selected model, previous chats and sharing settings do not transfer;
- the migrated plugin starts private;
- the original GPT becomes read-only but remains usable until GPT retirement.

Source:
<https://learn.chatgpt.com/docs/migrate-custom-gpts>

## Source snapshot

The archived web configuration used for comparison contains:

- `gremlin.json5`: the GitHub-OAuth Custom Action OpenAPI document;
- `GREMLIN.md`: Builder instructions;
- `AGENTS.md`;
- `GREMLIN_EDGY_DARK_MEME_KNOWLEDGE.md`;
- `edgy_dark_meme_formats.json`;
- `USER_CONTEXT.md`.

The maintained package intentionally does **not** copy this archive wholesale.
`GREMLIN.md` is the canonical `Gremlin` skill, the useful style-only portion of
`AGENTS.md` is distilled into `gremlin-style.md`, and the two meme references
are retained. `USER_CONTEXT.md` is excluded because it is a stale personal
snapshot rather than product knowledge.

## Observed migrated plugin

The built-in migration initially produced a private plugin with one generated
skill, no Custom Action replacement, the copied knowledge references, and a
migration-generated version line.

On 2026-10-06 the existing private successor was updated **in place** rather
than replaced:

- backend plugin ID: `plugin_2efcd1a24fa08191b71d92f1972ac32c`;
- release: `0.31.2`;
- display name: `MechaGremlin`;
- effective skill name: `Gremlin` / `gremlin` frontmatter;
- root Agent Plugins 1.0 manifest added;
- portable Gremlin MCP configured at
  `https://gremlin.travny.workers.dev/mcp`;
- the host generated the matching legacy `.mcp.json` compatibility config.

The account plugin editor now supports explicit file deletion during release
updates. The legacy `USER_CONTEXT.md`, redundant `AGENTS.md` alias and duplicate
`GREMLIN_STYLE.md` have all been physically removed from the live plugin.
The account bundle keeps the migration-era `skills/instructions/` directory,
while the repository uses `skills/gremlin/` as its single portable skill layout.
The only retained style file is `references/gremlin-style.md`, and
`agents/openai.yaml` contains UI metadata, not behavior duplication.

The historical portable package was synchronized with private release
`0.31.10` (then a 32-tool MCP; Anchor was a separate ChatGPT app).
The working MCP App binding, skill metadata, knowledge index and original PNG
logo are synchronized in the portable source.

## Capability parity ledger

A capability is not preserved merely because a similarly named tool exists.
Either the same behavior remains reachable or an explicit replacement must pass
parity tests.

### Operator surface

The old web configuration contains 30 GitHub-OAuth Gremlin operations. The
Builder-facing repository surface deliberately selected 29 of them because the
separately authenticated Anchor action occupied the remaining Custom GPT action
slot. The missing web operation was `getDocsIndex`.

The legacy Custom GPT retains its Action inventory. The current plugin MCP
uses a separate 18-operation allowlist in `src/mcp-runtime.ts` (`GREMLIN_MCP_OPERATION_IDS`), rather
than exposing the whole legacy Action surface. Each operator still dispatches
to the same guarded runtime without copying mutation policy.

### Specialist intelligence

Only the three Feedseek specialists remain directly exposed by the plugin:
`feedseek_search`, `feedseek_fetch`, `feedseek_recent`. The two historical
Context7 aliases and four overlapping Feedseek Action aliases are no longer
advertised. Context7 and routine GitHub/Cloudflare operations use their own
connected apps. The legacy Action implementations remain untouched.

With 18 guarded operators and the read-only skill fallback, the MCP advertises **22 tools**.
Engram's wrong-provider adapter remains excluded, and Anchor stays separate.

### Anchor storage

`useGremlinStorage` is separately authenticated with Anchor OAuth and is not
counted in the 32-tool Gremlin MCP surface. The live Anchor workspace already
contains the canonical `Gremlin Storage` area for durable Gremlin artifacts.

Preserve this authorization boundary. Release `0.31.8` briefly referenced
the user's existing Anchor app as an optional dependency, but that reference
was removed in `0.31.9` to avoid an unnecessary app-within-app dependency.
Anchor remains independently connected in ChatGPT using its own OAuth and
existing `Gremlin_storage` folder; no Anchor data or account connection was
deleted. The host-generated Gremlin alias `connector` and the portable
source alias `gremlin` still point to the same unchanged Gremlin MCP App ID.
No Anchor OAuth credentials may be proxied or copied into Gremlin.

### Skill, knowledge and persona

The maintained package uses:

- `skills/gremlin/SKILL.md` for the canonical Gremlin behavior;
- `references/gremlin-style.md` for the unique style/intensity guidance;
- `references/GREMLIN_EDGY_DARK_MEME_KNOWLEDGE.md`;
- `references/edgy-dark-meme-formats.json`.

`USER_CONTEXT.md` is intentionally absent. Personal context belongs in current
conversation context or an appropriate durable memory system, not frozen plugin
knowledge.

### Runtime guarantees

These are capabilities too, not implementation trivia:

- GitHub bot-authored writes retain GPTomek attribution.
- repository and organization scope checks remain enforced.
- stale-state, replay and duplicate-mutation guards remain enforced.
- Cloudflare reads and guarded mutations retain their existing policy boundary.
- bootstrap, capability discovery and smoke-test workflows remain available.
- operator MCP batches remain serialized so consequential writes do not overlap.
- Kanarek-only webhook/review ingress remains outside the Gremlin Worker.

The portable plugin points at
`https://gremlin.travny.workers.dev/mcp`.

## Lean plugin MCP (2026-10-22)

The plugin publishes only distinctive operator and Feedseek tools. Ordinary
provider reads and writes do not need Gremlin or a model-side routing guide.
Old GPT Actions, specialist gateway internals and GPTomek attribution remain
unchanged. Before removing backend adapters, verify remaining non-plugin clients.

## Preserved runtime boundaries

- Gremlin owns the user-facing operator surface and standalone public Worker.
- Existing high-level GitHub, Cloudflare, release, workflow, maintenance and
  specialist handlers remain authoritative behind the MCP adapter.
- GPTomek attribution, stale-state checks, replay guards and mutation policy are
  preserved because MCP calls enter those same handlers.
- Context7 and Feedseek retain their existing specialist implementations;
  the unrelated Engram adapter is not in the Gremlin MCP or Actions surface.
- Anchor remains a separately authenticated storage capability.
- Shared Durable Objects and the GPTomek signing RPC remain deliberate
  cross-service dependencies while Gremlin-only modules are moved out of
  `kanarek-companion`.

## Still required

- ChatGPT OAuth connection, the original 37-tool inventory and a reversible GPTomek-authored
  GitHub issue-comment mutation were verified live on 2026-10-17.
- Context7 and Feedseek returned live results through the Gremlin MCP after
  merged PR #1054. The unrelated Engram adapter has since been excluded from
  the Gremlin MCP; live OAuth refresh/revocation and legacy GPT behavior parity
  remain open.
- [x] Anchor briefly bundled as optional in `0.31.8`, then intentionally
  unbundled in `0.31.9` after confirming that it is already an independently
  connected ChatGPT app. No duplicated Anchor tool surface is required.
- [x] The existing Anchor `Gremlin_storage` folder remains accessible through
  the separate Anchor connection; no plugin-level Anchor parity gate remains.
- Run behavioral and tool parity checks against the read-only legacy GPT.
- Finish moving Gremlin-only modules out of `kanarek-companion` when doing so
  reduces coupling without duplicating shared state or policy.

## Acceptance gates

1. The standalone Gremlin MCP advertises exactly **22 names**: one skill fallback, 18 guarded
   operators and three Feedseek specialists. No removed GitHub, Cloudflare,
   Context7 or wrong-provider Engram wrapper is callable through its MCP.
2. MCP authentication fails closed before tool execution.
3. Representative read and write tools reach the existing guarded Action
   handlers with OAuth identity preserved.
4. Repository reads, context/investigation, guarded writes, Cloudflare reads and
   mutations, representative Feedseek reads, release/workflow
   operations and failure paths pass smoke tests. No wrong-provider Engram
   endpoint is exposed by the Gremlin Worker.
5. GPTomek-authored writes still use the existing bridge and final-side-effect
   verification.
6. No plugin file contains secrets, duplicated backend policy or stale personal
   context.
7. The migrated skill follows the intended Gremlin behavior and uses the
   packaged meme references when appropriate.
8. Gremlin workflows do not require or direct calls to the independent Anchor
   plugin. Anchor's own OAuth and files remain unchanged.
9. Keep the original GPT as a read-only behavioral fallback until these checks
   pass.
10. Only then treat the migrated plugin as the maintained successor.

## Latest account state (2026-10-18)

Release `0.31.10` retains one Gremlin skill, one original PNG logo, one
OAuth-connected Gremlin App (`.app.json`) and an unchanged Gremlin MCP
endpoint. The Anchor app is intentionally not bundled.
The migrated account package uses a technical generated package ID, while the
portable repository keeps the stable `mechagremlin` package name. The package
identity and installed app binding are not credentials. Never create a second
plugin or copy a live user-context snapshot to reconcile the layouts.
