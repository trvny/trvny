---
name: trvny-service-health
description: Morning check or TRAVNY service health sweep; read-only status, freshness, CI and routing.
---

# Morning check

Morning sweep: call `status` with no arguments. Service-specific request: pass `project`. Report every returned project, verdict, headline and checkedAt in one compact table. Unknown projects: report, don't invent routing. All green: stop. No fixes during the check.

Scope: `project` = `tvpi`, `feeds` (Feedseek), `weather`, `autka`, `kanarek`. Use detail=true for relevant failures; `deep: true` only when asked for the longer-cached sweep.

- TVPI: ok = catalog answers and a master playlist comes from the relay (`X-Source: relay`). Relay down = no `X-Source: relay` master (500, 503, timeout or missing header all look the same); cause unknown, report it as such, don't blame the home laptop. Route trvny/tvpi. Every channel is probed each time; the headline lists those down (a single channel down while the others answer means that channel is unavailable and the relay is at least partly up; the cause is still unknown).
- Feedseek: trvny/feedseek pipeline, published catalog/index freshness, proxy health. No GitHub main feeds/ inventory. Quiet source != broken generator.
- Kanarek: travnie/Kanarek Worker + Android/Worker CI. Device widget not probed.
- Weather: trvny/trvny/gh-apps/weather-feed Worker, current/forecast/warning coverage.
- Autka: travnie/Autka backend + offers/sources/CI. Ingest history requires authorized D1 access.

If status unavailable/unauthorized, report unavailable; no separate probes. Never invent results or request/publish production tokens. Distinguish degraded/down/error from healthy; no historical uptime claims.
