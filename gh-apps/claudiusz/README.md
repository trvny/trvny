# Claudiusz MCP

[![GitHub Apps CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/) [![MCP](https://img.shields.io/badge/MCP-1C3C3C?logo=protocol&logoColor=white&style=flat-square)](https://modelcontextprotocol.io/)

> **Agent entry:** `src/` MCP OAuth + GitHub App; Manufact is host adapter for same bundle.
> **Validate:** `cd gh-apps/claudiusz && npm ci && npm run check`.
> **Boundary:** GitHub identity `claudiusz69[bot]`; secrets in runtime; Workers and Manufact use same App installation.

Remote MCP server acting on GitHub as [`claudiusz69[bot]`](https://github.com/apps/claudiusz69); Claude's comments, reactions, reviews carry bot identity instead of `trvny`.

GitHub App identity runtime-independent: App JWT signing uses `CLAUDIUSZ_APP_ID` plus `GH_APP_PRIVATE_KEY`. Cloudflare Worker and Manufact runtime act as same `claudiusz69[bot]` installation.

## Tools

`whoami`, `comment`, `edit_comment`, `react` (issue, issue/review comment, any GraphQL node), `reply_review_comment`, `review`, `resolve_thread`, `discussion_comment`, `skill`.

Descriptions and schemas minimal: load into every session. Workflow and conventions in skill, loaded on demand.

## Skills over MCP

`skills/claudiusz/SKILL.md` (`skill://claudiusz/SKILL.md`): review-thread loop (reply, 👍, resolve), identity split, text/PR style, merge gate. Served via [SEP-2640](https://modelcontextprotocol.io/extensions/skills/overview) through shared `../core/mcp-skills.ts`: `skills/list`, `skills/get`, `resources/read`; `server/discover` and `initialize` advertise extension plus short `instructions`. Hosts without native skills: `skill` tool (no `uri` = catalog).

`?skills=0` (or `false`/`off`/`no`) on connector URL, e.g. `https://claudiusz-mcp.travny.workers.dev/mcp?skills=0`, hides extension and `skills/*`; resources and `skill` tool stay. Default on. OAuth accepts URL with query options as `resource`.

## Protocol

Dual-era via `../core/mcp-modern.ts`: 2026-07-28 requests (per-request `_meta`, `Mcp-Method`/`Mcp-Name` validated, `resultType` on results, no batches) and legacy `initialize` sessions (2025-11-25, 2025-06-18, 2025-03-26), chosen per request.

`npm run build:skills` (also pretest, pretypecheck, Wrangler build command) generates `.cache/mcp-skills.ts` with SHA-256 digests and sizes. Edit only Markdown; any change revokes host approval of manifest.

Every posted body (comment, edit, review reply, review, discussion comment) gets Claude badge on top (`src/badge.ts`). Skipped when body already carries `<!-- claude-badge -->` (e.g. cloud session's Claude Code badge); `<!-- no-badge -->` posts without one.

Installations resolved per owner, limited to `ALLOWED_OWNERS` (`trvny,travnie`). Install app only on repositories it should touch.

## Secrets

- `CLAUDIUSZ_MCP_TOKEN` — OAuth access code typed once on authorize page, HMAC key for client IDs, codes, tokens (both runtimes, tokens interchangeable). Also accepted directly as Bearer, and as legacy URL path. Rotating revokes every issued token.
- `GH_APP_PRIVATE_KEY` — app private key, PEM as downloaded (PKCS#1 or PKCS#8).

## App permissions

Issues, Pull requests, Discussions: read and write.

## Icon

GitHub App avatar advertised directly and through same-origin `GET /icon.png` fallback. `GET /favicon.ico` alias. Server metadata, modern MCP `_meta["io.modelcontextprotocol/serverInfo"]`, each tool reference same icon set so clients use whichever surface they support.

## Cloudflare fallback

Worker: `claudiusz-mcp` (workers.dev).

Connector: `https://claudiusz-mcp.travny.workers.dev/mcp` — MCP OAuth (`src/oauth.ts`): discovery, dynamic client registration, Authorization Code + PKCE, 1 h access / 30 d refresh tokens. Authorize page asks once for `CLAUDIUSZ_MCP_TOKEN`; never reaches client, URL stays token-free, can ship in plugin `.mcp.json` files.

Stateless on purpose (isolates aren't sticky): form nonce and authorization code are signed, expiring values. Code replayable until expires (5 min), but only together with PKCE verifier.

Legacy: `https://claudiusz-mcp.travny.workers.dev/<CLAUDIUSZ_MCP_TOKEN>` still works. Remove path once no connector uses it.

Workers Builds deploys on pushes to `main` touching this directory or `gh-apps/core/**` (`npm run check`, then `npm run deploy`).

Manual: `npm run deploy`, or upload bundle through Cloudflare API (multipart `PUT /workers/scripts/claudiusz-mcp`) with `keep_bindings: ["secret_text"]` in metadata so secrets survive.

## Manufact runtime

Manufact hosts same Wrangler-built Worker bundle behind thin Node HTTP adapter. No GitHub/MCP tool logic duplicated. Build context includes `kanarek-companion` because Claudiusz reuses canonical GitHub App JWT helper.

Hosted adapter adds standard MCP OAuth discovery, dynamic client registration, Authorization Code + PKCE, short-lived access tokens, refresh tokens. Authorization page asks owner for existing `CLAUDIUSZ_MCP_TOKEN`; token never sent to MCP client. Direct `Authorization: Bearer <CLAUDIUSZ_MCP_TOKEN>` remains accepted for CLI and break-glass access.

- Root directory: `gh-apps`
- Dockerfile: `claudiusz/Dockerfile.manufact`
- Port: `3000`
- Region: `AUTO` on free plan
- Variables: `CLAUDIUSZ_APP_ID=4454097`, `ALLOWED_OWNERS=trvny,travnie`
- Secrets: `CLAUDIUSZ_MCP_TOKEN`, `GH_APP_PRIVATE_KEY`

Keep Worker available as fallback until Manufact deployment passes `whoami` and safe GitHub write/read-back smoke test.
