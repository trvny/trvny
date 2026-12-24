# Pet Dispatcher

[![pet-dispatcher CI](https://github.com/trvny/trvny/actions/workflows/pet-dispatcher.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/pet-dispatcher.yml) [![MCP](https://img.shields.io/badge/MCP-1C3C3C?logo=modelcontextprotocol&logoColor=white&style=flat-square)](https://modelcontextprotocol.io/) [![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org/)

> **Agent entry:** `src/index.ts` = local confined MCP worker; `control-plane/` = remote Cloudflare Queues coordinator.
> **Validate / run:** `cd mcp/pet-dispatcher && npm ci && npm run check:portable`.
> **Boundary:** workspace confinement by default; trusted host/device/LAN access requires explicit scoped authority. [Interactive bridge contract](interactive-tool-bridge.md) is authoritative.

Workspace-confined MCP worker: use a trusted development machine without exposing an unrestricted host shell.

Phases: 1 = local confined worker; 2 = replaceable remote transport (Cloudflare Queues control plane, signed task envelopes, local duplicate suppression, heartbeat/cancellation, outbound-only polling from the Legion).

Docs: [agent-dispatcher-concept.md](./agent-dispatcher-concept.md) = broader architecture; [interactive-tool-bridge.md](./interactive-tool-bridge.md) = direct ChatGPT/tool-session path intended to replace a parallel Desktop Commander connection; [plugin-roadmap.md](./plugin-roadmap.md) = maintained source of truth for the ChatGPT/Codex plugin surface and extension roadmap.

## Capabilities

- one writable session per configured repository plus explicitly configured non-Git workspaces
- independent non-local Git checkouts, private metadata outside the MXC-writable worktree
- live stale-session reaping plus safe session list/reclaim operations
- workspace-confined filesystem tools, bounded reads/listings, batched `fs.readMany`, `fs.tree`, `fs.search`
- structured host Git status/diff/add/commit/export plus one-call `git.summary`
- `workspace.exec` through Microsoft MXC / Windows ProcessContainer
- canonical host-PATH discovery for Git and sandbox commands, only the discovered tool directory added read-only
- Windows Job Object process-tree cleanup, memory/process ceilings, timeout/cancellation, bounded process output
- remote embedded free-model routing through the signed control plane and shared Kanarek Review router; local/manual mode retains the direct OpenAI-compatible backend registry plus Gemini
- brokered HTTPS with exact destination validation and MXC/WFP confinement to one ephemeral loopback proxy port
- direct sandbox sockets denied by default, including unrelated host-loopback ports
- signed remote tasks bound to one device with nonce + expiry checks
- durable local remote-task journal with fail-closed `recovery_required`
- Cloudflare Queue HTTP-pull transport with heartbeat/result callbacks and bounded idle backoff
- OS-backed singleton lease preventing multiple local Queue consumers for one remote worker identity
- Cloudflare Worker control plane backed by a SQLite Durable Object
- authenticated Streamable HTTP MCP facade at `/mcp` for remote ChatGPT/tool clients
- compact `pet_direct(target, tool, args)` calls validated against the full server-side tool schema
- auto-opened direct write/exec sessions finalized by one `session.finish` call
- structured direct results in `result.data` instead of JSON strings nested inside task JSON

## Security model

- Remote transport widens no local authority: every delegated task becomes an existing Pet Dispatcher session; provider agents see only tools allowed by the requested capability profile; unsupported high-risk profiles fail closed.
- `git_export` preserves a session commit under `refs/pet-dispatcher/<session-id>` in the configured source clone; controller-only, not exposed to provider agents. Host filesystem/Git operations and `workspace.exec` share one per-session activity lease.
- Session Git objects copied through a non-local clone path, not the source clone object database; source-side pruning cannot invalidate an active session. Non-Git workspaces use the same realpath/symlink confinement but never pretend to be repositories.
- Host commands resolve to canonical absolute paths; PATH discovery adds only the executable's canonical tool directory to the MXC read-only policy; Scoop tools grant only their versioned app root (launchers reach sibling runtime files); filesystem roots rejected. Windows: trusted host tools run with Win32k available (MXC requires it for many normal CLI executables), workspace-local executables keep Win32k denied, clipboard access and input injection remain denied. `toolRoots` = explicit pinned roots; normal PATH-visible tools need no duplication there.
- Remote envelopes and worker callbacks use an HMAC secret kept in Cloudflare secrets and the Legion environment; Cloudflare Queue bearer credentials stay local to the Legion. Neither belongs in `dispatcher.local.json`, task payloads, logs or Git.
- `restricted` direct egress stays fail-closed; remote tasks may request `none` or a configured `brokered` network profile only.
- Telegram assistant is narrower than the general control plane: brokered networking only through the fixed `github-read`, `npm-read`, `github-npm-read`, `android-read` profiles, no explicit capability expansion; `cloudflare-api` and arbitrary profile names rejected server-side. Sandbox receives only the ephemeral localhost proxy and a scrubbed environment, not host credentials or unrestricted sockets.

## Remote control plane

- Transport: Cloudflare Queues with an HTTP pull consumer; the Legion opens outbound HTTPS connections only; no public listener or router port-forward required.
- Production builds/deploys from `main` via Cloudflare Workers Builds: root `mcp/pet-dispatcher`, build `npm run control:check`, deploy `npm run control:deploy`. Deploy verifies `/health` against the exact Wrangler version ID before succeeding, so automatic Builds and the manual GitHub fallback share one rollout gate. GitHub workflow keeps the broader Linux/Windows checks; shared Worker credential sync centralized in `.github/workflows/automation-sync.yml`.
- Worker endpoints: authenticated operator delegate/status/cancel, `/v1/tool` for confined direct work, signed worker-only lease/heartbeat/result callbacks. Task state in a SQLite-backed Durable Object.
- Queue delivery at-least-once; the local journal is authoritative for duplicate suppression and never automatically replays an interrupted task.
- Phase 2 caps remote execution at 20 minutes under a minimum 30-minute Queue visibility lease; heartbeat reports liveness/cancellation but does not extend the Queue lease.
- Direct write/exec calls may auto-open a 30-minute session, return its `sessionId`, and reuse it for later calls. `session.finish` stages all session changes, commits when necessary, exports the resulting commit under `refs/pet-dispatcher/<session-id>`, and closes the session. Explicit sessions remain available; expired sessions discard their isolated scratch checkout.
- Direct tools use `network=none` by default; `workspace.exec` may request one signed configured network profile together with `network.fetch`, fixed for the session. `workspace.exec` requires `process.exec`, argv-style MXC execution, Job Object resource limits, structured bounded stdout/stderr with optional head/tail shaping.

### /mcp endpoint

- Stateless Streamable HTTP MCP endpoint. Separate OAuth resource at `/oauth/mcp` being prepared for ChatGPT/Codex; not the active plugin URL until GitHub OAuth secrets and a dedicated `OAUTH_KV` binding are configured and an end-to-end consent/token refresh flow has passed. Cutover gate: [plugin-roadmap.md](./plugin-roadmap.md#phase-4---authentication).
- Operator clients may keep `Authorization: Bearer <CONTROL_PLANE_TOKEN>`. Custom-connector UIs offering a URL but no arbitrary header: `https://<worker>/mcp/<MCP_CONNECTOR_TOKEN>` with connector auth **None**. `MCP_CONNECTOR_TOKEN` = separate secret accepted only on the MCP route, never on `/v1/*`; do not reuse `CONTROL_PLANE_TOKEN` in the URL. Invocation logs disabled so the secret path is not persisted by Worker logging.
- Tools: focused `pet_workspace_inspect`, `pet_read_files`, `pet_session_finish` facades (preferred model-facing surface) alongside `pet_meta`, `pet_delegate`, `pet_direct`, `pet_task_get`, `pet_task_cancel`. `pet_direct(target, tool, args)` remains the compatibility/fallback escape hatch and canonical low-level direct contract; the server reconstructs and validates the full discriminated tool call internally.
- `workspace.inspect` (read-heavy reconnaissance): bounded tree + optional text search + compact Git summary in one direct call; `include`, path/search limits and byte budgets keep the response small; non-Git workspaces return `git: null` instead of posing as repositories.
- State-changing filesystem/exec tools: MCP defaults `autoSession` to true when no `sessionId` supplied; the returned `sessionId` is reusable, then finalized with `session.finish`.
- Completed task payloads in structured content only; MCP text stays short. Task timestamps, heartbeat state and similar transport metadata omitted by default, available with `debug: true`. `pet_meta` = optional compact capability dashboard, not a required preflight round trip.
- Direct-call facades wait up to 40 s by default (`pet_task_get` 30 s, delegation 20 s) so one call normally returns the finished result; a still-running task answers with a hint to make one waiting `pet_task_get` call. Finished tasks with `debug: true` carry `timings` (`queuedMs` = creation to first worker lease, `runMs` = lease to result). Worker idle poll interval caps at 30 s by default (`remote.pollMaxIntervalMs`).

### Cockpit MCP App

- `initialize` advertises display title **Pet Dispatcher**, a concise description, the repository URL and the public `https://pet-dispatcher-control.travny.workers.dev/icon.png` icon.
- Self-contained **Pet Dispatcher Cockpit** MCP App at `ui://pet-dispatcher/cockpit/v1`, app-only global/sidebar and thread-panel entrypoints. Reads the same `pet_meta` source as normal chat tools, can publish a selected configured target back to model context; no second state store.
- Shows up to 20 canonical recent tasks, full results on demand, explicit cancellation requests. Selecting a configured target loads its live sessions (up to 100 displayed).
- Finishing a selected session requires a commit message, uses the existing `pet_session_finish` tool; queued actions polled by task ID, never automatically replayed. Only sessions advertised as `finishable` by the local worker expose this action (delegated, read-only, expired, recovered sessions do not). Update the local runtime for this capability; older workers safely show finish as unavailable; a stale worker disables session actions. `pet_recent_tasks` exposes the same bounded history to conversational clients.
- Icon: repo-root `assets/pet-dispatcher.svg` = maintained source; `npm run build:icon` regenerates `assets/pet-dispatcher.png` and the inlined Worker module.

### Queue pull consumer

HTTP pull must be enabled separately after the queue exists:

```powershell
npx wrangler queues consumer http add pet-dispatcher-tasks
```

- Pull client requires a Cloudflare API token scoped to Queues read+write (acknowledgements mutate queue state).
- Empty/error polls back off exponentially from `pollIntervalMs` to `pollMaxIntervalMs`; handling a task resets the interval immediately.
- Control plane caps new delegations at **500 per UTC day**. Queue API token local-only, never stored in the repository.

## Local setup

Development runs from the repository; the live remote worker is installed outside disposable checkouts:

```powershell
cd mcp/pet-dispatcher
npm ci
npm run check
npm run install:local
```

- Windows installer: immutable release under `%USERPROFILE%\.local\share\pet-dispatcher\app\releases`; live config/state/DPAPI secrets and a bare `trvny.git` mirror under the same stable root; resident `wscript` supervisor (`bin\pet-dispatcher-supervise.js`, no console window) registered for the current user at logon.
- Supervisor runs `pet-dispatcher-start-worker.ps1` (one-shot PowerShell: DPAPI secrets, then a detached Node worker), restarts the worker within ~10 s when it dies. Each worker start writes `logs\remote-<timestamp>.log` / `.err.log`; supervisor events go to `logs\supervisor-<date>.log`.
- Re-run `npm run install:local` from any clean checkout to update; `npm run install:local -- --no-startup` when startup registration is not wanted.
- Remote agent tasks refresh the configured bare mirror from its existing `origin` before opening the disposable session when `remote.syncRepositories` is enabled (default `true`). Task cannot supply or replace the remote URL; Git credential helpers and prompts remain disabled; fetch updates only heads/tags, so exported `refs/pet-dispatcher/*` survive. Failed refresh fails the task closed instead of silently running against stale code.
- Only disposable Pet session workspaces remain under `.dc\pet-dispatcher-workspace`; the live worker does not execute from `.dc\git` or any repository worktree. `toolRoots` may stay empty for normal PATH-visible host tools; add explicit roots only when pinning a tool outside PATH or deliberately granting an additional read-only tool directory.

### Model routing

- `openrouter` (legacy remote executor id): control plane's signed free-router proxy when running as the remote Legion worker. `deepseek` (explicit executor): separate signed paid-work route backed by the centralized direct DeepSeek account; Gemini Flex pre-tool fallback. Both proxies hold only `KANAREK_REVIEW_ROUTER_TOKEN`, reach Kanarek Companion through a same-account Service Binding; raw provider credentials centralized in the private `kanarek-review` Worker. Local/manual runs: direct OpenAI-compatible backend registry, optional Hugging Face/Public AI route when `HUGGINGFACE_API_KEY` present.
- Use `openrouter` for cheap reconnaissance and ordinary delegated work; `deepseek` for concrete multi-step implementation, debugging and repository work where the larger reasoning budget is worth account credits.
- DeepSeek work contract: max-effort thinking, up to 128K generated tokens per model turn, signed model-turn request bodies up to 4 MiB, each managed work request up to five minutes inside the overall task timeout. Thinking tool calls preserve `reasoning_content` across turns as its API requires. Once any managed model executes a tool call, Pet Dispatcher pins the provider identity from the router response and fails closed if a later step switches providers (avoids duplicate or divergent side effects).

### Remote polling secrets

Configure the `remote` block and set only the transport/signing secrets below. Before the one-shot worker launcher starts Node, it removes all known direct-provider credential variables inherited from the Windows logon environment; remote model credentials stay centralized behind the managed router.

```powershell
$env:PET_DISPATCHER_QUEUE_TOKEN = '<queues read+write token>'
$env:PET_DISPATCHER_SIGNING_SECRET = '<same HMAC secret as Cloudflare>'
npm run remote
```

### OAuth sign-in (/oauth/mcp)

- Reuses the existing GPTomek GitHub App already used by MechaGremlin, PKCE S256. Separate `pet-dispatcher-oauth` KV bound only to this Worker; GitHub OAuth client credentials synced from repository secrets `GREMLIN_OAUTH_CLIENT_ID` / `GREMLIN_OAUTH_CLIENT_SECRET` to Pet-specific Worker secret names. No new GitHub App needed.
- Add `https://pet-dispatcher-control.travny.workers.dev/oauth/github/callback` to the GPTomek App callback list without removing Gremlin's callback; exercise consent and token refresh before updating the ChatGPT plugin connection. Never share the OAuth KV namespace or downstream MCP grants with Gremlin.

### Control plane secrets

Create the Queue, set `CONTROL_PLANE_TOKEN` and `TASK_SIGNING_SECRET` as Worker secrets, store the private connector value as repository secret `PET_DISPATCHER_MCP_CONNECTOR_TOKEN`. `.github/scripts/sync-cloudflare-worker-secret.sh` mirrors it into Worker secret `MCP_CONNECTOR_TOKEN`. Botek binds to the named `TelegramAssistantEntrypoint` through a same-account Cloudflare Service Binding; that RPC surface cannot access direct tools. `npm run control:check` validates the Worker bundle without deploying.
