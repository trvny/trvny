# Gremlin

[![GitHub Apps CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** `src/entry.ts` wraps MCP in OAuth; `src/index.ts` reuses guarded companion runtime and serves legacy GPT Actions. Do not deploy `src/index.ts` as production MCP entry.
> **Validate:** `cd gh-apps/gremlin && npm ci && npm run check`.
> **Boundary:** Guarded mutations only. Shared transport and replay contract: [GPTomek reference](../gptomek/docs/REFERENCE.md).

Guarded operator surface for GitHub, Cloudflare, maintenance, workflow, coding, release, policy automation: Custom GPT actions (`/gpt-actions/**`), specialist MCP (`/mcp`), specialist routes.

Worker intentionally thin. `src/index.ts` imports full action runtime from `kanarek-companion/runtime` (`../kanarek-companion/src/runtime.ts`), adds own `/health`, returns 404 for Kanarek-only ingress (GitHub webhook, GPTomek wake, private review router). One source of truth for operator policy instead of cloning into two Workers.

`src/mcp-runtime.ts` owns MCP operator/specialist selection, surface composition, initialization guidance. `src/operator-mcp-surface.ts` owns OpenAPI-to-MCP conversion. Automation provides reusable protocol, specialist surface builders, guarded Action handlers.

### Skills over MCP

Canonical source: `plugin/skills/gremlin/`. `../core/build-mcp-skills.mjs`: exact bytes and SHA-256 manifests; no runtime GitHub fetch. `skills/list`, `skills/get`, `resources/read` behind existing OAuth/operator authorization. `?skills=0` (or `false`/`off`/`no`) on MCP URL hides extension and `skills/*`; resources, dashboard, `gremlin_skill` stay. Default on. Hosts without native support: `gremlin_skill` (omit URI for compact catalog; read `skill://gremlin/SKILL.md`). References on demand. Plugin remains optional compatibility adapter.

### MCP OAuth 2.1 cutover

Production entry (`src/entry.ts`) wraps existing guarded runtime with `@cloudflare/workers-oauth-provider`. OAuth resource: `https://gremlin.travny.workers.dev/mcp`. ChatGPT connects with PKCE, resource-bound tokens, explicit per-client consent page. GitHub authenticates operator; only GitHub account `trvny` (ID `120686325`) may receive grant. Every operator request (here and on `automation`) additionally requires user token issued by GPTomek GitHub App (App ID `4524407`): classic OAuth tokens, personal access tokens, tokens of other apps get `github_token_app_not_allowed`. Grant callback does not run second check; wrong OAuth client signs in then fails on first tool call. Token and refresh token encrypted in OAuth KV grant props. Existing Action authorization re-run using user token for every MCP request. GitHub App upstream token rotations serialized per grant by `GremlinGithubRefreshCoordinator` (Gremlin-owned SQLite Durable Object). Short-lived rotation receipts prevent concurrent MCP refresh attempts from reusing single-use GitHub refresh token. Receipts AES-GCM encrypted using HKDF-derived key; OAuth KV grants remain canonical credential store. Crash precisely between GitHub token rotation and durable receipt write cannot be made atomic across providers; operator must reauthorize if rare failure occurs. Old GPT Actions route untouched.

Deployment prerequisites:

1. `OAUTH_KV`: dedicated `gremlin-oauth` KV namespace, defined in `wrangler.jsonc`. `GREMLIN_OAUTH_REFRESH` = local Durable Object binding with migration.
2. `GREMLIN_OAUTH_CLIENT_ID` and `GREMLIN_OAUTH_CLIENT_SECRET`: secret Worker bindings. Use existing GPTomek GitHub App's OAuth client ID and client secret only after checking authorization settings and scopes. Never confuse App ID with OAuth client ID.
3. Register `https://gremlin.travny.workers.dev/oauth/github/callback` as allowed callback on that GitHub App.
4. Run `npm ci && npm run check` before promoting Worker; inspect `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, unauthenticated `/mcp` challenge. Complete browser sign-in.
5. Verify `tools/list` returns 23 distinct tools, test read and guarded reversible write, exercise token refresh/revocation and unauthorized login. Do not retire original GPT before these checks pass.

Legacy Gremlin GPT Actions remain on kanarek-companion. Standalone Gremlin Worker excludes unrelated Engram bridge; private Anchor Action remains on separately authenticated Anchor OAuth boundary.

### Migration status

Standalone `gremlin` Worker deployed, owns public Gremlin origin. MCP exposes 18 guarded operators, three Feedseek specialists, one skill fallback, `gremlin_dashboard_open`. Portable plugin source targets `https://gremlin.travny.workers.dev/mcp`.

Built-in ChatGPT migration created private successor plugin. Existing plugin carries canonical Gremlin skill and standalone MCP configuration. Legacy Custom GPT read-only, behavioral fallback until parity verified; existing Actions may continue using old companion origin.

Remaining cutover work:

1. Verify updated private plugin in fresh ChatGPT session: authenticate standalone Gremlin MCP, confirm 23-tool live surface, run parity tests against legacy GPT.
2. Existing private MechaGremlin `0.31.10` deliberately does **not** bundle Anchor as app dependency. Anchor separately accessible in ChatGPT with own OAuth; Gremlin workflows do not require calling another plugin.
3. Remove Gremlin surface from `kanarek-companion`, move Gremlin-only modules into this package. Keep shared replay/checkpoint stores and GPTomek signer RPC only where deliberate cross-service dependencies.
4. Point Botek's specialist binding at Gremlin once its entrypoint moves here. tg-assistant's `KANAREK_COMPANION` binding only uses review router and stays.

## MechaGremlin plugin

`plugin/` = maintained plugin-side migration source for MechaGremlin. Belongs here because Gremlin owns user-facing guarded operator surface. Package may still point at shared public MCP transport while runtime implementation imported from `kanarek-companion`; transport location does not change subsystem ownership.

Migrated private plugin = user-facing successor. Keep private until MCP and migrated skill pass acceptance gates in `MIGRATION.md` (repository-only; not bundled with runtime skill).

## Boundary

Gremlin owns semantic operator decisions and guarded high-level actions. Does not own Kanarek status-comment/quip behavior, Kanarek Review provider routing, GPTomek control-mailbox transport.

Main operator families in shared package (`../kanarek-companion/src/operator/`, `investigation/`; gateway in `gptomek/`):

- `operator-actions.ts`: PR inspection/finalization, composed GitHub reads.
- `autopilot*.ts`: resumable orchestration, operation checkpoints.
- `policy*.ts`: repository policy loading, enforcement, merge/release gates.
- `change-actions.ts`, `code-*.ts`, `*investigation*.ts`, `dependency-graph.ts`, `test-discovery.ts`: coding/investigation helpers.
- `maintenance*.ts`, `workflow*.ts`, `issue-actions.ts`, `lifecycle-actions.ts`: repository/account maintenance.
- `release*.ts`, `zip-entry.ts`: guarded release pipeline.
- `cloudflare-actions.ts`: guarded Cloudflare inventory, inspection, narrow mutations.
- `github-gateway.ts`: scoped low-level GitHub transport shared by guarded actions.
- `runtime-openapi.ts`: final curated action surface exposed to clients.

Composition map: [`../kanarek-companion/docs/architecture.md`](../kanarek-companion/docs/architecture.md). Mutation/replay invariants: [`../kanarek-companion/docs/state-and-safety.md`](../kanarek-companion/docs/state-and-safety.md).

## Mutation model

Prefer guarded high-level operation. Raw mutation families intentionally restricted so callers cannot bypass stale-state checks or policy.

Patterns:

- expected head/base/version identifiers before ref-changing or release actions;
- protected branches and explicit branch-delete guards;
- final PR re-inspection before merge/finalization;
- policy-enforced maintenance budgets;
- resumable `operationId` checkpoints with input hashing, leases, stored results;
- fail-closed `uncertain` outcomes when remote side effect may have happened but cannot be proven;
- bounded batch/orchestration surfaces rather than arbitrary admin proxies.

GPTomek remains identity for bot-authored routine writes. Pull requests opened as `trvny` where required so external automatic review triggers.

## Cloudflare operator

Gremlin action surface inspects Workers, Pages projects, zones, deployments, routes, DNS, Worker observability.

Cloudflare mutations deliberately narrow. Existing-version rollback, workers.dev state, updates to existing routes or DNS records require fresh expected IDs/state/snapshot hashes; stale reads fail closed. Worker secret values and Pages build variables never returned.

## Authentication and deployment

`gremlin` has:

- `workers_dev: true` (public origin for GPT and MCP; preview URLs disabled)
- `CF_VERSION_METADATA`
- remote `OPERATOR_CHECKPOINTS` and `ANCHOR_MUTATION_REPLAYS` Durable Object bindings whose classes hosted by `kanarek-companion`; GPTomek and Gremlin share one checkpoint/replay store
- GPTomek App/installation and Anchor folder metadata in `wrangler.jsonc`
- `GPTOMEK_SIGNER` service binding to `kanarek-companion`'s `GptomekSignerEntrypoint`: GPTomek App JWTs signed there, GPTomek PEM lives only in `kanarek-companion`. Local `GPTOMEK_PRIVATE_KEY` would take precedence.

Code deploys via Workers Builds on pushes to `main` touching `gh-apps/gremlin/**`, `gh-apps/kanarek-companion/src/**` or `gh-apps/core/**` (build `npm run check`, deploy `npx wrangler deploy`). Secrets: run `Sync Worker credentials` workflow (`automation-sync.yml`) with target `gremlin`. Copies `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and when present as repository secrets, `ENGRAM_API_KEY` and `CONTEXT7_API_KEY`, then checks `/health`. Only missing `ENGRAM_API_KEY` raises warning; `CONTEXT7_API_KEY` skipped silently. Sync never deletes Worker secrets.

Operator implementation uses GitHub OAuth/App identity according to specific operation. Do not replace guarded route with generic unrestricted GitHub or Cloudflare proxy.

From `gh-apps/gremlin`:

```sh
npm run check
npm run deploy
```

Workers Builds root directory: `gh-apps/gremlin`.
