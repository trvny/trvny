import { getDigestPosts, publicationPath } from "../_shared/digests.ts";
import { loadReactorPosts } from "../../worker/reactor-data.js";
import type { HubContext, Post, Shitpost } from "../_shared/types.ts";

function escapeXml(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "") // skipcq: JS-0004 — XML-invalid characters
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function getPosts(context: HubContext): Promise<Post[]> {
  const url = new URL("/teksty/posts.json", context.request.url);
  const response = await context.env.ASSETS.fetch(url.toString());
  if (!response.ok) throw new Error(`posts.json: ${response.status}`);
  const posts: unknown = await response.json();
  if (!Array.isArray(posts) || posts.length === 0) throw new Error("posts.json is empty");
  // Build contract: scripts emit posts.json rows matching the texts
  // collection schema in astro/src/content.config.mjs.
  return posts as Post[];
}

function renderEntry(post: Post): string {
  const path = publicationPath(post);
  const href = `https://bartek.lol${path}`;
  // Stable Atom IDs, not navigation URLs. Preserve across host migrations.
  const id = post.digest === true ? `https://travny.pages.dev${path}` : `https://bartek.lol/teksty/${encodeURIComponent(post.slug)}/`;
  const categories = (post.tags || [])
    .map((tag) => `    <category term="${escapeXml(tag)}"/>`)
    .join("\n");
  const summary = escapeXml(`<p>${escapeXml(post.summary)}</p>`);
  const lang = post.lang === "en" ? "en" : "pl";
  return `  <entry xml:lang="${lang}">
    <title>${escapeXml(post.title)}</title>
    <id>${id}</id>
    <link rel="alternate" href="${href}"/>
    <updated>${escapeXml(post.updated)}</updated>
${categories}
    <summary type="html">${summary}</summary>
  </entry>`;
}

function renderShitpostEntry(post: Shitpost): string {
  const title = post.title;
  const publishedLine = post.published ? `    <published>${escapeXml(post.published)}</published>\n` : "";
  const categories = post.tags
    .map((tag) => `    <category term="${escapeXml(tag)}"/>`)
    .join("\n");
  return `  <entry xml:lang="${escapeXml(post.lang || "pl")}">
    <title>${escapeXml(title)}</title>
    <id>${escapeXml(post.id)}</id>
    <link rel="alternate" href="${escapeXml(post.url)}"/>
${publishedLine}    <updated>${escapeXml(post.updated)}</updated>
    <author><name>TRAVNY</name></author>
    <source><id>https://bartek.lol/shitpost/</id><title>Reactor</title></source>
${categories}
    <summary type="text">${escapeXml(post.caption)}</summary>
  </entry>`;
}

function latestUpdated(entries: { updated?: string }[]): string {
  return new Date(entries.reduce((latest, entry) => {
    const time = Date.parse(String(entry.updated || ""));
    return Number.isFinite(time) && time > latest ? time : latest;
  }, 0)).toISOString();
}

async function feedResponse(context: HubContext, headOnly = false): Promise<Response> {
  try {
    const [posts, digests, shitposts] = await Promise.all([
      getPosts(context),
      getDigestPosts(context),
      // worker/reactor-data.js contract: normalized Shitpost rows, fixed views.
      loadReactorPosts(context) as Promise<Shitpost[]>,
    ]);
    const entries = [
      ...[...posts, ...digests].filter((post) => publicationPath(post)).map((post) => ({ updated: post.updated, xml: renderEntry(post) })),
      ...shitposts.map((post) => ({ updated: post.updated, xml: renderShitpostEntry(post) })),
    // A missing updated parses as NaN either way, so ?? "" keeps the order.
    ].sort((a, b) => Date.parse(b.updated ?? "") - Date.parse(a.updated ?? "")).slice(0, 100);
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>TRAVNY · Teksty i Reactor</title>
  <subtitle>Essays, experiments, daily editions and Reactor entries.</subtitle>
  <id>https://bartek.lol/teksty/</id>
  <link rel="alternate" href="https://bartek.lol/teksty/"/>
  <link rel="self" type="application/atom+xml" href="https://bartek.lol/teksty/feed.xml"/>
  <updated>${escapeXml(latestUpdated(entries))}</updated>
  <author><name>TRAVNY</name></author>
${entries.map((entry) => entry.xml).join("\n")}
</feed>
`;
    return new Response(headOnly ? null : xml, {
      headers: {
        "content-type": "application/atom+xml; charset=utf-8",
        "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=900",
      },
    });
  } catch (error) {
    const message = `Feed unavailable: ${error instanceof Error ? error.message : "unknown error"}\n`;
    return new Response(headOnly ? null : message, {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

export function onRequestGet(context: HubContext): Promise<Response> {
  return feedResponse(context);
}

export function onRequestHead(context: HubContext): Promise<Response> {
  return feedResponse(context, true);
}
