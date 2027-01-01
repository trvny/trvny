# AGENTS.md

## Repo map

| Dir | What | Entry |
| --- | --- | --- |
| `gh-apps/` | GitHub Apps and their Workers: Kanarek Companion/Review, GPTomek, Gremlin, Claudiusz, shared `core/` | `gh-apps/README.md` |
| `pages/` | TRAVNY hub, `bartek.lol` (Worker `bartek`); Astro, Reactor, token reports | `pages/README.md` |
| `mcp/pet-dispatcher/` | local orchestration + Cloudflare remote control plane | `mcp/pet-dispatcher/README.md` |
| `mcp/status-mcp/` | service health/status MCP | `mcp/status-mcp/README.md` |
| `mcp/anchor/` | Anchor bot client and CI scripts | `mcp/anchor/README.md` |
| `gh-apps/weather-feed/` | Kościelec weather, `weather.bartek.lol` (Worker `weather`) | `gh-apps/weather-feed/README.md` |
| `tg-bots/` | Telegram assistant and control surfaces | `tg-bots/README.md` |
| `yt-migrate/` | account migration: YouTube, Google Contacts/Tasks/Calendar | `yt-migrate/README.md` |
| `.devcontainer/` | on-demand Codespaces AI Devbox | `.devcontainer/README.md` |
| `stuff/` | misc: `other/` userscripts and notes, `radio-vm/` VM config copy | `stuff/radio-vm/README.md` |
| `docs/` | cross-repo architecture, conventions, integrations, third-party notices | `docs/ARCHITECTURE.md` |
| `.ai/private/` | repo-local AI overlays | `.ai/private/README.md` |

## Area rules

### gh-apps

- Code shared between Workers: `gh-apps/core/` (see its README). Never import another app's `src/`.
- Before touching GPTomek transport read `gh-apps/gptomek/docs/REFERENCE.md` (canonical manual); `gh-apps/gptomek/README.md` = operator guide.
- Preserve command IDs, replay guards, checkpoints, result envelopes, failover semantics.

### pages

- Worker `bartek`, root `pages`, output `site/`, shared router `functions/`; native Workers Builds. `travny-pages.yml`: validation + IndexNow after Worker build, no Pages deployment control.
- `bartek.lol`: canonical Worker custom domain. `bartek.travny.workers.dev`: free serving endpoint. `www.bartek.lol`: 301 to hub, path/query kept. All free hosts serve directly as fallback; canonical tags point to `bartek.lol`. `travny.pages.dev` does not serve.
- Submit `bartek.lol/sitemap.xml` for the domain property. Legacy sitemap paths redirect to canonical XML; mirror zone redirect rules.
- `tvpi.pages.dev`: redirect-only project in `trvny/tvpi`. TV data stays in the tvpi Worker.
- Feedseek canonical browser origin: `rss.bartek.lol`.
- Reactor `pages/reactor/`: embedded SSR compiler + publisher, single Hub deployment. No standalone Worker or gh-apps workspace.
- `pages/token-worldcup/`: Quarto token reports + tokenizer recount scripts. Maintain `.qmd`; adjacent `.html`/`.md` renders are generated and CI-gated, Pages build copies them to `/teksty/token-worldcup/`. Dynamic README files stay outside that conversion path.

### mcp

- `pet-dispatcher`: workspace isolation is the safe default; trusted sessions may gain scoped host/device/LAN authority. `interactive-tool-bridge.md` = source of truth for interactive/local authority and lifecycle. Plugin/UI layers reuse this control plane, never a second dispatcher.
- `anchor`: shared transport `gh-apps/core/anchor-transport.ts`; Gremlin storage keeps OAuth, containment, replay guards.

### tg-bots

- Reuse shared model router, Specialist Intelligence/Engram and Pet Dispatcher via their service/RPC boundaries. No parallel provider, memory, scheduler or task-control planes.

### .devcontainer

- Its README owns environment setup, browser/uBOL, security boundaries; operational skills in `.devcontainer/skills/`.
- Actions stay the default for repeatable jobs. Do not copy provider keys from the private Kanarek router.

### stuff

- `radio-vm/`: reference and rebuild copy of the `radio-bartek` Compute Engine VM config; nothing deploys automatically.

### yt-migrate

- YouTube: `migrate.py`; Contacts/Tasks/Calendar: `google/` (own `README.md`, `migrate.py`, tests).
- Workflows `.github/workflows/yt-migrate.yml` and `google-migrate.yml`; separate OAuth secrets `YT_*` / `GM_*` and quota/checkpoint state.
- Never log personal data (public Actions logs).
- YouTube Takeout extras: AES-encrypted `yt-migrate/takeout.json.gz.enc`, key `YT_EXTRA_KEY`.

### .ai/private

- Tracked in this public repo despite the name (OpenAI, Claude, personalities). Never a secret store.

## Optional development workflow

- [Travny Lean](https://github.com/trvny/.ai/blob/f046cbf1b2b1ae964bd50d5572fbd46c3d58662a/templates/spec-kit/travny-lean/README.md): opt-in pilot for larger changes and agent handoffs, including `gh-apps/kanarek-companion/`. Read the linked guide directly; no submodule update, CLI, mandatory spec files, issues or new runtime gates. Repo and subsystem rules win; guide grants no permissions. Update the pinned revision deliberately.
