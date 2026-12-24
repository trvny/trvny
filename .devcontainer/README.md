# Codespaces AI Devbox

Reusable, on-demand development machine.

- CI, builds, schedules, repeatable automation: GitHub Actions remain the default.
- Devbox: interactive work, agent sessions, browser investigations, tasks needing a persistent shell.

## Launch

1. Open `trvny/trvny` on GitHub: **Code → Codespaces → Create codespace** (default branch `main`).
2. Select **4 cores / 8 GB**; switch to **8 cores / 16 GB** only for heavy builds.
3. Wait for `postCreateCommand` to finish, then `devbox doctor` in the terminal.

- Heavy optional installers run after container creation, individually. Optional-tool failure stays visible in setup output and `devbox doctor`, but does not force the whole Codespace into recovery mode. Retry: `devbox install <profile>`; manual failed installs return nonzero.
- Universal Linux image supplies Bash, Git, GitHub CLI, Python, Node, Java, Maven, Gradle and other common runtimes. Setup adds uv, Antigravity CLI (`agy`), Copilot CLI, Hermes CLI, Playwright Chromium, official uBlock Origin Lite, yt-dlp, ffmpeg.
- Hermes installer skips separate browser download to avoid duplication.
- Core utilities: 7-Zip (`7z`), `jq`, `rg`, `fd` (from Debian's `fdfind`), `tree`, `file`, `bc`, ImageMagick, ShellCheck.
- Copilot, Playwright and Playwright CLI versions pinned in the sole npm manifest `.devcontainer/tools/package.json`; transitive packages resolved in the user-local install.
- Vendor install scripts for uv, Antigravity and Hermes track upstream releases; fully downloaded before execution, not checksum pinning.

```bash
devbox clone trvny/feedseek
devbox clone travnie/aistee
devbox browser https://example.com /tmp/example.png
devbox install browser
devbox install hermes
```

Other repositories clone into `~/workspaces/<owner>/<repo>`; `devbox clone` accepts `trvny/*` and `travnie/*` only. Their own instructions and build requirements still apply. Devbox copies no project-specific scripts and creates no duplicate CI.

### Repairing a recovery-mode Codespace

Likely GitHub's **recovery container** (a devcontainer lifecycle command failed) when: GPTomek `inspect` shows `os=alpine`, or `devbox doctor` lacks Node/Java/apt despite the Universal Ubuntu image.

- Do not install tools into Alpine.
- First update the persistent `/workspaces/trvny` checkout to the corrected `main` `.devcontainer/` files **without overwriting uncommitted changes**; then **Codespaces: Rebuild Container**.
- GitHub CLI equivalent: `gh codespace rebuild -c <CODESPACE_NAME>`; full rebuild only a later fallback.
- Rebuild uses the configuration in the existing workspace, not an automatic checkout of newly merged `main`.

Critical `onCreateCommand` only creates a local bin directory; optional package installers isolated in `postCreateCommand`, each failure surfaced as a repairable warning. Recovery mode does not confirm which particular installer failed.

## GPTomek remote power and diagnostics

Control path: **GPTomek Issue #203 -> GPTomek Worker's checkpointed `operator_action` -> `repository_dispatch` -> GitHub Actions `.github/workflows/devbox-control.yml` -> personal Codespaces API**. No persistent remote-control daemon or second Cloudflare Worker. Action runs on GitHub's infrastructure even if Legion and Codespaces are both switched off. User-level API adapter: `.devcontainer/codespaces_control.py`.

**One-time account setup required:** GPTomek installation token can dispatch repository events but **cannot create a personal Codespace**. Workflow on default branch `main`. Create a short-lived fine-grained GitHub PAT:

- Owned by **trvny**, limited to **trvny/trvny**: repository `Codespaces: Read and write`, `Codespaces lifecycle admin: Read and write`, `Codespaces metadata: Read` as required by the relevant API endpoints.
- Store solely as Actions repository secret `DEVBOX_CODESPACES_TOKEN`. Do not paste it in this chat, an Issue, an agent config, a PR, or Cloudflare; no access to organizational repos.
- Set a spending budget/usage cap in GitHub Billing before creating machines.
- If GitHub's fine-grained permissions differ for the SSH CLI, keep lifecycle control working and verify SSH diagnostics separately rather than granting broad permissions blindly.

Until secret `DEVBOX_CODESPACES_TOKEN` is configured, GPTomek **cannot launch Devbox**. Repo creates no secrets or codespaces by itself.

Dispatch from Issue #203: fresh comment consisting entirely of this fenced JSON block, unique `id` per new operation:

````markdown
```gptomek
{
  "id": "devbox-ensure-unique-id",
  "op": "operator_action",
  "repository": "trvny/trvny",
  "method": "POST",
  "path": "/repos/trvny/trvny/dispatches",
  "body": {
    "event_type": "devbox-control",
    "client_payload": { "action": "ensure" }
  },
  "expect": "empty"
}
```
````

Allowed `client_payload.action`: `status`, `ensure`, `stop`, `doctor`, `agents`, `inspect`, `creation-log`, `repair`, `hermes-retry`.

- `ensure` creates the **one** personal Devbox on `main` if missing, or starts the existing stopped one: smallest available **4 CPU, 8-16 GiB** machine, `EuropeWest`, stop after **15 idle minutes**, **7-day stopped retention** (uncommitted changes may disappear when GitHub deletes the Codespace after retention; push your work).
- `status` lists only this Devbox; `stop` stops only this Devbox.
- `doctor` and `agents`: two built-in read-only checks over GitHub CLI Codespaces SSH (subject to user-token permissions and first-run SSH availability); no arbitrary shell commands.
- `inspect`: inventories OS, tool availability and Devbox install directories over SSH without showing environment variables or secrets.
- `creation-log`: categorized failure signals from the GitHub creation log without exposing raw lines.
- Results in the **GPTomek Devbox control** Actions run logs; GPTomek's own comment confirms only dispatch acceptance, not that the machine has finished starting.

Workflow accepts dispatches from the verified `gptomek[bot]` identity or manual `workflow_dispatch` by `trvny`, serializes runs to avoid duplicate creation, refuses repository/owner/billing mismatches. Full agent task execution is **not** a side effect of starting a Codespace: future integration should reuse Pet Dispatcher's existing policy, sessions and job envelope through a *scoped* Linux worker rather than arbitrary shell strings through Issue comments.

**Scoped repair:** `client_payload.action: repair` runs only on the already-identified, running personal Devbox.

- Refuses unexpected local edits to the **six target files**, preserving unrelated workspace changes.
- Fetches trusted public `trvny/trvny` `main` in an isolated temporary Git checkout; replaces **only** `devcontainer.json`, `setup.sh`, `devbox`, and the three Devbox `skills/*/SKILL.md` files; then requests `gh codespace rebuild -c <existing-name>`.
- Neither deletes the Codespace nor uses `git reset --hard`; accepts no caller shell commands or repo arguments.
- Rebuild recreates the container, can discard files under the container home; tracked workspace files remain. Use `inspect` after rebuild to confirm Ubuntu and tools.
- The six repaired files may appear modified relative to the Codespace's older Git HEAD; expected until its working branch is updated normally. Old tracked `.agents/skills` files left intact to preserve local edits.
- If Git refuses to update due to newly copied skills, move those untracked copies aside first, then update normally. Retrying `repair` accepts files already identical to the latest trusted version.
- Do not resolve this temporary diff with `git reset --hard`.

**Hermes-only retry:** `hermes-retry` installs only Hermes via the maintained `.devcontainer/install-hermes.sh`; normal bootstrap and controlled retry both use this same installer.

- GPTomek controller retrieves the reviewed script from public `main` into a private temporary file and **executes that downloaded copy**, not potentially modified workspace code; never reruns the general Devbox preamble.
- No shell argument or URL from the caller; installer output not relayed through Actions.
- Does not authenticate Hermes or enable model providers. Only invoke on an existing running personal Devbox.

## Optional tool profiles, MCP and skills

```bash
devbox install base          # Core utilities and Python uv
devbox install android       # Official Google Android CLI + Apktool
devbox install android-sdk   # Android SDK command-line tools and platform-tools
devbox install cloud         # Official Google Cloud CLI (gcloud)
devbox install mcp           # Pinned agent CLIs + Playwright CLI skills
devbox doctor                # Verify executables and optional components
```

- Android CLI installed via Google's official user-local installer. `android sdk` manages SDK packages; Android SDK's `sdkmanager` a separate older tool, not another copy of Android CLI. Install individual platforms/build-tools only when a project requires them. `android init` provides Google's Android CLI skill for a project after installation, if needed.
- Hardware virtualization and USB device access may not be available inside Codespaces; don't assume a local Android emulator will work.
- `gcloud` installer does not log into your Google account; authenticate explicitly from your own interactive terminal. No service-account JSON keys or Cloudflare production secrets imported.
- The repo's `.mcp.json` configures **remote Context7** over HTTP. Intentionally no filesystem MCP server: clients can advertise dynamic Roots that broaden its file access, while local agents already have workspace tools. Other MCP clients may need their own native configuration.
- Operational guidance: `.devcontainer/skills/devbox-workflow/`, `.devcontainer/skills/devbox-handoff/`. Bootstrap links these skills into `~/.agents/skills`; retry `devbox install skills`. Existing user-owned skills preserved. Playwright CLI also installs its upstream skill into user-level agent skills. No separate model-provider MCP or cloned secret store.
- Installing tools costs Codespaces disk space; idle executables consume negligible CPU. Cloud and Android SDK intentionally optional: platform/build-tools downloads can be large.

## Media downloads (yt-dlp)

`devbox download URL` (alias `devbox fetch URL`) downloads **one item**, never a playlist; single maintained preset in `.devcontainer/media.py`:

- MP4 video + M4A audio first, then complete MP4, then other viable formats; prefer resolution up to 2160p and higher FPS (`-S res:2160,fps`). `--best` removes the 2160p sorting preference (highest resolution). Neither flag overrides the 4 GiB per-item download guard.
- Metadata and chapter markers when available. Embedded subtitles matching English (`en.*`) and Polish (`pl.*`); prefer SRT, other formats as fallback. Embedded subtitle files not preserved as separate downloads.
- File names: restricted ASCII characters, truncated uploader/title and unique ID.
- `--audio`: best audio source converted to MP3, quality `0`, metadata, JPEG cover. No thumbnail crop/re-encode filter: preserve artwork.
- `--ignore-config` avoids importing machine-local yt-dlp configuration into the controlled handoff. Audio extraction and metadata require `ffmpeg`.
- Preflight: at least 5 GiB available for video, 512 MiB for audio. yt-dlp requests a 4 GiB per-item limit, but merge/post-processing can still exceed it and the source may not report size in advance.

```bash
devbox download "https://www.youtube.com/watch?v=EXAMPLE"
devbox download --best "https://example.com/watch?v=..."
devbox download --audio "https://example.com/watch?v=..."
devbox files                                           # Files ready to collect
devbox handoff "exact filename.mp4"
```

**Private phone handoff:** `devbox handoff` starts a time-limited, one-use download page on port 8765.

- Ensure this Codespaces port is **Private** (never Public). Authenticate to GitHub in the browser, open the link printed by the command, then tap **Download file**.
- Server deletes the source after its entire HTTP response has been transmitted; cannot independently prove the Android download manager has saved the file successfully. Interrupted streams retain the file for retry.
- If in doubt, use VS Code Explorer's Download action instead, then delete the file manually: Explorer cannot notify the handoff.

Files live in ignored repository-root `downloads/`, never in Git or Releases. No playlists, browser cookies or DRM bypass. Downloads may fail on sites blocking datacenter IPs or requiring authentication. Only save content you have permission to download. Do not expose the handoff token or forward the port publicly. Files remain charged as Codespaces storage until deleted.

## Playwright and uBlock Origin Lite

`devbox browser` runs **Playwright-bundled Chromium** in a **persistent, headless context**, unmodified uBOL extension side-loaded; Chromium ZIP from the official [uBOL releases](https://github.com/uBlockOrigin/uBOL-home/releases). No browser-store mirrors, third-party CRX services or manifest patches.

- Extension path: `~/.local/share/travny-devbox/ubol`. Browser profiles: `~/.local/share/travny-devbox/chromium-profiles/`.
- Launcher exports `launchWithUbol()` from `.devcontainer/browser.mjs` for scripts and agents to import instead of duplicating browser flags. Provide a unique `profileName` for concurrent agents; default is `default`.
- `devbox browser` uses a temporary per-process profile, checks HTTP success, cleans that profile afterward; not a remote browser-control service.
- Regular Playwright contexts and Hermes's own browser sessions do **not** automatically inherit uBOL. Chrome/Edge cannot side-load extensions through the same flags. Do not launch two Chromium contexts against the same profile.
- Browser profile can contain cookies and authenticated sessions. Do not commit it, share it, or forward remote debugging ports publicly.

## Agents and provider access

- `agy`: sign in to Google interactively. AI Plus does not grant a Gemini API quota to arbitrary agents.
- `copilot`: authenticate with the GitHub account and applicable Copilot plan.
- `hermes`: configure with `hermes model` or `hermes setup` after installation.
- **Kanarek**: existing private router owns provider keys, fallback and cooldown. No provider credentials copied to Codespaces. A scoped broker must be added before Hermes can use the internal Cloudflare Service Binding route.

Codespaces secrets should hold only the minimum scoped credentials required by a specific tool. Never bulk-import Cloudflare/GitHub Actions secrets, print secret values, or expose production tokens to an untrusted agent shell.

## Agent roles and first-run configuration

**Three providers, three separate entitlements:** Copilot CLI uses the personal GitHub Copilot allowance; Antigravity CLI the signed-in Google Antigravity allowance; Hermes free-first third-party model providers through the existing Kanarek router when a restricted external broker is available. Do **not** configure all three with one shared OpenAI/Gemini API key. Use one lead agent per task, optionally a read-only second opinion. Task selection: `.devcontainer/skills/devbox-agent-selection/SKILL.md`.

### Copilot CLI: GitHub Copilot allowance

```bash
copilot login             # GitHub OAuth device-code flow in Codespaces
copilot                   # In the CLI: /model, /usage, /limits
```

- All Copilot plans, including Copilot Free, support CLI. As of October 2026 GitHub meters model interactions in **AI Credits**, not the legacy premium request count. Free includes a limited monthly allowance with automatic model selection; other entitlements vary by GitHub account. No OpenAI API key or additional Copilot subscription assumed.
- Check `/usage` in an interactive session; soft per-response guard via `/limits set max-ai-credits 30` for exploratory work (30 is the CLI minimum; not a billing-budget substitute).
- Use account OAuth, not the Codespaces-injected `GITHUB_TOKEN`, as intended identity; the injected token is a fallback and can be overridden by an explicit GitHub login. Don't set `COPILOT_PROVIDER_BASE_URL` or `COPILOT_PROVIDER_API_KEY` unless deliberately switching to BYOK.
- Preserve `AGENTS.md` and `.github/copilot-instructions.md`; don't run `copilot init` in this established repo. Keep interactive approvals enabled, no global `--allow-all`. Bot-authored GitHub writes still go through GPTomek; open PRs as the user.
- GitHub docs: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli and https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing

### Antigravity CLI: account-based Gemini allowance

```bash
agy                       # Sign in to personal Google Account via browser/code
```

- **Use Google Account OAuth for Antigravity**: CLI can display a sign-in URL and code for a remote terminal; no `GEMINI_API_KEY` needed. Base quota differs by Google AI plan; free account access quota-limited. Review `/usage` and the Antigravity account usage page.
- **Do not set `modelProvider: gemini`** in `~/.gemini/antigravity-cli/settings.json`: that setting plus `GEMINI_API_KEY` switches to direct Gemini API billing/quota instead of the Antigravity account's included allowance.
- Start with account setting **AI Credit Overages = Never** and `useG1Credits: false` in local settings to avoid optional extra usage. Never automatically purchase/enable extra credits.
- Safe non-secret settings example (merge with existing user config; do not overwrite it):

```json
{
  "toolPermission": "request-review",
  "artifactReviewPolicy": "asks-for-review",
  "allowNonWorkspaceAccess": false,
  "useG1Credits": false
}
```

- For complex architecture, use planning/artifacts and inspect diffs before accepting broad writes; never run competing agents against one checkout.
- Official auth: https://www.antigravity.google/docs/cli/install/
  Plans: https://www.antigravity.google/docs/plans

### Hermes Agent: other providers, ultimately via Kanarek

```bash
hermes config check       # Verify config (no credentials printed)
hermes model              # Select a supported provider interactively
hermes fallback list      # Inspect fallback chain before enabling it
```

- **Target architecture:** Hermes -> scoped, authenticated external broker -> existing Kanarek Review OpenAI-compatible `/review-router/v1` service -> its provider pool, fallback/cooldowns and free-first policy. Kanarek Worker runs behind an internal Cloudflare Service Binding; **not** a working public API endpoint. Broker work is a separate security/transport change; don't expose the internal token or Worker publicly as a shortcut.
- After a broker is implemented, set it up with `hermes model` -> **Custom endpoint**, verified HTTPS base URL, individually scoped Devbox token, advertised model ID such as `kanarek-review-free`. Verify `/models`, streaming, tool-calling and error/429 handling before enabling for agent tasks. A chat-completions URL alone does not prove Hermes tool calling works.
- Manual Hermes named-provider setup; documented non-secret shape below, illustrative only. **No endpoint or token exists yet:**

```yaml
providers:
  kanarek:
    api: "https://REPLACE_WITH_VERIFIED_BROKER_HOST/review-router/v1"
    key_env: KANAREK_DEVBOX_TOKEN
    transport: chat_completions
model:
  provider: kanarek
  default: kanarek-review-free
fallback_providers: []
```

- Never check a real bearer token into this repo. Only after the broker exists should `KANAREK_DEVBOX_TOKEN` be issued: read-inference-only scope, expiration/rate limits, no paid access, Codespaces secret delivery. Broker must keep provider credentials on Cloudflare.
- **Before the broker exists:** use a separately authorized, supported provider via `hermes model`, e.g. Qwen or MiniMax OAuth where applicable, or a limited OpenRouter/Ollama Cloud account. Do not copy the entire Kanarek credential pool into Codespaces to replicate it.
- The older proposed reference chain (OrcaRouter Free -> Ollama Cloud `glm-5.3` -> OpenCode Free DeepSeek -> OpenRouter MiniMax) is **not provisioned** and must be revalidated. Prefer fallback *inside Kanarek* over a second full chain in Hermes; keep Hermes `fallback_providers: []` when using Kanarek and paid fallback disabled.
- `~/.hermes/config.yaml` owns non-secret model/provider settings; `~/.hermes/.env` or Codespaces secrets provide credentials. Preserve installer-created files; use dangerous-command approvals, secret redaction and task-scoped MCP tools. No Codespaces Hermes daemon or cron/gateway by default. Repeatable jobs belong in Actions/Pet Dispatcher.
- Docs: https://hermes-agent.nousresearch.com/docs/integrations/providers/ and https://hermes-agent.nousresearch.com/docs/user-guide/features/fallback-providers/

### Checkpoint

`devbox agents` reports executable and local config-file presence only, not actual entitlement or secret values. First Codespaces run:

1. Log in separately, inspect credits/quotas.
2. Try one small read-only repo task per agent, then one isolated edit/test.
3. Verify provider identity and charges, stop Codespace.

Never commit `~/.copilot`, `~/.gemini`, `~/.hermes`, or any auth files.

## Remote-first execution and storage policy

Prefer existing external infrastructure over duplicate services inside Codespaces. Use the cheapest **appropriate** execution/storage surface, not an assumed-free endpoint:

1. **GitHub Actions**: CI, schedulers, repeatable scripts and artifacts with suitable retention; don't route these jobs through a running Codespace.
2. **Existing managed APIs and remote MCP services**: documentation, search, models and specialized work. Reuse Kanarek's provider router and current Pet Dispatcher/GPTomek rather than cloning their functionality.
3. **External temporary artifact storage**, only when a provider's existing free/included quotas, access controls and expiry policy justify it. Prefer direct streaming / one-time links for media; remove transferred artifacts.
4. **Codespaces** only for interactive shells, local-file-dependent tooling, browser automation, agents and builds that cannot reasonably run via Actions or remote APIs.

Never assume another service is unlimited or free. Check quota, egress costs, retention, data sensitivity and authentication before transferring files. Avoid private repositories, credentials or authenticated browser profiles in third-party storage/MCP services.

**Prebuilds:** disabled by default. If enabled later, scope **only to repositories under the personal `trvny/*` account**, after checking billing owner and prebuild storage costs. Do not enable prebuilds for `travnie/*` organizational repositories. Repo provisions no prebuild, service, storage bucket or billable infrastructure.

## Dispatch boundaries

- **GitHub Actions**: continue running CI, scheduled jobs, repeatable builds, linting and repository maintenance.
- **GPTomek**: existing authenticated GitHub writes, guarded commits/reviews, operator transport.
- **Pet Dispatcher**: existing Cloudflare control plane, policies and model routing. Local worker uses Windows MXC and cannot run unchanged on Linux.
- **Devbox**: manually launched Linux tools, browser and agents. Connecting it as a Pet Dispatcher execution target requires a separate Linux worker adapter with the same task signing, isolation, network and cancellation policy. No new dispatcher or provider router should be created.

## Housekeeping

`postStartCommand` runs conservative maintenance whenever the Codespace starts; actual cleanup throttled to **once every seven days**. Never starts a new machine or runs on a stopped Codespace.

- **Automatic (older than 2 days):** orphaned uBOL installer staging folders, temporary `smoke-*` Playwright profiles.
- **Automatic (older than 21 days):** `*.log` files in Devbox-owned `~/.local/share/travny-devbox/logs/`.
- **Manual only:** unused uBOL release directories older than 30 days; keep the active version and two newest releases. Pre-upgrade `legacy-*` folders older than 30 days can also be removed.
- **Manual deep clean:** `uv cache prune`, `npm cache clean --force`, `python3 -m pip cache purge`; separate command because it can make the next dependency installation slower.

```bash
devbox maintenance     # Read-only disk/cache report: disk free space, cache sizes, eligible files; no deletes
devbox clean           # Safe age-scoped cleanup: prune old Devbox-owned temp files
devbox clean --deep    # Also prune package-manager caches; only when caches are large, avoid concurrent builds
```

- Cleanup uses explicit paths under the Devbox-owned directory, ignores symlinks, leaves `~/workspaces`, repositories, `.git`, active browser profiles, cookies, Hermes models/state, GitHub authentication, Playwright browser binaries, Java/Gradle build caches and credentials intact.
- Manual report shows common cache sizes without deleting. No `docker system prune`, `rm -rf ~/.cache` or indiscriminate workspace cleanup.
- Weekly marker: `~/.local/share/travny-devbox/.maintenance-last-auto`. Best-effort maintenance, not a replacement for deleting unused Codespaces.

## Cost and lifecycle

- Requires at least **4 cores / 8 GB**; choose **8 cores** on demand in Codespaces machine settings. Higher cores consume the monthly compute allowance faster.
- Running and stopped machines both retain storage; browser cache and large JDK/build caches can use substantial storage.
- Prebuilds consume extra storage and may affect billing; none configured (policy and scope: Remote-first execution and storage policy).
- Set a Codespaces product budget with **Stop usage when budget limit is reached** if enabled in GitHub Billing. Prefer a short idle timeout; push work before the stopped Codespace's retention deadline.
- No Codespace, paid plan, budget, secrets or provider connection provisioned by this repository.

## Recovery

```bash
bash .devcontainer/setup.sh all
devbox doctor
```

- If bootstrap fails, inspect the terminal output and retry the failed target, not random third-party installers.
- Credentials and authentication always completed by the operator inside their own Codespace.
