# AGENTS.md

## Repo map

- `gh-apps/` - GitHub Apps, Kanarek Companion/Review, GPTomek, GPT Actions, Gremlin, Claudiusz, Reactor. Code shared between Workers lives in `gh-apps/core/` (see its README); never import another app's `src/`. Before touching GPTomek transport, read `gh-apps/gptomek/docs/REFERENCE.md` (the canonical manual); `gh-apps/gptomek/README.md` is the practical operator guide. Preserve command IDs, replay guards, checkpoints, result envelopes and failover semantics.
- `pages/` - TRAVNY hub (bartek.lol). Worker `bartek`, root `pages`, output `site/`, shared router in `functions/`; native Workers Builds. Legacy Pages deployment control remains pending retirement.
  `bartek.lol`: canonical Worker custom domain; `bartek.travny.workers.dev`: free serving endpoint. `travny.pages.dev`, `www.bartek.lol`, `trfny.com` and `www.trfny.com`: 301 to the hub, path/query kept (except legacy Feedseek short links).
  Submit `bartek.lol/sitemap.xml` for the domain property.
  Legacy sitemap paths redirect to canonical XML; mirror zone redirect rules.
  `tvpi.pages.dev` is a redirect-only project in trvny/tvpi.
  Pages repo fixed at creation. Changing it requires a new Pages project.
  TV data stays in the tvpi Worker.
  Feedseek browser alias: `rss.bartek.lol`. Legacy `trfny.com/f/*` redirects to canonical GitHub Pages.
- `.devcontainer/` - on-demand Codespaces AI Devbox; its README owns environment setup, browser/uBOL and security boundaries; operational skills live in `.devcontainer/skills/`. Actions stay the default for repeatable jobs; do not copy provider keys from the private Kanarek router.
- `mcp/pet-dispatcher/` - managed local orchestration and Cloudflare remote control plane. Workspace isolation is the safe default; trusted sessions may gain scoped host/device/LAN authority. `interactive-tool-bridge.md` is the maintained source of truth for interactive/local authority and lifecycle. Plugin/UI layers reuse this control plane rather than creating another dispatcher.
- `mcp/status-mcp/` - service health/status MCP.
- `mcp/anchor/` - Anchor bot client and CI scripts. Shared transport in `gh-apps/core/anchor-transport.ts`; Gremlin storage keeps OAuth, containment and replay guards.
- `tg-bots/` - Telegram assistant and control surfaces. Reuse the shared model router, Specialist Intelligence/Engram and Pet Dispatcher through their maintained service/RPC boundaries; do not grow parallel provider, memory, scheduler or task-control planes.
- `.ai/private/` - repo-local AI overlays (OpenAI, Claude and personalities), tracked in this public repo despite the name. Never treat it as a secret store.
- `pages/token-worldcup/` - Quarto token reports and tokenizer recount scripts. Maintain `.qmd`; adjacent `.html`/`.md` renders are generated and CI-gated; the Pages build copies them to `/teksty/token-worldcup/`. Dynamic README files stay outside that conversion path.
- `stuff/` - small configs, feeds, playlists and miscellaneous assets.
- `yt-migrate/` - account migration home: YouTube at `migrate.py` and Contacts/Tasks/Calendar at `google/` (own `README.md`, `migrate.py`, tests). Separate `.github/workflows/yt-migrate.yml` and `google-migrate.yml`; distinct OAuth secrets `YT_*` / `GM_*` and quota/checkpoint state. Never log personal data (public Actions logs). YouTube Takeout extras are AES-encrypted at `yt-migrate/takeout.json.gz.enc` with `YT_EXTRA_KEY`.

## Optional development workflow

- [Travny Lean](https://github.com/trvny/.ai/blob/f046cbf1b2b1ae964bd50d5572fbd46c3d58662a/templates/spec-kit/travny-lean/README.md): opt-in pilot for larger changes and agent handoffs, including `gh-apps/kanarek-companion/`. Read the linked guide directly during the pilot; no submodule update, CLI, mandatory spec files, issues or new runtime gates. Existing repo and subsystem rules win; guide grants no permissions. Update the pinned revision deliberately.
