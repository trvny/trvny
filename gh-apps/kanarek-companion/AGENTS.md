# AGENTS.md

**Automation** = Cloudflare name of this one shared Worker runtime. `kanarek-companion` remains source directory, npm package, separate Kanarek GitHub App slug, not deployed script's name or every subsystem's name. Preserve the Worker ID, all five Durable Object namespaces, paid quip bank. Do not create parallel runtime folders or duplicate migrations. See `docs/architecture.md`.

- **Kanarek Companion** owns webhook-driven PR status, quips/reactions, review queueing/context, publication. Shared free-provider routing in private `kanarek-review` Worker behind Service Binding.
- **GPTomek Bridge** owns `gptomek[bot]` identity, installation auth, control transport, GPTomek-attributed writes.
- Before changing GPTomek transport, read `../gptomek/docs/REFERENCE.md`; owns current control/fallback identifiers. Preserve command IDs across retries/failover, checkpoint/result-envelope semantics, fallback anchors. Never invent parallel transport or treat fallback state as cleanup debris.
- **Gremlin** owns guarded GPT Actions, coding, maintenance, workflow, release, policy orchestration.
- **Specialist Intelligence** owns bounded domain lookups (packages, docs, Engram); start new artifact/feed/web inspection here.
- **Shared runtime core** owns only reusable auth, transport, safety, OpenAPI, Durable Object plumbing.
- `runtime.ts` = composition root (ordered route segments; see `docs/architecture.md`); domain logic in its subsystem, only wired into route table.
- `src/` layout: root = composition + shared core; domain code in `companion/`, `gptomek/`, `operator/`, `investigation/`, `specialists/`. No runtime import cycles (`test/import-cycles.test.ts`).
- Shared Worker does not make every feature a Kanarek feature. Use subsystem names above in code, docs, PRs, logs.
- Split subsystem into another Worker only for materially different permissions/secrets, exposure, resource limits, deploy cadence, independent consumers.
- Never log or persist private keys, OAuth bearer tokens, other credentials.
- Keep mutation paths guarded against stale state, replay, duplicate side effects.
- Never reset quip bank (namespace bump, clear, any change to `scopedBankKey`); each reset refills with paid AI calls. Migrate or filter entries instead (`docs/state-and-safety.md`).
- Prefer existing high-level guarded actions over new raw mutation endpoints.
- GitHub access from modules: take `GithubGateway` param (`github-gateway.ts`), never synthetic `/gpt-actions/github/read|graphql` request through `below`. GPTomek `operator_action` must reuse GPT Actions bot-write policy; no parallel allowlist.
- Inside `try`/`catch`, `return await handler(...)`; bare returned promise rejects past `catch` (500 `worker_exception` instead of error envelope). Exception: call that itself persists state the `catch` would overwrite (code-change `pause`/`complete`).
- Run `npm run check` before code changes are complete.
