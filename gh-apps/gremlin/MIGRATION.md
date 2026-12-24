# MechaGremlin migration parity

> Repository-only migration and acceptance documentation. Not bundled into the runtime skill.

Migration checklist for the private plugin from the legacy MechaGremlin Custom GPT; live Gremlin schemas and runtime policy remain the source of truth for tool behavior.

## OpenAI migration mechanics

OpenAI's migration flow treats each GPT surface differently:

- GPT Builder instructions become a skill;
- GPT knowledge files become skill reference files;
- connected apps remain plugin apps;
- Custom Actions do **not** transfer and must be rebuilt as an app or MCP;
- the selected model, previous chats and sharing settings do not transfer;
- the migrated plugin starts private;
- the original GPT becomes read-only but remains usable until GPT retirement.

Source: <https://learn.chatgpt.com/docs/migrate-custom-gpts>

## Source snapshot

Archived web configuration used for comparison:

- `gremlin.json5`: the GitHub-OAuth Custom Action OpenAPI document;
- `GREMLIN.md`: Builder instructions;
- `AGENTS.md`;
- `GREMLIN_EDGY_DARK_MEME_KNOWLEDGE.md`;
- `edgy_dark_meme_formats.json`;
- `USER_CONTEXT.md`.

The maintained package intentionally does **not** copy this archive wholesale:

- `GREMLIN.md` -> canonical `Gremlin` skill;
- useful style-only portion of `AGENTS.md` -> distilled into `gremlin-style.md`;
- two meme references retained;
- `USER_CONTEXT.md` excluded: stale personal snapshot, not product knowledge.

## Observed migrated plugin

Built-in migration output: private plugin, one generated skill, no Custom Action replacement, copied knowledge references, migration-generated version line.

2026-10-06: existing private successor updated **in place**, not replaced:

- backend plugin ID: `plugin_2efcd1a24fa08191b71d92f1972ac32c`;
- release: `0.31.2`;
- display name: `MechaGremlin`;
- effective skill name: `Gremlin` / `gremlin` frontmatter;
- root Agent Plugins 1.0 manifest added;
- portable Gremlin MCP configured at `https://gremlin.travny.workers.dev/mcp`;
- host generated the matching legacy `.mcp.json` compatibility config.

- Account plugin editor supports explicit file deletion during release updates.
- Physically removed from the live plugin: legacy `USER_CONTEXT.md`, redundant `AGENTS.md` alias, duplicate `GREMLIN_STYLE.md`.
- Account bundle keeps migration-era `skills/instructions/`; repository: `skills/gremlin/` as single portable skill layout.
- Only retained style file: `references/gremlin-style.md`; `agents/openai.yaml` contains UI metadata, not behavior duplication.
- Portable package synchronized with private release `0.31.10` (32-tool MCP at that release; Anchor a separate ChatGPT app).
- Working MCP App binding, skill metadata, knowledge index and original PNG logo synchronized in the portable source.

## Capability parity ledger

A similarly named tool does not preserve a capability: the same behavior remains reachable, or an explicit replacement must pass parity tests.

### Operator surface

- Old web configuration: 30 GitHub-OAuth Gremlin operations.
- Builder-facing repository surface: 29 of 30 (separately authenticated Anchor action occupied the remaining Custom GPT action slot); missing web operation: `getDocsIndex`.
- Legacy Custom GPT retains its Action inventory.
- Plugin MCP uses a separate 18-operation allowlist in `src/mcp-runtime.ts` (`GREMLIN_MCP_OPERATION_IDS`), not the whole legacy Action surface. Each operator still dispatches to the same guarded runtime without copying mutation policy.

### Specialist intelligence

- Only the three Feedseek specialists are directly exposed by the plugin: `feedseek_search`, `feedseek_fetch`, `feedseek_recent`.
- Two Context7 aliases and four overlapping Feedseek Action aliases are not advertised; Context7 and routine GitHub/Cloudflare operations use their own connected apps.
- Legacy Action implementations remain untouched.
- 18 guarded operators, 3 Feedseek specialists, read-only skill fallback, `gremlin_dashboard_open` -> **23 tools** advertised. Engram wrong-provider adapter excluded; Anchor separate.

### Anchor storage

- `useGremlinStorage`: separately authenticated with Anchor OAuth, not counted in the 23-tool Gremlin MCP surface.
- Live Anchor workspace contains the canonical `Gremlin Storage` area for durable Gremlin artifacts.
- Preserve this authorization boundary: the plugin does not list the user's existing Anchor app as a dependency (unnecessary app-within-app dependency, as of `0.31.9`).
- Anchor independently connected in ChatGPT via its own OAuth and existing `Gremlin_storage` folder; no Anchor data or account connection deleted.
- Host-generated Gremlin alias `connector` and portable source alias `gremlin` point to the same unchanged Gremlin MCP App ID.
- No Anchor OAuth credentials may be proxied or copied into Gremlin.

