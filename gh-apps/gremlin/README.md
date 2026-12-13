# Gremlin

[![GitHub Apps CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** `src/entry.ts` wraps MCP in OAuth; `src/index.ts` reuses the guarded companion runtime and serves legacy GPT Actions. Do not deploy `src/index.ts` as the production MCP entry.
> **Validate:** `cd gh-apps/gremlin && npm ci && npm run check`.
> **Boundary:** Guarded mutations only. Shared transport and replay contract:
> [GPTomek reference](../gptomek/docs/REFERENCE.md).

`gremlin` is the guarded operator surface for GitHub, Cloudflare, maintenance,
workflow, coding, release, and policy automation: the Custom GPT actions
(`/gpt-actions/**`), the specialist MCP (`/mcp`), and the specialist routes.

The Worker is intentionally thin. `src/index.ts` imports the full action runtime
from `kanarek-companion/runtime` (`../kanarek-companion/src/runtime.ts`), adds
its own `/health`, and returns 404 for Kanarek-only ingress (GitHub webhook,
GPTomek wake, private review router). This keeps one source of truth for
operator policy instead of cloning it into two Workers.

`src/mcp-runtime.ts` owns the MCP operator/specialist selection, surface
composition and initialization guidance. `src/operator-mcp-surface.ts` owns
OpenAPI-to-MCP conversion. Automation provides reusable protocol, specialist
surface builders and guarded Action handlers.

### Skills over MCP

Canonical source: `plugin/skills/gremlin/`. `../core/build-mcp-skills.mjs`: exact bytes and SHA-256 manifests; no runtime GitHub fetch. `skills/list`, `skills/get`, `resources/read` behind existing OAuth/operator authorization. `?skills=0` (or `false`/`off`/`no`) on the MCP URL hides the extension and `skills/*`; resources, dashboard and `gremlin_skill` stay. Default on. Hosts without native support: `gremlin_skill` (omit URI for compact catalog; read `skill://gremlin/SKILL.md`). References on demand. Plugin remains an optional compatibility adapter.

### MCP OAuth 2.1 cutover

The production entry (`src/entry.ts`) wraps the existing guarded runtime with
`@cloudflare/workers-oauth-provider`. Its OAuth resource is
`https://gremlin.travny.workers.dev/mcp`. ChatGPT connects with PKCE, resource-bound
tokens and an explicit per-client consent page. GitHub authenticates the operator;
only the GitHub account `trvny` (ID `120686325`) may receive a grant.
Every operator request, here and on `automation`, additionally requires a user
token issued by the GPTomek GitHub App (App ID `4524407`): classic OAuth tokens,
personal access tokens and tokens of other apps get
`github_token_app_not_allowed`. The grant callback does not run that second
check, so a wrong OAuth client signs in and then fails on the first tool call.
The token and any refresh token stay encrypted in OAuth KV grant props. Existing
Action authorization is re-run using that user token for every MCP request.
GitHub App upstream token rotations are serialized per grant by
`GremlinGithubRefreshCoordinator` (a Gremlin-owned SQLite Durable Object).
Its short-lived rotation receipts prevent concurrent MCP refresh attempts from
reusing a single-use GitHub refresh token. Receipts are AES-GCM encrypted using
an HKDF-derived key; OAuth KV grants remain the canonical credential store.
A crash precisely between GitHub token rotation and the durable receipt write
cannot be made atomic across providers; the operator must reauthorize if that
rare failure occurs. The old GPT Actions route remains untouched.

Deployment prerequisites:

1. `OAUTH_KV`: dedicated `gremlin-oauth` KV namespace, defined in `wrangler.jsonc`.
   `GREMLIN_OAUTH_REFRESH` is a local Durable Object binding with a migration.
2. `GREMLIN_OAUTH_CLIENT_ID` and `GREMLIN_OAUTH_CLIENT_SECRET`: secret Worker bindings.
   Use the existing GPTomek GitHub App's OAuth client ID and client secret only
   after checking its authorization settings and scopes. Never confuse App ID
   with OAuth client ID.
3. Register `https://gremlin.travny.workers.dev/oauth/github/callback`
   as an allowed callback on that GitHub App.
4. Run `npm ci && npm run check` before promoting the Worker; inspect
   `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`,
   and the unauthenticated `/mcp` challenge. Complete the browser sign-in.
5. Verify `tools/list` returns 22 distinct tools, test a read and a guarded
   reversible write, and exercise token refresh/revocation and unauthorized login.
   Do not retire the original GPT before these checks pass.

The legacy Gremlin GPT Actions remain on kanarek-companion. The standalone Gremlin
Worker excludes the unrelated Engram bridge; the private Anchor Action remains
on its separately authenticated Anchor OAuth boundary.

### Migration status

The standalone `gremlin` Worker is deployed and owns the public Gremlin
origin. Its MCP exposes 18 guarded operators, three Feedseek specialists and one skill fallback. The retired Engram bridge was for a different provider than the
user's getengram.app account. Its portable plugin source now targets
`https://gremlin.travny.workers.dev/mcp`.

The built-in ChatGPT migration created the private successor plugin. The
existing plugin was updated in place in October 2026 (release `0.31.6` before
retiring the unrelated Engram bridge) with
the canonical Gremlin skill and standalone MCP configuration. The legacy Custom
GPT is read-only and remains a behavioral fallback until parity is verified; its
existing Actions may continue to use the old companion origin.

Remaining cutover work:

1. Verify the updated private plugin in a fresh ChatGPT session: authenticate
   the standalone Gremlin MCP, confirm the 22-tool live surface, and run parity
   tests against the legacy GPT.
2. The existing private MechaGremlin `0.31.10` deliberately does **not** bundle
   Anchor as an app dependency. Anchor remains separately accessible in ChatGPT
   with its own OAuth; Gremlin workflows do not require calling another plugin.
3. Remove the Gremlin surface from `kanarek-companion` and move Gremlin-only
   modules into this package. Keep the shared replay/checkpoint stores and the
   GPTomek signer RPC only where they remain deliberate cross-service
   dependencies.
4. Point Botek's specialist binding at Gremlin once its entrypoint moves here.
   tg-assistant's `KANAREK_COMPANION` binding only uses the review router and
   stays.


## MechaGremlin plugin

`plugin/` is the maintained plugin-side migration source for MechaGremlin. It
belongs here because Gremlin owns the user-facing guarded operator
surface. The package may still point at a shared public MCP transport while the
runtime implementation remains imported from `kanarek-companion`; transport
location does not change subsystem ownership.

The migrated private plugin remains the user-facing successor. Keep it private
until the MCP and migrated skill pass the acceptance gates in
`MIGRATION.md` (repository-only; not bundled with the runtime skill).

## Boundary

Gremlin owns semantic operator decisions and guarded high-level actions. It does
not own Kanarek status-comment/quip behavior, Kanarek Review provider routing,
or GPTomek's control-mailbox transport.

The main operator families live in the shared package
(`../kanarek-companion/src/operator/`, `investigation/`; gateway in `gptomek/`):

- `operator-actions.ts`: PR inspection/finalization and composed GitHub reads.
- `autopilot*.ts`: resumable orchestration and operation checkpoints.
- `policy*.ts`: repository policy loading, enforcement, merge/release gates.
- `change-actions.ts`, `code-*.ts`, `*investigation*.ts`,
  `dependency-graph.ts`, `test-discovery.ts`: coding/investigation helpers.
- `maintenance*.ts`, `workflow*.ts`, `issue-actions.ts`,
  `lifecycle-actions.ts`: repository/account maintenance.
- `release*.ts`, `zip-entry.ts`: guarded release pipeline.
- `cloudflare-actions.ts`: guarded Cloudflare inventory, inspection, and narrow
  mutations.
- `github-gateway.ts`: scoped low-level GitHub transport shared by guarded actions.
- `runtime-openapi.ts`: final curated action surface exposed to clients.

See
[`../kanarek-companion/docs/architecture.md`](../kanarek-companion/docs/architecture.md)
for the composition map and
[`../kanarek-companion/docs/state-and-safety.md`](../kanarek-companion/docs/state-and-safety.md)
for mutation/replay invariants.

## Mutation model

Prefer the guarded high-level operation for the job. Raw mutation families are
intentionally restricted so callers cannot bypass stale-state checks or policy.

Important patterns include:

- expected head/base/version identifiers before ref-changing or release actions;
- protected branches and explicit branch-delete guards;
- final PR re-inspection before merge/finalization;
- policy-enforced maintenance budgets;
- resumable `operationId` checkpoints with input hashing, leases, and stored
  results;
- fail-closed `uncertain` outcomes when a remote side effect may have happened
  but cannot be proven;
- bounded batch/orchestration surfaces rather than arbitrary admin proxies.

GPTomek remains the identity for bot-authored routine writes. Pull requests are
opened as `trvny` where required so external automatic review still triggers.

## Cloudflare operator

The Gremlin action surface can inspect Workers, Pages projects, zones,
deployments, routes, DNS, and Worker observability.

Cloudflare mutations are deliberately narrow. Existing-version rollback,
workers.dev state, and updates to existing routes or DNS records require fresh
expected IDs/state/snapshot hashes so stale reads fail closed. Worker secret
values and Pages build variables are never returned.

## Authentication and deployment

`gremlin` has:

- `workers_dev: true` (public origin for the GPT and MCP; preview URLs disabled)
- `CF_VERSION_METADATA`
- remote `OPERATOR_CHECKPOINTS` and `ANCHOR_MUTATION_REPLAYS` Durable Object
  bindings whose classes are hosted by `kanarek-companion`, so GPTomek and
  Gremlin share one checkpoint/replay store
- GPTomek App/installation and Anchor folder metadata in `wrangler.jsonc`
- `GPTOMEK_SIGNER` service binding to `kanarek-companion`'s
  `GptomekSignerEntrypoint`: GPTomek App JWTs are signed there, so the GPTomek
  PEM lives only in `kanarek-companion`. A local `GPTOMEK_PRIVATE_KEY` would
  take precedence.

Code deploys via Workers Builds on pushes to `main` that touch
`gh-apps/gremlin/**`, `gh-apps/kanarek-companion/src/**` or `gh-apps/core/**` (build
`npm run check`, deploy `npx wrangler deploy`). Secrets: run the
`Sync Worker credentials` workflow (`automation-sync.yml`) with target
`gremlin`. It copies `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and, when
present as repository secrets, `ENGRAM_API_KEY` and `CONTEXT7_API_KEY`, then
checks `/health`. Only a missing `ENGRAM_API_KEY` raises a warning;
`CONTEXT7_API_KEY` is skipped silently. The sync never deletes Worker secrets.

The operator implementation uses GitHub OAuth/App identity according to the
specific operation. Do not replace the guarded route with a generic unrestricted
GitHub or Cloudflare proxy.

From this directory:

```sh
npm run check
npm run deploy
```

Workers Builds should use `gh-apps/gremlin` as the root directory.
