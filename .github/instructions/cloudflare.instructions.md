---
applyTo: "**/wrangler.jsonc,**/wrangler.toml,**/workers/**,**/functions/**"
---

# Cloudflare

Apply only to clear Cloudflare project files. For Workers in generic `src/`, add a narrower `.instructions.md` inside that project; do not cover all repo JS/TS.

- Local Wrangler config is deployment truth.
- Prefer `wrangler.jsonc` for new projects unless the project already uses TOML.
- Set `compatibility_date` explicitly; update deliberately.
- Add compatibility flags only when a dependency/runtime feature requires them. Do not enable `nodejs_compat` by habit.
- Never commit `.dev.vars`, secrets, API tokens, credentials, private keys, or session data.
- Match binding names across config, code, tests, generated types, and docs.
- Same-account Worker-to-Worker calls: Service Bindings first. No public DNS dependency; fixed targets, bounded requests. Access identity does not propagate through bindings: validate explicit service/application credentials when required, or retain the protected endpoint.
- External machine clients: provider-native endpoints where supported and protected. Custom domains for public navigation, canonical URLs, SEO, or required auth boundaries.
- Audit existing workers.dev and preview ingress; disable or equivalently protect any endpoint bypassing required WAF/Access. Never enable an unprotected fallback. Fail closed if private transport is missing; document explicit protected-domain exceptions.
- Separate transport URLs from public URLs and stable protocol identifiers. Audit live clients, OAuth callbacks, webhooks, and deployment config before retiring a domain.
- Distinguish ordinary variables, secrets, KV, D1, R2, queues, services, and Durable Objects.
- Use existing project scripts for type checks, tests, lint, Wrangler checks, and deployment.
- Deploy or modify Cloudflare resources only when explicitly requested and authorized.
- Report target environment, changed bindings, validation, and anything not deployed.
- Verify unstable config details in current official Cloudflare docs.
