// Shared types for the Pages Functions. Data entering from JSON assets, D1
// rows and request bodies is narrowed at the boundary; these interfaces
// describe what the handlers rely on after those checks.

// Worker bindings from worker/wrangler.jsonc, plus the in-process adapters
// worker/site.js adds (ASSETS, HUB_BACKEND, REACTOR_LOCAL) and the digest
// tokens kept out of the repo (wrangler keep_vars). Optional where the code
// probes with ?. before use.
export interface Env {
  ASSETS: Fetcher;
  DIGEST_DB?: D1Database;
  TVPI_SERVICE?: Fetcher;
  WEATHER_SERVICE?: Fetcher;
  REACTOR_LOCAL?: Fetcher;
  HUB_BACKEND?: Fetcher;
  FEED?: R2Bucket;
  DIGEST_SUBMIT_RATE?: RateLimit;
  DIGEST_PUBLIC_RATE?: RateLimit;
  SUBMISSION_LIMIT?: RateLimit;
  DIGEST_PUBLISH_TOKEN?: string;
  DIGEST_SUBMIT_TOKEN?: string;
  DIGEST_PUBLIC_SUBMISSIONS?: string;
  BLUESKY_HANDLE?: string;
  BLUESKY_PDS?: string;
  BLUESKY_PUBLISH_ENABLED?: string;
  BLUESKY_DIGEST_RELAY_ENABLED?: string;
  BLUESKY_KANAREK_RELAY_ENABLED?: string;
  IBC_AUTH_DIAGNOSTICS?: string;
  IBC_HUB_PUBLISH_ENABLED?: string;
  IBC_HUB_EDIT_ENABLED?: string;
  IBC_DIGEST_PUBLISH_ENABLED?: string;
  IBC_DIGEST_EDIT_ENABLED?: string;
  IBC_DIGEST_PUBLISH_AUTHORS?: string;
}

// Pages Function context as the handlers use it. next is required: every
// handler that calls it runs under the Pages router, which always provides
// it; worker/index.js dispatches without next only to handlers that never
// call it (that caller is plain JS and unchecked here).
export interface HubContext {
  request: Request;
  env: Env;
  params?: Record<string, string | string[]>;
  waitUntil?: (promise: Promise<unknown>) => void;
  next: (input?: Request | string, init?: RequestInit) => Promise<Response>;
}

// One publication card: a /teksty/posts.json row (schema in
// astro/src/content.config.mjs), a digest issue merged in by
// _shared/digests.ts, or a Reactor shitpost. Fields are optional where the
// renderers probe with || / ?? before use.
export interface Post {
  slug: string;
  title: string;
  summary: string;
  date: string;
  updated?: string;
  published?: string;
  kind?: string;
  tags?: string[];
  lang?: string;
  titleLang?: string;
  digest?: boolean;
  runtime?: boolean;
  featured?: boolean;
  featureOrder?: number;
}

// What latestFirst sorts on. date is always present; published/updated may
// be missing (Date.parse of a missing value is NaN, treated as 0).
export interface PostDate {
  published?: string;
  date: string;
  updated?: string;
}

// Normalized Reactor feed entry (_shared/shitpost.ts normalizeShitpostItem).
export interface Shitpost {
  id: string;
  path: string;
  url: string;
  caption: string;
  title: string;
  excerpt: string;
  lang?: string;
  titleLang?: string;
  published: string;
  updated: string;
  date: string;
  tags: string[];
  ibcAuthor?: string;
}

// Row of the static /przeglad/index.json, emitted by
// astro/src/pages/przeglad/index.json.js from the validated digests
// collection. topics/runtime are absent in the static build output; readers
// probe them defensively because merged lists mix static and D1 rows.
export interface StaticDigestItem {
  id: string;
  title: string;
  description: string;
  date: string;
  updated: string;
  topics?: string[];
  runtime?: boolean;
}

// Published issue row mapped from D1 by listPublishedIssues.
export interface DigestIssueListItem {
  id: string;
  date: string;
  title: string;
  description: string;
  published_at: string | null;
  updated: string | null;
  topics: string[];
  runtime: true;
}

// Structural view of the magazine the runtime code reads. The authoritative
// schema is astro/src/lib/digest-schema.mjs (zod); its output type is not
// visible to this program, so parsed data is viewed through this interface.
export interface DigestMagazineSection {
  kind: string;
  title: string;
  cards?: unknown[];
}

export interface DigestMagazine {
  sections?: DigestMagazineSection[];
}

// Validated submission payload (validateDigestMetadata ok branch).
export interface DigestMetadata {
  date: string;
  title: string;
  description: string;
  markdown: string;
  magazine?: DigestMagazine;
}

export type MetadataResult =
  | { ok: true; value: DigestMetadata }
  | { ok: false; error: string };

// Full published issue: D1 row decoded by decodeMagazine. ibc_author /
// edited_by / revision are optional because the moderation detail SELECT does
// not include them.
export interface DigestIssue {
  date: string;
  title: string;
  description: string;
  markdown: string;
  published_at: string | null;
  updated_at: string | null;
  ibc_author?: string | null;
  edited_by?: string | null;
  revision?: number;
  magazine?: DigestMagazine;
  magazineUnavailable?: boolean;
}

// Icon markup parts produced by iconParts / selfhstParts and placed into
// badges by placeIcon.
export interface IconParts {
  keep: string;
  body: string;
  viewBox: string;
}

// Badge specification resolved from a request path. icon is the icon NAME
// until badgeResponse replaces it with placed markup; label/c1/c2 are always
// present by construction in every resolve branch.
export interface BadgeSpec {
  label: string;
  c1: string;
  c2: string;
  src?: "inline" | "oct" | "lobe" | "selfhst";
  icon?: string | null;
  color?: boolean;
  ink?: string;
  tile?: string;
  text?: string;
  value?: string | null;
  valueBg?: string;
  valueText?: string | null;
  credit?: string;
}

// renderBadge options: icon is placed SVG markup (or null), not a name.
export interface RenderBadgeOptions {
  label: string;
  c1: string;
  c2: string;
  tile?: string;
  text?: string;
  icon?: string | null;
  id?: string;
  value?: string | null;
  valueBg?: string;
  valueText?: string | null;
  credit?: string;
}
