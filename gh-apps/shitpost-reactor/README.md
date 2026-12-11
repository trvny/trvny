# Shitpost Reactor

[![gh apps ci CI](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/gh-apps-ci.yml) [![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** `generate.mjs` drafts; `publish.mjs` publishes; Worker serves the public Reactor.
> **Validate:** `cd gh-apps/shitpost-reactor && npm ci && npm run check`.
> **Boundary:** [scheduled publisher](../../.github/workflows/shitpost-reactor.yml) is an operational workflow, **not** the CI status; published titles/Atom IDs must remain stable.

Public presentation: **Reactor**. Post titles derive from the stored topic when it is a presentable subject or sourced headline; internal generation instructions fall back to the post's opening line. Homepage, archives, canonical posts, social metadata and feeds share this title. Public content is styled as editorial commentary without "shitpost" labels. Internal workflow, R2 keys, OIDC audience and historical feed identifiers remain unchanged.

Small scheduled shitpost generator and public feed. GitHub Actions is the only clock; the existing Kanarek free-router is the model pool; local `style-reference.md` owns Reactor-specific craft notes.

## Hub reader

Internal reader contract for the Hub rollout:
`REACTOR_SERVICE` serves read-only requests for `https://bartek.lol/shitpost/`
once the Hub route is deployed. Same Astro pages, R2 records and archive.
Mounted feeds keep existing item IDs. Publishing, proposals and moderation
stay on the Reactor origin. Hub WebMCP reads the public feed.
Scheduled Node scripts remain JavaScript.

## Flow

1. `.github/workflows/shitpost-reactor.yml` runs daily at **04:20 Europe/Warsaw** (free provider quotas fresh) or manually with an optional topic. The generator job uses `ubuntu-latest`.
2. `generate.mjs` uses compact Chinese-language craft notes in bundled `style-reference.md` and an untrusted reference data contract. No runtime style download or override. Published records retain their `skill.source` and the local asset SHA-256; generation rules own the output schema.
3. The Action calls the authenticated public proxy at
  `automation.travny.workers.dev` with synthetic model `kanarek-shitpost-free`.
  Author + editor: one complete draft, then at most one optional editorial
  response via `kanarek-judge-free`, excluding the author's provider.
  Editor gets the original source context, selected language/form and draft;
  keeps the original or returns a validated improvement. No third model stage.
  Invalid first draft may use the second stage as rescue author instead.
  Missing/same provider identity, unavailable editor or invalid edit leaves
  the valid author draft unchanged. Router transport retries and internal
  free-provider failover remain possible. Exhausted transient HTTP failures
  use only the request-level retry; no extra outer retry loop. A 30-minute shared budget reserves
  six minutes for editing. On a real revision, the superseded draft and editor
  metadata use the existing private R2 `editorial/gh-<run_id>-<attempt>.json`
  runner_up/winner contract; no duplicate archive for an unchanged draft.
  Public feed remains final-only. Job cap: 90 minutes.
4. `kanarek-companion` forwards the call through its same-account Service Binding to private `kanarek-review`, which owns the shared provider inventory, shitpost task policy, credentials and cooldowns. Workers AI is currently excluded because its account allocation is reserved for Botek.
5. The chosen draft and available editorial versions are saved in `latest.json` plus a readable winner-only `latest.md`. If generation fails from router rate limits, exhausted models, transport errors or unusable model output, the emergency text path chooses one of Polish, English, Simplified Chinese or Russian deterministically from the run seed. It samples Bacon Ipsum for a meat motif without using a model for translation; if Bacon Ipsum itself fails, local meat choices still yield a post. Authentication/configuration errors never trigger fallback.
6. `publish.mjs` requests a short-lived GitHub Actions OIDC token and POSTs the draft to `https://shitpost-reactor.travny.workers.dev/api/publish`. No extra publishing secret is stored in GitHub.
7. The `shitpost-reactor` Worker verifies the GitHub OIDC signature and pins claims to `trvny/trvny`, this exact workflow and `refs/heads/main`, then stores the entry in the `shitpost-reactor` R2 bucket.
8. The same Worker serves the public archive and feeds. Cloudflare has **no cron trigger** for this project.

The workflow still needs only the existing repository secret `KANAREK_REVIEW_ROUTER_TOKEN` for generation. It does **not** get OpenRouter, OrcaRouter, AIHubMix, Groq, Hugging Face or other provider keys.

## Public endpoints

- `https://shitpost.bartek.lol/` — latest entries with feed autodiscovery;
- `https://shitpost.bartek.lol/archive` — all R2 posts, newest first, in stable 25-entry cursor pages backed by the same complete index used by the feed;
- `https://shitpost.bartek.lol/rss.xml` — RSS 2.0;
- `https://shitpost.bartek.lol/feed.xml` — RSS compatibility alias;
- `https://shitpost.bartek.lol/atom.xml` — Atom 1.0;
- `https://shitpost.bartek.lol/feed.json` — JSON Feed 1.1;
- `https://shitpost.bartek.lol/sitemap.xml`, `/robots.txt` and
  `/llms.txt`, `/llms-full.txt` — crawler and agent discovery. Sitemap includes
  home, archive and published post permalinks from the archive index;
- `/site.webmanifest` and `/browserconfig.xml` — installability/platform metadata;
- `/favicon.svg`, classic `/favicon.ico`, PNG favicon sizes, Apple touch icon and manifest icons — one generated icon propagated across browsers, feeds and install surfaces;
- `/posts/gh-<run_id>-<run_attempt>` — stable canonical page for each published entry;
- `/version` — public deployed commit SHA (or `unknown` for a manual release without the marker).

Public URLs and the fixed OIDC audience live in `urls.mjs`; the workflow uses the publisher defaults. The audience remains `https://shitpost.trfny.com` as an authentication identifier, independent of DNS. Existing stored records are never rewritten: their original URLs remain RSS GUIDs, Atom entry IDs and JSON Feed item IDs. Noncanonical RSS GUIDs are opaque identifiers, not permalinks. The Atom feed-level ID also stays unchanged. Public links, canonicals, structured data and discovery use `shitpost.bartek.lol`. Stored entry identifiers use the Workers origin.

RSS, Atom and JSON Feed expose stable entry IDs, publication dates, categories and icon metadata. RSS and Atom also expose self-links and content with the correct feed MIME types. The Worker maintains one complete R2 `index.json` array manifest ordered newest-first (with completeness recorded in R2 custom metadata, keeping the JSON readable by older Worker versions). Feeds still read up to 50 entries and the homepage shows up to 20. `/archive` reads just 25 post bodies per page and uses a stable last-post cursor, with Older, Newer and Newest links. Publishing a new post does not shift subsequent pages. The previous index format retained only 250 posts; its entries are reconciled with canonical R2 object metadata on a legacy archive read (read-only) and permanently migrated on the next authenticated publish. Authenticated publishes also reconcile the canonical post objects, recovering entries if a prior index write failed. Once migrated, archive requests never scan the full bucket. Browser Back works, and the archive header still omits the descriptive subtitle.

## Worker

Archive index updates use conditional ETag writes with bounded retries. Concurrent publishers cannot replace a newer manifest with a stale snapshot; exhausted conflicts fail explicitly.

`worker.ts` owns routing, storage, authentication and feeds. `src/worker.ts` delegates HTML to Astro SSR; `src/components/` owns the shared layout and post cards. Existing Worker and R2 only; no session KV or Images. `npm run check` tests the real components, builds Astro, type-checks the Worker, exercises the compiled Worker with local R2, then dry-runs Wrangler. Deploy the generated config, not the unbuilt source.

`worker.ts` is intentionally read-mostly. `icons.mjs` is the single generated-icon implementation used for SVG, PNG, ICO, Apple touch, Windows tile and manifest surfaces. Publishing still only uses `POST /api/publish`, accepted with the pinned GitHub Actions OIDC identity on `main`. Anonymous `POST /api/submissions` writes bounded pending proposals into a separate R2 prefix. It **never publishes**, and the manually dispatched, owner-pinned workflow alone can approve or reject submissions. It stores the superseded draft privately in R2 when a revised draft is available, keeping the public archive unchanged. New publishes reject missing or unsupported output languages, while old archived entries remain readable. A repeated request from the same GitHub run/attempt is idempotent.

Deploys only via Cloudflare Workers Builds on push to `main` (root `gh-apps/shitpost-reactor`, build `npm run check`, deploy `npm run deploy`). `npm run deploy` (`deploy.mjs`, on `../core/worker-deploy.mjs`) requires `WORKERS_CI_COMMIT_SHA`, deploys only while its commit is the newest `main` commit for the watch paths, stamps `DEPLOY_COMMIT`, verifies `/version` matches and `/archive` is newest-first, and on failure restores the previous deployment (only while its own version is still active) and fails the build. Runs under the shared D1 deploy lock (`../core/deploy-lock.mjs`). Builds watch paths: `gh-apps/shitpost-reactor/**`, `gh-apps/core/worker-deploy.mjs`, `gh-apps/core/deploy-lock.mjs`.

`wrangler.jsonc` binds the R2 bucket and configures Workers Logs at **1%** (`head_sampling_rate: 0.01`), with invocation logs and traces disabled. `shitpost.bartek.lol` is canonical. The old custom domain is retired. Publish via the Worker origin or canonical domain; the fixed OIDC audience has no DNS dependency.

## Output

New records use schema v2 and contain only finished publishable content:

- `{"kind":"text","text":"..."}` for a standalone post;
- `{"kind":"meme","template":"...","top_text":"...","bottom_text":"...","font":"...","color":"...","layout":"..."}` for a macro rendered through `api.memegen.link`. Optional look fields are allowlisted and preserved through publish, archive and feeds. The generator offers 21 two-caption templates by ID/name, then lets the model pick a suitable one after finding the joke. A run-seeded look still samples four fonts, three contrast palettes and occasional top-aligned layout. Older posts without look fields render unchanged.

There is no generated `dialect`, `format`, `visual` or `alt_text` taxonomy anymore. The model sees the bundled style reference as optional inspiration, not as a response schema. The Worker still reads schema v1 so already-published posts remain valid.

Scheduled runs use `auto`. Topic lanes now use a reproducible hash instead of the fixed seven-run cycle: world news, politics, public meme threads, local Chrzanów-area events, Polish Wikipedia/culture, AI self-roasts and evergreen absurdity. Sources are sampled before their recent entries to prevent large feeds from dominating; manual topics still win. Headlines must be no older than 48 hours, and direct victim-harm stories are filtered. BBC RSS, Feedseek Reuters/Euronews/Wikipedia, TVP/PAP/Gov.pl/Wykop, DoRzeczy, wPolityce, and public meme feeds provide untrusted titles only. Local topics use Google News RSS, including site-scoped searches for `przelom.pl` and `chrzanow.naszemiasto.pl`, plus Chrzanów, Trzebinia, Libiąż and Alwernia. A missing or stale source never blocks generation. Source headlines remain in entry metadata; fictional allegations are forbidden. Politics matches include scandals, corruption, municipal government and everyday institutions.

Scheduled `auto` runs follow a 20-run form cycle: seven prose, four memes,
two pocket verses (3–6 lines), two limericks (five lines, AABBA requested),
three dialogues (2–6 speaker-labelled lines), and two parodies (3+ lines).
One verse slot every five runs. Author drafts and editor revisions must meet
the selected kind and structural constraints. Rhyme, comic quality and genre
semantics remain editorial instructions, not linguistic proofs. Manual
`text`, `meme`, `prose`, `verse`, `limerick`, `dialogue` and `parody`
override the cycle. Emergency Bacon fallback remains plain text; failed runs
and manual dispatches can shift the published mix. Text forms preserve the
schema-v2 `kind: text` and line breaks. No stored records rewritten.

Meme templates come from the existing allowlist, by name only. No new
renderer or image provider is introduced. Model-facing generation and editor
rules stay compact Simplified Chinese; public languages remain Polish,
English, Simplified Chinese and Russian. `style-reference.md` and
`taste-profile.json` provide compact Chinese-language craft context.
Editorial target: usually one to three sharp sentences (about 120–450
characters), one concrete anchor and one coherent surreal turn. This is a
**soft writing preference**, not a new fixed template. The existing
2,400-character validation ceiling stays compatible with older drafts and
retries; generation and judging should trim filler. News and community lanes,
source freshness, language rotation, provider routing, published archives and
fallback semantics are unchanged.

## Bacon Ipsum emergency mode

The fallback is only used after the normal Kanarek router fails (429/402, 5xx, timeout, network) or returns empty/invalid output. Successful text and memes still use the selected four-language rotation; provider cooldowns remain unchanged. The model is **not** called for translation: Bacon Ipsum offers English only, so a run-seeded choice among Polish, English, Simplified Chinese and Russian uses curated local one-liners with ingredients sampled from the Bacon Ipsum response. The API call has a four-second deadline and is optional. The published entry is always schema-v2 `text`, with `provider` set to `baconipsum` or `bacon-offline` and a `bacon-fallback/<language>` model label. Fallback posts are not attributed to their original news lane. Auth/config errors and publishing failures still fail normally. No cron or worker changes.

## External agent proposals

Public `POST https://shitpost.bartek.lol/api/submissions` accepts JSON `{\"language\":\"en\",\"text\":\"...\",\"title\":\"optional\",\"agent\":\"optional\"}` (text only; supported languages pl/en/zh-Hans/ru). Returns **202 pending_review** and an ID, not a post URL. Agents visiting the site can use WebMCP `propose_reactor_post`, while `read_reactor_posts` stays read-only. Source content is untrusted and does not bypass editorial review. No user account is required; Cloudflare Worker rate limiting (two attempts per minute per edge IP) and a conditional-write R2 index cap of 40 active proposals bound storage exposure. This cap is a moderation availability limit, not an anti-spam guarantee. Missing rate-limit binding fails closed. No IP is saved in R2.

Moderation: **Actions → Shitpost Reactor → Run workflow**, choose `review_action=list` for IDs and short metadata, `show` with `submission_id` for a private R2 object path, `approve` or `reject` for a decision. Inspect full drafts privately in the Cloudflare dashboard, **R2 → shitpost-reactor → submissions/pending/**. GitHub Actions logs intentionally print IDs/status only, never private draft text. Review requires verified GitHub OIDC with `workflow_dispatch`, `actor=trvny`, the pinned `main` workflow and repository. `approve` copies the submitted text into the normal public post/index/feed; `reject` removes it from pending without publication. Avoid publishing sensitive drafts: GitHub Actions logs are public. Review runs do not generate an automatic post. The submission API is for HTTP agents and same-origin WebMCP tools; cross-origin browser requests intentionally have no permissive CORS access. Both decisions are audited in private R2; compare-and-swap review state serializes approval and rejection. Interrupted approvals keep a durable post ID and can be resumed via another approve dispatch; do not reject proposals already in approval.

- Discovery: `/.well-known/ard.json`, `/.well-known/ai-catalog.json`, `/.well-known/api-catalog`, `/openapi.json`, and `/.well-known/agent-skills/index.json`.
- API catalog advertises the real public proposal and JSON Feed surfaces; it does not claim a remote MCP server or OAuth authentication.

## Manual run

Use **Actions → Shitpost Reactor → Run workflow** on `main`, optionally provide a topic, and choose a form or leave `auto` for the rotation. Scheduled news posts use dated RSS or Feedseek JSON Feed headlines as untrusted inspiration instead of inventing current events. Polish political posts roast public conduct and bureaucratic absurdity, not voting choices. The generator does not publish the source feed or copy its article text.

For local testing:

```bash
npm test
KANAREK_REVIEW_ROUTER_TOKEN=... npm run generate
npm run check
```


## Quality inputs

The generator keeps one small quality stack instead of importing another large
agent framework:

- the local quality kernel forces specificity, remote-association/collision,
  predictability rejection, Send Test, Feed Glance, and zero-cringe checks;
- `taste-profile.json` is the maintained, compact source of project taste;
- `style-reference.md` is the local source for dialect and craft cues, not an output contract;
- [mysaas.lol](https://mysaas.lol/for-agents) is an optional, read-only
  inspiration/anti-copy probe. Dev/startup/SaaS topics are eligible directly;
  other runs sample it deterministically at about 25%.

MySaaS results are passed only as reference metadata. Reactor does not republish
their image assets or copy meme wording. If the public API is unavailable,
generation continues without it.

The local asset is a one-time curated extraction from `trvny/.ai/skills/edgy_dark_meme.skill` (SKILL.md, collision-engine, craft, Polish-net). The upstream archive remains independent. Update the asset deliberately instead of syncing or bundling the whole package, its image assets, format registry, search/judge tooling, or output contract.

The compact kernel is conceptually distilled from
[imMamdouhaboammar/meme-marketing](https://github.com/imMamdouhaboammar/meme-marketing),
especially its Collision Engine and post-tuning ideas. The full skill is
deliberately not loaded into the runtime prompt.

Generation deliberately favors quality over latency. The completion budget is
16,384 tokens of generation/reasoning headroom, not a target post length; final
text still has the same 2,400-character safety ceiling and the prompt explicitly
forbids padding to a limit. The author has a 24-minute router budget; author and editor share 30 minutes. The GitHub job has a 90-minute ceiling. The router itself gives the
shitpost task a bounded two-minute budget per provider, shared across that
provider's internal model fallbacks.
