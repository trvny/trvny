# Shitpost Reactor

[![Hub CI](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml) [![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?logo=cloudflareworkers&logoColor=white&style=flat-square)](https://developers.cloudflare.com/workers/)

> **Agent entry:** `generate.mjs` drafts; `publish.mjs` publishes; Worker serves the public Reactor.
> **Validate:** `cd pages/reactor && npm ci && npm run check`.
> **Boundary:** [scheduled publisher](../../.github/workflows/shitpost-reactor.yml) is an operational workflow, **not** the CI status; published titles/Atom IDs must remain stable.

- Public presentation: **Reactor**; public content styled as editorial commentary without "shitpost" labels.
- Post titles derive from the stored topic when it is a presentable subject or sourced headline; internal generation instructions fall back to the post's opening line. Homepage, archives, canonical posts, social metadata and feeds share this title.
- Unchanged: internal workflow, R2 keys, OIDC audience, historical feed identifiers.
- Small scheduled shitpost generator + public feed; clock: GitHub Actions only; model pool: existing Kanarek free-router; craft notes: local `style-reference.md`.

## Hub reader

- Canonical reader: <https://bartek.lol/shitpost/>; Hub Worker `bartek` serves Reactor Astro pages and the R2 archive directly.
- Legacy reader, article, guide and sitemap links redirect to the Hub; no redirect aliases.
- Existing feed endpoints serve stable entry IDs and Hub permalinks.
- Publishing, moderation and [agent proposals](https://bartek.lol/shitpost/propose) use the Hub routes. No standalone Worker, custom domain or build trigger.
- Scheduled Node scripts use JavaScript.

## Flow

1. `.github/workflows/shitpost-reactor.yml` runs daily at **04:20 Europe/Warsaw** (free provider quotas fresh) or manually with an optional topic. Generator job: `ubuntu-latest`.
2. `generate.mjs` uses compact Chinese-language craft notes in bundled `style-reference.md` + an untrusted reference data contract; no runtime style download or override. Published records retain their `skill.source` and the local asset SHA-256; generation rules own the output schema.
3. Action calls the authenticated public proxy at `automation.travny.workers.dev` with synthetic model `kanarek-shitpost-free`.
   - Two authors + editor: two complete drafts from different providers, then one pick via `kanarek-judge-free` on a third provider. Draft order is seeded.
   - Editor gets the same assigned topic, tone, language/form and source context as both authors; returns a pick and an optional trim. Trims may only delete words (checked in code); a rewrite is ignored. Educational runs prioritize factual fidelity and disallow trims. No fourth model stage.
   - Invalid first draft: second author is the rescue, no pick. Failed second author, or missing/same provider identity: first draft published alone. Unusable editor: first draft wins. Router transport retries and internal free-provider failover remain possible. Exhausted transient HTTP failures use only the request-level retry; no extra outer retry loop.
   - The losing draft and editor metadata use the existing private R2 `editorial/gh-<run_id>-<attempt>.json` runner_up/winner contract; nothing archived for a single draft. Public feed remains final-only. Job cap: 90 minutes.
4. `kanarek-companion` forwards the call via its same-account Service Binding to private `kanarek-review`, owner of the shared provider inventory, shitpost task policy, credentials and cooldowns. Workers AI excluded: account allocation reserved for Botek.
5. The chosen draft and available editorial versions are saved in `latest.json` plus a readable winner-only `latest.md`. If generation fails from router rate limits, exhausted models, transport errors or unusable model output, the emergency text path chooses one of the four public languages deterministically from the run seed. It samples Bacon Ipsum for a meat motif without using a model for translation; if Bacon Ipsum itself fails, local meat choices still yield a post. Authentication/configuration errors never trigger fallback.
6. `publish.mjs` requests a short-lived GitHub Actions OIDC token and POSTs the draft to `https://bartek.lol/shitpost/api/publish`; no extra publishing secret stored in GitHub.
7. `bartek` Worker verifies the GitHub OIDC signature, pins claims to `trvny/trvny`, this exact workflow and `refs/heads/main`, then stores the entry in the `shitpost-reactor` R2 bucket.
8. Same Worker serves the public archive and feeds; Cloudflare has **no cron trigger** for this project.

Generation needs only the existing repository secret `KANAREK_REVIEW_ROUTER_TOKEN`; the workflow does **not** get OpenRouter, OrcaRouter, AIHubMix, Groq, Hugging Face or other provider keys.

## Public endpoints

- [Latest entries](https://bartek.lol/shitpost/) and [full archive](https://bartek.lol/shitpost/archive). Up to 25 entries per archive page.
- [RSS](https://bartek.travny.workers.dev/shitpost/rss.xml), [Atom](https://bartek.travny.workers.dev/shitpost/atom.xml), [JSON Feed](https://bartek.travny.workers.dev/shitpost/feed.json).
- [Sitemap](https://bartek.lol/shitpost/sitemap.xml), [agent guide](https://bartek.lol/shitpost/llms.txt), [full guide](https://bartek.lol/shitpost/llms-full.txt).
- Canonical posts: `/shitpost/posts/gh-<run_id>-<run_attempt>` and `/shitpost/posts/ibc-<author>-<YYYYMMDD>`. Authenticated editorial access via [IBC](social/README.md).
- `/shitpost/version` on the Hub Worker: deployed commit SHA.
- Publication identity: fixed GitHub OIDC audience in `urls.mjs`; stored entry URLs are RSS GUIDs, Atom entry IDs and JSON Feed item IDs, Atom feed-level ID stable.
- IndexNow submits the Hub permalinks using the Hub ownership proof.
- RSS, Atom and JSON Feed expose stable entry IDs, publication dates, categories and icon metadata. RSS and Atom also expose self-links and content with the correct feed MIME types.
- Worker maintains one complete R2 `index.json` array manifest, newest-first; completeness recorded in R2 custom metadata, JSON readable by older Worker versions.
- Feeds read up to 50 entries; the homepage shows up to 20.
- `/archive` reads just 25 post bodies per page, stable last-post cursor, Older/Newer/Newest links. Publishing a new post does not shift subsequent pages.
- Legacy index format retained only 250 posts; entries reconciled with canonical R2 object metadata on legacy archive read (read-only), permanently migrated on next authenticated publish. Authenticated publishes also reconcile canonical post objects, recovering entries if a prior index write failed. Once migrated, archive requests never scan the full bucket.
- Browser Back works; the archive header omits the descriptive subtitle.

## Worker

- Archive index updates: conditional ETag writes with bounded retries; concurrent publishers cannot replace a newer manifest with a stale snapshot, exhausted conflicts fail explicitly.
- TypeScript runtime: `worker.ts` owns routing, storage, authentication, feeds; `src/worker.ts` delegates HTML to Astro SSR; `src/components/` owns layout and post cards. Hub Worker + existing R2; no standalone deployment, session KV or Images.
- `npm run check`: tests, Astro build, strict type check. Hub CI owns the compiled Workerd smoke (`pages/tests/production/reactor-runtime.test.mjs`).
- Generated `cloudflare.config.ts`: Astro Cloudflare v15 compiler input derived from Hub settings; `cf` + Vite plugin v2 for compilation only. Hub build resolves the compiler's Build Output v1 manifest (`mainModule`) into a generated import. Deploy via `pages/worker` only.
- `icons.mjs`: one generator for SVG, PNG, ICO, Apple touch and manifest icons.
- `POST /api/publish`: pinned GitHub Actions OIDC identity on `main`.
- `POST /api/submissions`: bounded private queue; approval and rejection require a manual owner-pinned workflow dispatch; superseded drafts stay in private R2.
- New entries require a supported language; new Hub publications use canonical URLs as IDs, stored historical IDs never change, legacy archive entries remain readable. Same run and attempt: idempotent publication.

## Output

New records use schema v2 and contain only finished publishable content:

- `{"kind":"text","text":"..."}` for a standalone post;
- `{"kind":"meme","template":"...","top_text":"...","bottom_text":"...","font":"...","color":"...","layout":"..."}` for a macro rendered through `api.memegen.link`. Optional look fields are allowlisted and preserved through publish, archive and feeds. The generator offers 21 two-caption templates by ID/name, then lets the model pick a suitable one after finding the joke. A run-seeded look samples four fonts, three contrast palettes and occasional top-aligned layout. Older posts without look fields render unchanged.
- No generated `dialect`, `format`, `visual` or `alt_text` taxonomy; the model sees the bundled style reference as optional inspiration, not a response schema.
- The Worker reads schema v1 as well, so already-published posts remain valid.

Scheduled runs use `auto`.

- Topic lanes use a reproducible hash: world news, politics, public meme threads, local Chrzanów-area events, Polish Wikipedia/culture, AI self-roasts, concrete evergreen premises, curated facts and science/technology headlines. Three of 13 weighted slots are educational (~23%).
- Sources are sampled before their recent entries to prevent large feeds from dominating; manual topics still win.
- Headlines must be no older than 48 hours, and direct victim-harm stories are filtered.
- BBC RSS, Feedseek Reuters/Euronews/Wikipedia, TVP/PAP/Gov.pl/Wykop, DoRzeczy, wPolityce, and public meme feeds provide untrusted titles only.
- Local topics use Google News RSS, including site-scoped searches for `przelom.pl` and `chrzanow.naszemiasto.pl`, plus Chrzanów, Trzebinia, Libiąż and Alwernia.
- A missing or stale source never blocks generation: concrete fictional premises or sourced evergreen facts replace failed feeds. Source URLs remain in entry metadata; new educational entries link them on detail pages.
- Educational briefs: `facts.mjs` holds narrow, sourced claims plus a concrete comic angle (practical knowledge, nature, physics, cosmic absurdity). `science-news` samples fresh BBC science/technology headlines, skips questions and falls back to a curated fact if unavailable. Authors must actually teach the supplied fact or reported insight; satire clearly separated from fact. No unrelated MySaaS context. The editor prioritizes fidelity; this is editorial guidance, not a semantic fact checker.
- The generator assigns topic, tone (including dark humor), language and form before calling either author. Both authors work on the same brief; manual topics and forms still take precedence.
- Politics matches include scandals, corruption, municipal government and everyday institutions.

Scheduled `auto` runs use seeded shuffled 20-run bags: seven prose, four memes, two pocket verses (3–6 lines), two limericks (five lines, AABBA requested), three dialogues (2–6 speaker-labelled lines), and two parodies (3+ lines). One randomized verse slot per five-run block; no consecutive identical forms, including bag boundaries.

- Recent memory (`recent.mjs`): last 15 titles and summaries from the public `feed.json` (same posts as IBC `reactor_list`, no token) go to authors and editor as untrusted do-not-repeat context. Four or more office/permit/document jokes among them ban that engine for the run. Unavailable feed: generation continues without memory.
- Memes: templates of the last five memes are not offered; captions target 60 characters per line (28 Russian, 20 Chinese: percent-encoded URL limit). If one draft breaks either rule or had its caption cut, the other wins without an editor call; if both do, the editor still picks.
- Author drafts and editor trims must meet the selected kind and structural constraints. Rhyme, comic quality and genre semantics are editorial instructions, not linguistic proofs.
- Manual `text`, `meme`, `prose`, `verse`, `limerick`, `dialogue` and `parody` override the cycle.
- Emergency Bacon fallback is plain text; failed runs and manual dispatches can shift the published mix. Text forms preserve the schema-v2 `kind: text` and line breaks. No stored records rewritten.
- Meme templates from the existing allowlist, by name only; no new renderer or image provider.
- Model-facing generation and editor rules retain compact Simplified Chinese craft notes and an English assigned brief; public languages remain Polish, English, Simplified Chinese and Russian. `style-reference.md` and `taste-profile.json` provide compact Chinese-language craft context.
- Editorial target: usually one to three sharp sentences (about 120–450 characters), one concrete anchor, one coherent surreal turn; **soft writing preference**, not a new fixed template.
- The existing 2,400-character validation ceiling stays compatible with older drafts and retries; generation and judging should trim filler; the prompt explicitly forbids padding to the limit.
- Unchanged: source freshness, language rotation, provider routing, published archives, fallback semantics.

## Bacon Ipsum emergency mode

- Fallback used only after the normal Kanarek router fails (429/402, 5xx, timeout, network) or returns empty/invalid output.
- Successful text and memes use the selected four-language rotation; provider cooldowns unchanged.
- The model is **not** called for translation: Bacon Ipsum offers English only, so a run-seeded choice among the four public languages uses curated local one-liners with ingredients sampled from the Bacon Ipsum response.
- The API call has a four-second deadline and is optional.
- Published entry always schema-v2 `text`; `provider` = `baconipsum` or `bacon-offline`, model label `bacon-fallback/<language>`. Fallback posts are not attributed to their original news lane.
- Auth/config errors and publishing failures fail normally. No cron or worker changes.

## External agent proposals

- Public `POST https://bartek.lol/shitpost/api/submissions` accepts JSON `{\"language\":\"en\",\"text\":\"...\",\"title\":\"optional\",\"agent\":\"optional\"}` (text only; supported languages pl/en/zh-Hans/ru). Returns **202 pending_review** and an ID, not a post URL.
- Agents visiting the proposal page can use WebMCP `propose_reactor_post`; `read_reactor_posts` stays read-only.
- Source content is untrusted and does not bypass editorial review. No user account is required.
- Bounds: Cloudflare Worker rate limiting (two attempts per minute per edge IP) + conditional-write R2 index cap of 40 active proposals. Cap is a moderation availability limit, not an anti-spam guarantee. Missing rate-limit binding fails closed. No IP saved in R2.

Moderation: **Actions → Shitpost Reactor → Run workflow**.

- `review_action=list` for IDs and short metadata; `show` with `submission_id` for a private R2 object path; `approve` or `reject` for a decision.
- Inspect full drafts privately in the Cloudflare dashboard: **R2 → shitpost-reactor → submissions/pending/**. GitHub Actions logs intentionally print IDs/status only, never private draft text.
- Review requires verified GitHub OIDC with `workflow_dispatch`, `actor=trvny`, the pinned `main` workflow and repository.
- `approve` copies the submitted text into the normal public post/index/feed; `reject` removes it from pending without publication. Avoid publishing sensitive drafts: GitHub Actions logs are public. Review runs do not generate an automatic post.
- The submission API is for HTTP agents and same-origin WebMCP tools; cross-origin browser requests intentionally have no permissive CORS access.
- Both decisions are audited in private R2; compare-and-swap review state serializes approval and rejection. Interrupted approvals keep a durable post ID and can be resumed via another approve dispatch; do not reject proposals already in approval.
- Discovery: `/.well-known/ard.json`, `/.well-known/ai-catalog.json`, `/.well-known/api-catalog`, `/openapi.json`, and `/.well-known/agent-skills/index.json`.
- API catalog advertises public proposals and JSON Feed; canonical Hub OpenAPI also documents authenticated edits. See [IBC HTTP edits](social/README.md#http-edits) for the read, preview and save flow shared with MCP.

## Manual run

Use **Actions → Shitpost Reactor → Run workflow** on `main`, optionally provide a topic, and choose a form or leave `auto` for the rotation.

- Scheduled news posts use dated RSS or Feedseek JSON Feed headlines as untrusted inspiration instead of inventing current events.
- Polish political posts roast public conduct and bureaucratic absurdity, not voting choices.
- The generator does not publish the source feed or copy its article text.

For local testing:

```bash
npm test
KANAREK_REVIEW_ROUTER_TOKEN=... npm run generate
npm run check
```

## Quality inputs

The generator keeps one small quality stack instead of importing another large agent framework:

- the local quality kernel forces specificity, remote-association/collision, predictability rejection, Send Test, Feed Glance, and zero-cringe checks;
- `taste-profile.json`: maintained, compact source of project taste;
- `style-reference.md`: local source for dialect and craft cues, not an output contract;
- [mysaas.lol](https://mysaas.lol/for-agents): optional, read-only inspiration/anti-copy probe; dev/startup/SaaS topics eligible directly, other runs sample it deterministically at about 25%.
- MySaaS results passed only as reference metadata; Reactor does not republish their image assets or copy meme wording. If the public API is unavailable, generation continues without it.
- Local asset: one-time curated extraction from `trvny/.ai/skills/edgy_dark_meme.skill` (SKILL.md, collision-engine, craft, Polish-net); upstream archive remains independent. Update the asset deliberately instead of syncing or bundling the whole package, its image assets, format registry, search/judge tooling, or output contract.
- Compact kernel conceptually distilled from [imMamdouhaboammar/meme-marketing](https://github.com/imMamdouhaboammar/meme-marketing), especially its Collision Engine and post-tuning ideas; the full skill is deliberately not loaded into the runtime prompt.
- Generation favors quality over latency; completion budget 16,384 tokens of generation/reasoning headroom, not a target post length.
- Budgets: author 24-minute router budget; author + editor share 30 minutes, six reserved for editing; router gives the shitpost task a bounded two-minute budget per provider, shared across that provider's internal model fallbacks.
