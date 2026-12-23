import { ORIGIN } from "./page-seo.ts";
import { publicationLang } from "./publication-lang.ts";
import { POST_ID } from "../../reactor/urls.mjs";
import { authorBadge } from "../../reactor/social/authors.mjs";
import type { Shitpost } from "./types.ts";

const SHITPOST_ORIGIN = "https://shitpost.bartek.lol";
const WORKER_ORIGIN = "https://shitpost-reactor.travny.workers.dev";
export const REACTOR_HOME_PATH = "/shitpost/";
export const SHITPOST_FEED_URL = `${ORIGIN}${REACTOR_HOME_PATH}feed.json`;
const SOURCE_ORIGINS = new Set([SHITPOST_ORIGIN, WORKER_ORIGIN]);
const UNDATED_UPDATED = "1970-01-01T00:00:00.000Z";
const MAX_SOURCE_ITEMS = 500;

function parseTimestamp(value: unknown): string {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function postUrl(value: unknown): { href: string; path: string } | null {
  let url: URL;
  try {
    url = new URL(String(value || ""));
  } catch {
    return null;
  }

  const path = url.origin === ORIGIN && url.pathname.startsWith(REACTOR_HOME_PATH)
    ? url.pathname.slice(REACTOR_HOME_PATH.length - 1)
    : SOURCE_ORIGINS.has(url.origin) ? url.pathname : "";
  if (url.username || url.password || (!path.startsWith("/posts/") || !POST_ID.test(path.slice(7)))) return null;
  url.search = "";
  url.hash = "";
  return { href: url.href, path };
}

function normalizeShitpostItem(raw: unknown): Shitpost | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const sourceUrl = postUrl(item.url || item.id);
  if (!sourceUrl) return null;
  const sourceId = postUrl(item.id);
  const id = sourceId?.path === sourceUrl.path ? sourceId.href : sourceUrl.href;
  const path = REACTOR_HOME_PATH + sourceUrl.path.slice(1);

  const caption = String(item.summary || item.title || "").trim();
  if (!caption) return null;
  const title = String(item.title || caption.split(/\r?\n/u)[0]).replace(/\s+/gu, " ").trim().slice(0, 120);
  const lines = caption.split(/\r?\n/u);
  const first = lines[0].replace(/\s+/gu, " ").trim();
  const firstTitle = first.length <= 120 ? first : `${first.slice(0, 117)}...`;
  const excerpt = firstTitle === title ? lines.slice(1).join("\n").trim() : caption;

  const published = parseTimestamp(item.date_published);
  const modified = parseTimestamp(item.date_modified);
  // Atom requires updated; stable sentinel for genuinely undated source entries.
  const updated = modified || published || UNDATED_UPDATED;

  const rawTags: unknown[] = Array.isArray(item.tags) ? item.tags : [];
  const tags = rawTags
    .filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()) && !/^(?:shitpost|text|meme)$/iu.test(tag.trim()))
    .slice(0, 4)
    .map((tag) => tag.trim());

  const lang = publicationLang(item.language);
  const author: unknown = item._ibc_author;
  const badge = authorBadge(author);
  // authorBadge only answers for string authors, so the typeof check below
  // never changes which items keep their byline.
  const ibcAuthor = badge && typeof author === "string" && sourceUrl.path.startsWith("/posts/ibc-" + author + "-") ? author : null;
  return {
    id,
    path,
    url: ORIGIN + path,
    caption,
    title,
    excerpt,
    ...(lang !== "und" ? { lang } : {}),
    published,
    updated,
    date: (published || modified).slice(0, 10),
    tags,
    ...(ibcAuthor ? { ibcAuthor } : {}),
  };
}

// Null distinguishes an unavailable feed from a valid empty feed.
export async function readShitposts(
  fetchImpl: typeof fetch = fetch,
  limit = 50,
  compare: (a: Shitpost, b: Shitpost) => number = (a, b) => b.updated.localeCompare(a.updated),
): Promise<Shitpost[] | null> {
  try {
    const response = await fetchImpl(SHITPOST_FEED_URL, {
      headers: { accept: "application/feed+json, application/json" },
      cf: { cacheEverything: true, cacheTtl: 300 },
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) {
      console.warn("shitpost_feed_unavailable", { reason: "http", status: response.status });
      return null;
    }
    const feed = (await response.json()) as Record<string, unknown> | null;
    if (!feed || !Array.isArray(feed.items)) {
      console.warn("shitpost_feed_unavailable", { reason: "invalid_feed" });
      return null;
    }

    const count = Math.max(0, Math.min(100, Math.trunc(limit) || 0));
    if (count === 0) return [];

    // Source feed is newest-first. Bound CPU even if its archive grows.
    const newestByUrl = new Map<string, Shitpost>();
    for (const item of feed.items.slice(0, MAX_SOURCE_ITEMS)) {
      const post = normalizeShitpostItem(item);
      if (!post) continue;
      const previous = newestByUrl.get(post.url);
      if (!previous || post.updated > previous.updated) newestByUrl.set(post.url, post);
    }

    return [...newestByUrl.values()]
      .sort(compare)
      .slice(0, count);
  } catch {
    console.warn("shitpost_feed_unavailable", { reason: "request_or_json" });
    return null;
  }
}

export async function getShitposts(
  fetchImpl?: typeof fetch,
  limit?: number,
  compare?: (a: Shitpost, b: Shitpost) => number,
): Promise<Shitpost[]> {
  return (await readShitposts(fetchImpl, limit, compare)) ?? [];
}

export async function getLatestShitpost(fetchImpl: typeof fetch = fetch): Promise<Shitpost | null> {
  return (await getShitposts(fetchImpl, 1))[0] || null;
}

// Fixed canonical URLs and labels; never render feed-provided HTML or image URLs.
export function renderAuthorBadge(author: unknown): string {
  const badge = authorBadge(author);
  return badge ? `<img src="${badge.url}" alt="${badge.name}" height="22" style="height:22px;width:auto;vertical-align:middle" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : "";
}
