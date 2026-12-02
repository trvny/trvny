# TRAVNY Pages

[![Pages CI](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml) [![Cloudflare Pages](https://img.shields.io/badge/Cloudflare_Pages-F38020?style=flat-square&logo=cloudflarepages&logoColor=white)](https://developers.cloudflare.com/pages/) [![Astro](https://img.shields.io/badge/Astro-BC52EE?style=flat-square&logo=astro&logoColor=white)](https://astro.build/)

**Canonical hub:** [bartek.lol](https://bartek.lol). Cloudflare Pages project
`travny`, root `pages/`, build `build.sh`, output `site/`, Functions `functions/`.

## Source map

| Concern | Maintained source / output |
| --- | --- |
| Hub | `astro/src/legacy/home.html`, `site/assets/tokens.css`; existing HTML preserved |
| Radio discovery | `site/radio/index.html`, `site/radio/index.md`; radio station JSON-LD, sitemap, documented now-playing API and read-only shared WebMCP |
| Pages Functions / redirects | `functions/`; custom-domain aliases redirect to the canonical hub or Feedseek |
| Astro lab + digests | [`astro/`](astro/README.md); additive `/lab/`, `/przeglad/`; published digests stay in `/przeglad/` and the shared `/teksty/feed.xml` Atom feed |
| Token Worldcup | [`token-worldcup/*.qmd`](token-worldcup/README.md); Quarto HTML copied into `site/teksty/token-worldcup/` |
| Papagenerator | `astro/src/pages/papagenerator/index.astro`, `astro/public/papagenerator/brainrot.js`; static output, [demos](papagenerator/README.md) |
| Hub Worker | `worker/`; `bartek`, Static Assets + shared API handlers; radio API logic in `functions/api/radio-*.js` |
| Badges | `astro/src/pages/badges/index.astro`, `functions/badge/[[path]].js`; public [/badges/](https://bartek.lol/badges/) catalog, `/badge/<slug>.svg`, `/badge/o/<octicon>.svg`, `/badge/model/<model-id>.svg`, live status badges |

## Edit / validate

```sh
cd pages
bash build.sh
node --test tests/*.test.mjs
```

[Pages CI](../.github/workflows/travny-pages.yml) runs lint. PR checks do not change Cloudflare settings; main pushes and manual `assert` runs can PATCH project settings, including setting `preview_deployment_setting` to `none`. Do not change project, move Astro's output into `site/` directly, duplicate the publication feed, or alter legacy Atom IDs/URLs. Design tokens are opt-in `--tr-*`; existing pages keep their palette.

## Static routing

`site/_routes.json`: bypass Functions for known static runtime assets and data.
Build-time shell: Kraina, Universe, Token Worldcup, effort matrix,
Papagenerator, TV, radio information and badges catalogue. `scripts/build-static-shell.mjs`
uses shared `functions/_shared/page-shell.js`, writes navigation, SEO and
static `_headers`; exact document aliases bypass Functions.
Run `sh build.sh` before serving `site/` locally; generated shell and route
headers are build output. CI rejects committed shell markers in tracked HTML.
The canonical About page lives at `/about/` (privacy at `#privacy`); old Lab About and privacy routes redirect.
Lab and digest layouts also render the shared shell in Astro. Middleware
negotiates Markdown, sets headers and preserves aliases; no HTML rewrite for
these layouts. Generated Markdown: Lab, About, tokenizer, digest archive and
published dated issues. Turndown + GFM convert the published main content;
no second maintained text, draft or Field Notes variant.
Keep dynamic HTML, discovery, feeds, redirects and APIs in middleware. Avoid broad
extension globs: dynamic SVG badges and JSON routes share those extensions.
`bartek.lol` and `travny.pages.dev` serve the hub directly. Cloudflare redirects
`www.bartek.lol`, `trfny.com` and `www.trfny.com` to the canonical hub.
Feedseek lives at `rss.bartek.lol`. Legacy `trfny.com/f/*` keeps its feed routing.
Retired cross-site sitemap paths redirect to canonical hub or Feedseek XML.

Keep this rule while static paths bypass middleware. `tvpi.pages.dev` uses
its own Pages project. Cloudflare Pages defaults to `X-Robots-Tag: noindex`
for preview deployments, independent of middleware.

Submit `https://bartek.lol/sitemap.xml` for the domain property, alongside each
service's own canonical-host sitemap. Pages alias and retired hub maps redirect
directly to that XML. Hub sitemap: canonical hub URLs only; digest archive, not
individual editions. Build removes stale digest rows and foreign origins.

## TVPI public routes

`astro/src/pages/tv/index.astro` renders the static HTML. `site/tv/index.md` remains the negotiated Markdown guide. Only API/playlist requests execute the TV adapter; HTML receives the shared shell at build time.

The hub exposes `/tv/playlist.m3u`, `/tv/<slug>.m3u8`,
`/tv/api/channels` and `/tv/api/status`.
All public channel metadata comes from the canonical catalog in `trvny/tvpi`.
The hub rewrites stable endpoints to `bartek.lol/tv`; HLS data stays on TVPI.
Fresh R2 manifests are **not** proof of playback availability.

Optional Pages service binding: `TVPI_SERVICE` → Worker `tvpi`.
If absent or throwing a transport error, the adapter reads the fixed public
TVPI API URL. Bound HTTP error responses remain upstream errors. The read adapter uses a
single 5-second deadline across both transports, so a binding timeout ends the
request without a second public-origin attempt.
The hub never accepts arbitrary upstream URLs or relays video segments.
The shared browser WebMCP provides read-only `get_travny_tv_channels` and
`get_travny_tv_stream`, also backed by the public hub JSON API.

## Hub backend

Unified Worker `bartek`: static assets, compiled Pages router and shared API
handlers. During migration, Pages still serves its existing public domains
using local handlers. `HUB_BACKEND` is an in-process adapter in the Worker.
No external hub-to-hub service binding required.
Worker HTTP responses (including upstream errors) pass through unchanged.
Badge, weather and TV routes also fall back on an unmarked 404 from an older
Worker bundle. TV route implementation: `worker/tv-api.js`; both runtimes reuse
it. `TVPI_SERVICE` binds the backend to `tvpi`; the Pages binding remains for
rollback. Stream bytes never pass through the hub.
`/weather` delegates to `worker/weather-api.js`; `WEATHER_SERVICE` binds the
backend to `weather`. Pages keeps its binding for rollback.
Home weather and TV catalog: one private `/__hub/home-data` request.
Pages renders HTML; the Worker reads both upstream services in parallel.
No public route for internal data. Local readers retained for rollback.
Reactor: private `/__hub/reactor?view=home|latest|feed`; one shared normalizer,
fixed limits and ordering, stable IDs. `REACTOR_SERVICE` on both runtimes.
Bound reads share one deadline with local fallback. Atom rendering stays
beside Pages assets; no duplicate indexes or public-origin asset fetches.
GET/HEAD only; existing JSON and cache headers preserved.
The home radio defaults to TRAVNY Radio (direct MP3 from Tailscale Funnel).
Its live-track link and the shared menu open the standalone player at
`radio.bartek.lol`; the info page remains canonical at `/radio/` and is
linked from Lab. The root sitemap contains the canonical information page and
CoCzyDziennik archive, not the standalone player redirect.
`/api/radio-station?station=travny` normalizes its fixed-origin live JSON
for the same-origin UI, including verified cover-art paths; it avoids
cross-origin metadata fetches in browsers. The shared `site/assets/webmcp.js`
adds read-only `get_travny_radio_now` using this same endpoint.
`site/radio/index.md` describes the API; the stream stays on Tailscale Funnel,
not a second Cloudflare streaming proxy. Radio audio remains direct to
station providers.

Deployment and rollback: see [Workers Static Assets migration](#workers-static-assets-migration).

### Upstream service bindings

Production Pages bindings: `WEATHER_SERVICE` → `weather`,
`REACTOR_SERVICE` → `shitpost-reactor` (production environment).
GET only to fixed public JSON endpoints; 5m named edge cache for successful
bound responses. Missing/throwing bindings retain public HTTP reads and
original cache options. No retry for upstream HTTP errors or aborted reads.
Configure in Cloudflare Pages settings; activate with a native Pages build.

### Workers Static Assets migration

Existing Worker renamed from `travny-hub-backend` to `bartek`; same ID and Git trigger.
Serve frontend + backend from `https://bartek.travny.workers.dev/`.
Keep the existing Pages project and canonical `https://bartek.lol/` until
live parity checks pass. No second permanent backend or new workflow.

Cloudflare Builds: same trigger, root `pages`, build
`sh build.sh && sh worker/build-assets.sh`, deploy
`npx --yes wrangler@4.160.0 deploy --config worker/dist/wrangler.json`.
Watch `pages/**`; main only, Node 24, previews disabled.
Do not deploy the base config directly; the generated config adds assets and
the compiled Pages router.

```sh
cd pages
sh build.sh
sh worker/build-assets.sh
npx --yes wrangler@4.160.0 deploy --config worker/dist/wrangler.json --dry-run
node --test tests/production/worker-assets.test.mjs
```

Generated config derives bindings from `worker/wrangler.jsonc`; route
precedence from `site/_routes.json`. Preserve Pages compatibility floor
(2026-11-18, `nodejs_compat`). Wrangler compiles existing Pages Functions.
`worker/site.js` dispatches `HUB_BACKEND` locally; no binding back to itself.
Same site build, Atom IDs, Markdown variants, redirects and 404 document.
Keep Pages local handlers available during rename; remove stale backend binding
before the next Pages build. Preserve existing Pages domains and redirects until
cutover. The `travny.pages.dev` hostname cannot become a Worker custom domain.
Free hostname remains a real serving endpoint, not a redirect to the paid domain.
Service-link portability and canonical-origin switch still need completion
before retiring Pages. Verify public APIs and all sitemap pages first.

Rollback before cutover: keep Pages serving existing domains; disable the Worker
trigger or roll back its deployment to the previous version. For later routing
changes, restore the saved Pages domain/DNS configuration before retiring Worker
routes. Do not remove the Pages project until the rollback window closes.
