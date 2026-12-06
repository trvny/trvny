# TRAVNY Astro

[![travny pages CI](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/travny-pages.yml) [![Astro](https://img.shields.io/badge/Astro-BC52EE?logo=astro&logoColor=white&style=flat-square)](https://astro.build/) [![MDX](https://img.shields.io/badge/MDX-F9AC00?logo=mdx&logoColor=white&style=flat-square)](https://mdxjs.com/)

> **Agent entry:** New issues: runtime inbox API. Historical issues: `src/content/digests/`. See publishing contract below.
> **Validate:** `cd pages/astro && npm ci && npm run build` (or `npm run check` for Astro types).
> **Boundary:** additive output to the existing Worker hub, **one** shared `/teksty/feed.xml`; no Git commits for new digest content.

Incremental Astro 7 + MDX lab pages under **/lab/** and Markdown CoCzyDziennik issues under **/przeglad/**, both served by Worker `bartek`. Quarto renders remain on the existing pipeline. Astro renders Lab navigation and English `lang`; the compiled Functions router preserves `Content-Language`.

Run from `pages/astro`:

```sh
npm ci
npm run dev
npm run build
```

Home, Teksty, Papagenerator, TV and the badge catalogue: native static Astro routes in `src/pages/`; browser runtime stays local. The hub build copies rendered entries and the Lab, digest and `_astro/` assets into `site/`. Keep Astro output in `astro/dist/`. The radio player persists across those routes. `src/components/RadioPanel.astro` owns its markup; `src/lib/home-schema.json` owns hub structured data and creator identity reused by Token Worldcup.

## Roadmap

One maintained backlog: [Lab field notes](src/pages/lab/field-notes.mdx)
([live notebook](https://bartek.lol/lab/field-notes/)). Ideas, not shipped features.

No new Worker, feed pipeline or duplicated source of truth.

## CoCzyDziennik publishing

New issues: D1 `coczydziennik`, one record per submission, atomic status change.
No content commits, PR, build or second feed. Existing Astro issues: immutable
historical sources; original paths and Atom IDs retained. Never add duplicate dates.

### Send

Open `https://bartek.lol/przeglad/inbox/` or POST to
`https://bartek.lol/api/przeglad/submissions` (moderation) or
`https://bartek.lol/api/przeglad/publish` (owner, immediate).
Authorization: `Bearer <token>`. Content-Type: `text/markdown`.

```text
coczydziennik-v1
{"date":"2026-12-06","title":"CoCzyDziennik","description":"Summary"}
---
## News

Verified facts and [source](https://example.com/).
```

JSON alternative: `{date,title,description,markdown}`. UTF-8. 128 KiB request,
100 KiB Markdown. Safe GFM, no HTML execution. No MDX or magazine frontmatter
for runtime issues yet. Direct source links; verify dates and claims; strip
private/account-specific details and chat citation markers. Identical retries
return existing receipt; conflicting published dates return 409.

Owner: GET `/api/przeglad/submissions` (pending only), GET
`/api/przeglad/submissions/{id}` (full Markdown); POST
`/api/przeglad/submissions/{id}/approve` or `/reject`. Pending cap: 100.
WebMCP `prepare_coczydziennik_submission` on inbox fills textarea only;
operator supplies token and submits manually.

### One-time deployment

Existing Worker `bartek`, binding `DIGEST_DB`. Apply
`pages/worker/migrations/0001_coczydziennik.sql` before deployment.
Set distinct high-entropy Worker secrets `DIGEST_PUBLISH_TOKEN` (owner) and
`DIGEST_SUBMIT_TOKEN` (optional guest, moderation only). Never put secrets in
content, repo, URL or model prompt. API fails closed without owner token.
No anonymous submissions. Rotate tokens independently.

Verify permalink, archive, JSON/Markdown, latest home and Teksty card, shared
Atom feed (latest 100 by update). No per-issue sitemap entries. Preserve
historical Astro source files and shared feed. Code/schema changes retain PR gates.

### Historical magazine format

Keep one Markdown file. Add structured data; Astro owns rendering. Legacy issues
without `magazine` remain unchanged. Supported media: verified HTTPS images,
GIFs, direct video files, official source embeds, or original local assets in `pages/astro/public/przeglad/assets/`.
Use media only with permission or a known reuse basis. Credit creator and link
original source. Do not invent asset URLs, copy unlicensed images, or hotlink
restricted media. No raw embed HTML, third-party scripts in the parent page, or autoplay.

```yaml
magazine:
  cover:
    src: "/przeglad/assets/editorial-cover.svg"
    alt: "Accessible caption"
    credit: "Creator / license"
    source: "https://example.org/source"
  stats:
    - label: "Distance"
      value: "25.9 billion km"
  sections:
    - kind: freebies
      title: "Freebies"
      cards:
        - title: "Game title"
          body: "Claim requirements and region."
          price: "0 PLN"
          previousPrice: "49 PLN"
          deadline: "Until 20 November, 17:00 CET (at publication)"
          links:
            - label: "Official store"
              url: "https://example.org/store"
```

Section types: `news`, `memes`, `freebies`, `cars`, `timeline`, `data`,
`poland`, `world`, `science`, `ai`, `games`,
`football`, `music`, `film`, `local`, `weather`, `gallery`.
Cards: `title`, optional `body`, `media` (same as cover, optional
`kind: video`), `price`, `previousPrice`, `deadline`, `facts` (label/value
pairs), `links` (label/url). Sections accept optional `intro`, `note`,
`chart` (title, unit, items with label and nonnegative numeric value).
Optional magazine-wide `note`. Body text is plain, not executable Markdown.
Move content into cards rather than repeating it in the Markdown body. Cards
appear after body in listed order; cover and stats appear before body.
Treat prices and deadlines as snapshots, not live availability. Prefer real
meme media, licensed photos, original infographics and official store artwork;
if unavailable, use source links and text rather than invented images.

### Editorial kit

Start from [examples/digest-issue.md](examples/digest-issue.md). Copy useful
blocks, replace placeholders, remove unused ones. Never publish the template.

- Section layout: grid (default), list, feature (first card full width).
- Card extras: kicker, quote (text/attribution), score (home/away/result/detail),
  gallery (media list). Sections also support gallery and table (title,
  columns, rows). Chart source: label/url.
- Media aspect: wide, square, portrait. Video requires transcript describing
  meaningful audio and visuals. No autoplay. Local SVG icons for every kind.
- Generic cover: /przeglad/assets/editorial-cover.svg, editorial art, not a
  photograph. Use real, verified, credited media when available.
- Local assets in Astro public's przeglad/assets/; shared dev/build URLs.
- Timeline recaps may intentionally summarize article facts. No duplicated
  full sections. Do not pass off stock photos as actual listings.

### Source embeds

Use the existing media field with `kind: embed`, original public source URL,
alt and credit. Renderer constructs official players; no iframe HTML, APIs,
dependency or per-issue code. Supported source links:

- YouTube watch, shorts, live and youtu.be (privacy-enhanced player).
- Vimeo public numeric video URL.
- TikTok full post URL (video or photo; resolve short links first).
- Spotify track, album, playlist, episode, show, artist.

```yaml
media:
  kind: embed
  src: "https://www.youtube.com/watch?v=M7lc1UVf-VE"
  alt: "Describe the actual video"
  credit: "Original channel"
```

Omit `aspect` for embeds; each player has provider-specific dimensions.
External player loads only after reader clicks; original link always visible.
Use platform-provided embedding when enabled. Summarize important information
in text and link unsupported, restricted or removed posts instead. No arbitrary
iframes or remote script injection. Embed playback and availability depend on
the provider; no guarantee of playback of restricted content.

References: [YouTube](https://developers.google.com/youtube/player_parameters),
[Vimeo](https://help.vimeo.com/hc/en-us/articles/12426259908881-How-to-embed-my-video/),
[TikTok](https://developers.tiktok.com/docs/en/embed-player),
[Spotify](https://developer.spotify.com/documentation/embeds/tutorials/creating-an-embed).

One Markdown commit per edition; no per-issue code, CSS, workflow or feed changes.
