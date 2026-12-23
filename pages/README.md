# TRAVNY Hub

[![Hub CI](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white)](https://developers.cloudflare.com/workers/) [![Astro](https://img.shields.io/badge/Astro-BC52EE?style=flat-square&logo=astro&logoColor=white)](https://astro.build/)

**Canonical hub:** [bartek.lol](https://bartek.lol). Worker `bartek`;
[free endpoint](https://bartek.travny.workers.dev/). Root `pages/`, build
`build.sh`, output `site/`, shared Functions `functions/`.

## Source map

| Concern | Maintained source / output |
| --- | --- |
| Hub | `astro/src/pages/index.astro`, `site/assets/tokens.css`; native Astro homepage; shared radio component |
| Radio discovery | `astro/src/pages/radio/index.astro`, `site/radio/index.md`; radio station JSON-LD, sitemap, documented now-playing API and read-only shared WebMCP |
| Pages Functions / redirects | `functions/`; custom-domain aliases redirect to the canonical hub or Feedseek |
| Astro Teksty, lab + digests | [`astro/`](astro/README.md); native `/teksty/` directory, additive `/lab/`, `/przeglad/`; published digests stay in `/przeglad/` and the shared `/teksty/feed.xml` Atom feed |
| Token Worldcup | [`token-worldcup/*.qmd`](token-worldcup/README.md); Quarto HTML copied into `site/teksty/token-worldcup/` |
| Papagenerator | `astro/src/pages/papagenerator/index.astro`, `astro/public/papagenerator/brainrot.js`; static output, [demos](papagenerator/README.md) |
| Hub Worker | `worker/`; `bartek`, Static Assets + shared API handlers; radio API logic in `functions/api/radio-*.ts` |
| Badges | `astro/src/pages/badges/index.astro`, `functions/badge/[[path]].ts`; public [/badges/](https://bartek.lol/badges/) catalog, `/badge/<slug>.svg`, `/badge/o/<octicon>.svg`, `/badge/selfhst/<slug>.svg`, `/badge/model/<model-id>.svg`, live status badges |

## Edit / validate

```sh
cd pages
npm ci
bash build.sh
npm run typecheck
node --test tests/*.test.mjs
```

[Hub CI](../.github/workflows/travny-pages.yml) runs lint and typecheck. Pages Functions logic is TypeScript (`functions/**/*.ts`, strict `functions/tsconfig.json`; `model-icons.js` and `mistral-marks.js` stay JavaScript). Native Workers Builds deploys main. CI validates and notifies IndexNow after the matching Worker build succeeds; no Cloudflare settings mutation. Do not move Astro's output into `site/` directly, duplicate the publication feed, or alter legacy Atom IDs/URLs. Design tokens are opt-in `--tr-*`; existing pages keep their palette.

## Static routing

`site/_routes.json`: bypass Functions for known static runtime assets and data.
Build-time shell: Token Worldcup, effort matrix,
Papagenerator, TV and badges catalogue. `scripts/build-static-shell.mjs`
uses shared `functions/_shared/page-shell.ts`, writes navigation, SEO and
static `_headers`; exact document aliases bypass Functions.
Run `sh build.sh` before serving `site/` locally; generated shell and route
headers are build output. CI rejects committed shell markers in tracked HTML.
The canonical About page lives at `/about/` (privacy at `#privacy`); old Lab About and privacy routes redirect.
Lab, digest layouts, radio information, Grass Mud Horse, Kraina and Universe render the shared
shell in Astro. Middleware negotiates Markdown, sets headers and preserves
aliases. Explicit Polish article GETs still select the Polish language and radio input;
no runtime shell injection for these layouts. Generated Markdown: Lab, About, tokenizer, digest archive and
published dated issues. Turndown + GFM convert the published main content;
no second maintained text, draft or Field Notes variant.
Keep dynamic HTML, discovery, feeds, redirects and APIs in middleware. Avoid broad
extension globs: dynamic SVG badges and JSON routes share those extensions.
`bartek.lol` and `bartek.travny.workers.dev` serve the hub directly. Cloudflare
redirects `www.bartek.lol` to the canonical hub; preserve path and query.
Feedseek lives at `rss.bartek.lol`.
Retired cross-site sitemap paths redirect to canonical hub or Feedseek XML.

Keep this rule while static paths bypass middleware. `tvpi.pages.dev` uses
its own Pages project. Worker previews disabled.

Self-hosted badges use [selfh.st/icons](https://selfh.st/icons/) (CC BY 4.0).
The pinned revision and catalogue examples live in `functions/_shared/selfhst-icons.ts`.
The builder also accepts other upstream slugs. The organization catalogue snapshots the listed examples.

Submit `https://bartek.lol/sitemap.xml` in Google Search Console and Bing
Webmaster Tools. Google domain property: DNS verification. Google HTTPS prefix
and Bing: homepage HTML verification tags in `astro/src/pages/index.astro`.
Each service owns its canonical-host sitemap. Hub sitemap: canonical hub URLs
only; digest archive only. Retired sitemap aliases redirect to the matching canonical service or hub XML.
Submit the final sitemap URLs directly; Search Console does not follow sitemap redirects.

## TVPI public routes

`astro/src/pages/tv/index.astro` renders the static HTML. `site/tv/index.md` remains the negotiated Markdown guide. Only API/playlist requests execute the TV adapter; HTML receives the shared shell at build time.

The hub exposes `/tv/playlist.m3u`, `/tv/<slug>.m3u8` and
`/tv/api/channels`.
All public channel metadata comes from the canonical catalog in `trvny/tvpi`.
The hub rewrites stable endpoints to `bartek.lol/tv`; HLS data stays on TVPI.

Worker service binding: `TVPI_SERVICE` → Worker `tvpi`.
If absent or throwing a transport error, the adapter reads the fixed public
TVPI API URL. Bound HTTP error responses remain upstream errors. The read adapter uses a
single 5-second deadline across both transports, so a binding timeout ends the
request without a second public-origin attempt.
The hub never accepts arbitrary upstream URLs or relays video segments.
The shared browser WebMCP provides read-only `get_travny_tv_channels` and
`get_travny_tv_stream`, also backed by the public hub JSON API.

## Hub backend

Unified Worker `bartek`: static assets, compiled Pages router and shared API
handlers. `HUB_BACKEND` is an in-process adapter; no external service hop.
No external hub-to-hub service binding required.
Worker HTTP responses (including upstream errors) pass through unchanged.
Badge, weather and TV routes also fall back on an unmarked 404 from an older
Worker bundle. TV route implementation: `worker/tv-api.js`; shared router reuses
it. `TVPI_SERVICE` binds the backend to `tvpi`. Stream bytes never pass through the hub.
`/weather` delegates to `worker/weather-api.js`; `WEATHER_SERVICE` binds the
backend to `weather`.
Home weather: one private `/__hub/home-data` request.
Home publications and weather share one server-side HTML rewrite;
both sources load in parallel. TVPI stays a static link; no home status probe.
No public route for internal data. Local readers retained for upstream fallback.
Reactor: private `/__hub/reactor?view=home|latest|feed`; one shared normalizer,
fixed limits and ordering, stable IDs. In-process Reactor runtime, existing R2 bucket.
Bound reads share one deadline with local fallback. Atom rendering stays
beside static assets; no duplicate indexes or public-origin asset fetches.
GET/HEAD only; existing JSON and cache headers preserved.
The home radio defaults to Radio Bartek (direct MP3 from Tailscale Funnel).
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

Production Worker bindings: `WEATHER_SERVICE` → `weather`. Reactor uses the existing `shitpost-reactor` R2 bucket directly.
GET only to fixed public JSON endpoints; 5m named edge cache for successful
bound responses. Missing/throwing bindings retain public HTTP reads and
original cache options. No retry for upstream HTTP errors or aborted reads.
Configure in `worker/wrangler.jsonc`; deploy with native Workers Builds.

### Workers Static Assets migration

Existing Worker renamed from `travny-hub-backend` to `bartek`; same ID and Git trigger.
Frontend + backend: Worker custom domain `bartek.lol` and
`https://bartek.travny.workers.dev/`. Pages project `travny` and its account
Bulk Redirect retired. `travny.pages.dev` no longer serves the hub.

Cloudflare Builds: same trigger, root `pages`, build
`sh build.sh && sh worker/build-assets.sh`, deploy
`npm run deploy:worker`.
Watch `pages/**`; main only, Node 26, previews disabled. [Reactor](reactor/) is compiled into the Hub Worker; dependencies, tests and publisher live under `pages/reactor/`. Standalone Reactor Worker, custom domain and build trigger retired; do not recreate or redirect them.
Wrangler, Pagefind and ESLint versions: `package.json` + `package-lock.json`.
Do not deploy the base config directly; the generated config adds assets and
the compiled Pages router.

```sh
cd pages
npm ci
sh build.sh
sh worker/build-assets.sh
npm run deploy:worker -- --dry-run
node --test tests/production/worker-assets.test.mjs
```

Generated config derives bindings from `worker/wrangler.jsonc`; route
precedence from `site/_routes.json`. Preserve Pages compatibility floor
(2026-11-18, `nodejs_compat`). Wrangler compiles existing Pages Functions.
`worker/site.js` dispatches `HUB_BACKEND` locally; no binding back to itself.
Same site build, Atom IDs, Markdown variants, redirects and 404 document.
Free hostname remains a real serving endpoint, not a redirect to the paid domain.
Legacy Atom IDs stay unchanged. Public hub links use `https://bartek.lol/`.
All custom domains detached from Pages; alias DNS points to bartek.lol.
No Pages build or deployment control remains. Rollback: redeploy the last
verified Worker version; do not recreate a parallel Pages project.
