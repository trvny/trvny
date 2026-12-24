# Botek Control Center

## Goal

Small Telegram Mini App making Botek a control surface for the existing backend, not a parallel one.

First slice: Legion / Pet Dispatcher - device fresh or stale, last metadata report, active sessions/processes, bounded recent-task list with current state and result summary.

## Architecture

- `pet-dispatcher-control` remains the source of truth for device metadata and individual task state.
- Bounded recent-task index maintained only as a query accelerator; canonical task state lives in each task Durable Object.
- `tg-assistant` reads Pet Dispatcher through the existing `TelegramAssistantEntrypoint` service binding.
- Mini App served by the existing Telegram assistant Worker, not a separate service.
- Mini App API requests owner-only, validate `Telegram.WebApp.initData` server-side with the existing bot token.
- Browser never receives Pet Dispatcher credentials or direct service-binding access.

## Current surface

Owner-only Mini App: Legion state, recent Pet Dispatcher tasks with cancellation. Watchtower: active reminders and non-Secretary GitHub/Feedseek/Legion watches, with cancellation and independently bounded reads. Business/Secretary idle-watch internals excluded. Codebench, Streambench and Docbench are external `openLink` tiles, not native Mini App tools.

## Future surface

The **canonical feature plan** is in [CONCEPT.md](CONCEPT.md#interactive-bench-integrations-replace-link-only-tiles): integrated Docbench Draft Studio, Streambench radio player, Codebench utilities and other chat-to-Mini-App workflows. This file maintains only Control Center implementation boundaries; do not copy the feature backlog here.

Native workflows: keep Botek's existing authentication and backend ownership; prefer scoped in-app actions over wrapping a separate Bench website in an unrestricted iframe; return results to Telegram via the existing send pipeline.
