# Pet cockpit UI

- Apps SDK UI: target buttons, worker/task status badges, compact task list.
- Original controller: MCP RPCs, authorization, target/session state, cancellation and finish guards.
- Theme + host safe-area changes; 44 px controls, stacked mobile layout.
- Build-only SDK dependencies; shared gh-apps/core/build-mcp-app-ui.mjs, inline CSS/JS, 500 KB budget. No CDN, new service or CSP permissions.
- npm run build:cockpit -> ignored .cache/cockpit-ui.ts. Wrangler custom build + npm checks generate it.
- Mock-host DOM test; actual ChatGPT viewport needs live validation.

Upstream: https://github.com/openai/apps-sdk-ui
