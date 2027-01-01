# status-mcp

[![MCP](https://img.shields.io/badge/MCP-1C3C3C?logo=modelcontextprotocol&logoColor=white&style=flat-square)](https://modelcontextprotocol.io/) [![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** `src/index.ts` exposes one `status` MCP tool for TVPI, Feedseek, weather, Kanarek, Autka.
> **Validate / run:** `cd mcp/status-mcp && npm ci && npm run check`.
> **Boundary:** `STATUS_MCP_TOKEN` required on public POST endpoints; service bindings need no per-service token; `src/icon.ts` generated.

[![status-mcp](https://github.com/trvny/trvny/actions/workflows/status-mcp-ci.yml/badge.svg)](https://github.com/trvny/trvny/actions/workflows/status-mcp-ci.yml)

One [MCP](https://modelcontextprotocol.io) server, one health tool: health-checks all TRAVNY ecosystem projects in a single call. Cloudflare Worker on the free tier.

## Why one server, one tool

`tvpi`, **Feedseek**, `weather`, `kanarek`, `autka` each have a health surface. One connector, one `status` tool fanning out to all services in parallel, compact roll-up: the morning check.

## The tool

### `status`

| arg | type | default | meaning |
| --- | --- | --- | --- |
| `project` | string | none | scope to one; omit for all services |
| `deep` | boolean | `false` | longer-cached sweep (5 min instead of 1) with per-channel lines |
| `detail` | boolean | `false` | include bounded per-service diagnostics |

`project` accepts `tvpi`, `feeds`, `weather`, `autka`, `kanarek`; `feeds` = compatibility key for **Feedseek**.

- **tvpi** - `/playlist.m3u` must answer; master playlist (`/<slug>.m3u8`) must come from the relay (`X-Source: relay`). All nine channels probed every time (a stale id or CDN move breaks one channel while the relay stays up); the headline names the ones down. Any failure (500, 503, timeout, missing header) reads as down; cause not diagnosed. CI badge not passing = degraded.
- **Feedseek** (`feeds`) - pipeline pass/fail from the `update-feeds.yml` badge SVG in `trvny/feedseek`; published Pages catalog, generated index metadata (6h freshness threshold for 3h pipeline), bound proxy health. No Git contents API.
- **Kanarek** - bound `/health`, Android and Worker CI. Device state not checked.
- **weather** - `/healthz` freshness, live source coverage, IMGW warning freshness, forecast cycle state, entry count.
- **autka** - backend `/health`, `/offers` count, `/sources`, `android-ci.yml` badge.

## Deploy

Production deploys from `trvny/trvny` via Cloudflare Workers Builds, rooted at `mcp/status-mcp`, watching `main`. `.github/workflows/status-mcp-ci.yml` only validates changes. Manual: `npm install && npx wrangler deploy` from this folder.

## Skills over MCP

Canonical `plugin/skills/trvny-service-health/SKILL.md` (Morning Check); shared builder and adapter in `gh-apps/core/`. Authenticated `server/discover`, `skills/list`, `skills/get`, `resources/read`; legacy `status_skill` fallback. `?skills=0` (or `false`/`off`/`no`) on the MCP URL hides the extension and `skills/*`; resources, dashboard and `status_skill` stay. Default on; native host support varies. `status` remains one operational call: default summary only, `detail: true` for diagnostics. No runtime source fetch.

## Discovery

Public metadata: [ai-catalog.json](https://status-mcp.travny.workers.dev/.well-known/ai-catalog.json), [MCP card](https://status-mcp.travny.workers.dev/mcp/server-card), [OpenAPI](https://status-mcp.travny.workers.dev/openapi.json) on the Worker address. Use `POST /mcp` with `Authorization: Bearer <token>`. No secrets in catalog URLs.

## Authentication

RPC requires a shared secret; until it exists every `POST` is rejected `401` - deliberate: the endpoint is reachable from the open internet and drives the other Workers through service bindings, so it fails closed rather than open.

Generate a **URL-safe** token (must survive as a path segment: no `/` or `+`):

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

Store as Worker secret `STATUS_MCP_TOKEN`: `npx wrangler secret put STATUS_MCP_TOKEN`, or the dashboard under **Workers & Pages → status-mcp → Settings → Variables and Secrets**.

## Calling it

Token in the URL path:

```text
https://status-mcp.<subdomain>.workers.dev/<token>
```

That is the form for a custom connector in Claude (the connector form offers a URL and OAuth, no place for a header). A bearer header also works and is nicer by hand:

```bash
curl -X POST https://status-mcp.<subdomain>.workers.dev/ \
  -H "Authorization: Bearer $STATUS_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

A token in a URL usually lands in logs; the only log that would see this one is this Worker's own, and `invocation_logs` is off in `wrangler.jsonc`. Nothing links here and the request is made server-side, so there is no referrer to leak either.

`GET` stays unauthenticated, returns a one-line banner, touches no service binding; leaving it open keeps the CORS preflight working - a client cannot present a token on a preflight.

## The connector icon

A client draws the connector from `serverInfo` in the `initialize` reply - nothing else. It never looks for a favicon on this host, so a server sending only a name and version gets a letter avatar.

`src/icon.ts` is **generated**, not hand-written: repo-root `assets/status-mcp.svg`, rasterized to a 512×512 indexed PNG and base64-encoded. Edit the SVG, then `npm run build:icon` - never the module.

The script refuses to write an icon whose circle has lost the `#FFFDF8` fill: capping the palette at eight colours drops the cream outright and the served icon silently stops matching its source. Palette mode stays on, the colour count stays uncapped.

It needs `sharp`, deliberately **not** a declared dependency: a native package wanted maybe once a year should not be installed by every `npm ci` and every deploy. It comes in transitively with wrangler; if that ever stops, the script says which command to run.

The Worker answers `GET /icon.png` from that constant. A static-assets binding would be the obvious way to serve a file and does not work here: adding `"assets"` to `wrangler.jsonc` makes every authenticated request fail, in both the bearer-header and token-in-path forms (measured 2026-08-28). Inlining keeps the gate intact; `GET` is unauthenticated and reaches no service binding, so `https://status-mcp.<subdomain>.workers.dev/icon.png` needs no token - which it must not, because claude.ai fetches it anonymously.

## Keeping it correct

`TVPI_SLUGS` must track tvpi's `CHANNELS`. Project URLs / workflow names are constants at the top of each section in `src/index.ts`.