### Skill, knowledge and persona

Maintained package uses:

- `skills/gremlin/SKILL.md` for the canonical Gremlin behavior;
- `references/gremlin-style.md` for the unique style/intensity guidance;
- `references/GREMLIN_EDGY_DARK_MEME_KNOWLEDGE.md`;
- `references/edgy-dark-meme-formats.json`.

`USER_CONTEXT.md` intentionally absent: personal context belongs in current conversation context or an appropriate durable memory system, not frozen plugin knowledge.

### Runtime guarantees

These are capabilities too, not implementation trivia:

- GitHub bot-authored writes retain GPTomek attribution.
- Repository and organization scope checks remain enforced.
- Stale-state, replay and duplicate-mutation guards remain enforced.
- Cloudflare reads and guarded mutations retain their existing policy boundary.
- Bootstrap, capability discovery and smoke-test workflows remain available.
- Operator MCP batches remain serialized so consequential writes do not overlap.
- Kanarek-only webhook/review ingress remains outside the Gremlin Worker.

## Lean plugin MCP (2026-10-22)

Plugin publishes only distinctive operator and Feedseek tools; ordinary provider reads/writes do not need Gremlin or a model-side routing guide. Old GPT Actions, specialist gateway internals, GPTomek attribution unchanged; before removing backend adapters, verify remaining non-plugin clients.

## Preserved runtime boundaries

- Gremlin owns the user-facing operator surface and standalone public Worker.
- Existing high-level GitHub, Cloudflare, release, workflow, maintenance and specialist handlers remain authoritative behind the MCP adapter.
- GPTomek attribution, stale-state checks, replay guards and mutation policy are preserved because MCP calls enter those same handlers.
- Context7 and Feedseek retain their existing specialist implementations; the unrelated Engram adapter is not in the Gremlin MCP or Actions surface.
- Anchor remains a separately authenticated storage capability.
- Shared Durable Objects and the GPTomek signing RPC remain deliberate cross-service dependencies while Gremlin-only modules move out of `kanarek-companion`.

## Still required

- Verified live 2026-10-17: ChatGPT OAuth connection, the original 37-tool inventory and a reversible GPTomek-authored GitHub issue-comment mutation.
- Context7 and Feedseek live results through the Gremlin MCP after merged PR #1054. Unrelated Engram adapter excluded from the Gremlin MCP; open: live OAuth refresh/revocation, legacy GPT behavior parity.
- [x] Anchor intentionally unbundled (`0.31.9`): it is an independently connected ChatGPT app. No duplicated Anchor tool surface is required.
- [x] Existing Anchor `Gremlin_storage` folder remains accessible through the separate Anchor connection; no plugin-level Anchor parity gate remains.
- Run behavioral and tool parity checks against the read-only legacy GPT.
- Finish moving Gremlin-only modules out of `kanarek-companion` when doing so reduces coupling without duplicating shared state or policy.

## Acceptance gates

1. The standalone Gremlin MCP advertises exactly **23 names**: one skill fallback, 18 guarded operators, three Feedseek specialists and `gremlin_dashboard_open`. No removed GitHub, Cloudflare, Context7 or wrong-provider Engram wrapper is callable through its MCP.
2. MCP authentication fails closed before tool execution.
3. Representative read and write tools reach the existing guarded Action handlers with OAuth identity preserved.
4. Repository reads, context/investigation, guarded writes, Cloudflare reads and mutations, representative Feedseek reads, release/workflow operations and failure paths pass smoke tests. No wrong-provider Engram endpoint is exposed by the Gremlin Worker.
5. GPTomek-authored writes still use the existing bridge and final-side-effect verification.
6. No plugin file contains secrets, duplicated backend policy or stale personal context.
7. The migrated skill follows the intended Gremlin behavior and uses the packaged meme references when appropriate.
8. Gremlin workflows do not require or direct calls to the independent Anchor plugin. Anchor's own OAuth and files remain unchanged.
9. Keep the original GPT as a read-only behavioral fallback until these checks pass.
10. Only then treat the migrated plugin as the maintained successor.

## Latest account state (2026-10-18)

- Release `0.31.10` retains one Gremlin skill, one original PNG logo, one OAuth-connected Gremlin App (`.app.json`) and an unchanged Gremlin MCP endpoint; the Anchor app is intentionally not bundled.
- Migrated account package: technical generated package ID; portable repository: stable `mechagremlin` package name.
- Package identity and installed app binding are not credentials. Never create a second plugin or copy a live user-context snapshot to reconcile the layouts.
