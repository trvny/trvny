import { getDigestPosts, latestFirst, publicationPath } from "./digests.ts";
import { REACTOR_HOME_PATH, renderAuthorBadge } from "./shitpost.ts";
import { loadReactorPosts } from "../../worker/reactor-data.js";
import { publicationLang } from "./publication-lang.ts";
import type { HubContext, Post, Shitpost } from "./types.ts";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderTextCard(post: Post, index: number, firstPage = 501): string {
  const path = publicationPath(post);
  if (!path) return "";
  const tags = (post.tags || []).slice(0, 3).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  return `<a class="textitem" href="${path}">
    <div class="textmeta"><b>P${firstPage + index}</b>${escapeHtml(post.date)} · ${escapeHtml(post.kind)}</div>
    <h3 lang="${publicationLang(post.titleLang ?? post.lang)}">${escapeHtml(post.title)}</h3>
    <p lang="${publicationLang(post.lang)}">${escapeHtml(post.summary)}</p>
    <div class="texttags">${tags}</div>
  </a>`;
}

function renderDigestTextCard(post: Post): string {
  const path = publicationPath(post);
  if (!path) return "";
  const tags = (post.tags || []).slice(0, 3).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  return `<article class="textitem textdigest">
    <div class="textmeta"><a class="textdigestcategory" href="/przeglad/">CoCzyDziennik</a><time datetime="${escapeHtml(post.date)}">${escapeHtml(post.date)}</time></div>
    <h3 lang="${publicationLang(post.titleLang ?? post.lang)}"><a class="texttitlelink" href="${path}">${escapeHtml(post.title)}</a></h3>
    <p lang="${publicationLang(post.lang)}">${escapeHtml(post.summary)}</p>
    <div class="texttags">${tags}</div>
  </article>`;
}

function renderShitpostTextCard(post: Shitpost): string {
  const tags = post.tags.slice(0, 3).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  const meta = post.date ? escapeHtml(post.date) : "";
  const caption = escapeHtml(post.excerpt).replaceAll("\n", "<br>");
  return `<article class="textitem textdigest">
    <div class="textmeta"><a class="textdigestcategory" href="${REACTOR_HOME_PATH}">Reactor</a>${renderAuthorBadge(post.ibcAuthor)}${meta}</div>
    <h3 lang="${publicationLang(post.titleLang ?? post.lang)}"><a class="texttitlelink" href="${escapeHtml(post.path)}">${escapeHtml(post.title)}</a></h3>
    ${post.excerpt ? `<p lang="${publicationLang(post.lang)}">${caption}</p>` : ""}
    <div class="texttags">${tags}</div>
  </article>`;
}

type Entry = { type: "text" | "digest"; value: Post } | { type: "shitpost"; value: Shitpost };

function renderTexts(posts: Post[], digests: Post[], shitposts: Shitpost[]): string {
  const articles = posts.filter((post) => publicationPath(post));
  const featured = articles.filter((post) => post.featured === true)
    .sort((a, b) => (a.featureOrder ?? 0) - (b.featureOrder ?? 0));
  const latestDigest = digests.filter((post) => publicationPath(post)).sort(latestFirst)[0];
  const entries: Entry[] = [
    ...articles.filter((post) => post.featured !== true).map((value): Entry => ({ type: "text", value })),
    ...(latestDigest ? [{ type: "digest", value: latestDigest } as Entry] : []),
    ...shitposts.slice(0, 1).map((value): Entry => ({ type: "shitpost", value })),
  ].sort((a, b) => latestFirst(a.value, b.value));
  // Keep exactly one latest digest and Shitpost among the visible cards.
  const required = [
    entries.find((entry) => entry.type === "digest"),
    entries.find((entry) => entry.type === "shitpost"),
  ].filter(Boolean);
  const remaining = entries.filter((entry) => !required.includes(entry));
  const openSlots = 3 - required.length;
  const visible = new Set([...required, ...remaining.slice(0, openSlots)]);
  const hidden = remaining.slice(openSlots, 10 - required.length);
  const featuredControls = featured.length > 1 ? `<div class="rail-controls" id="featuredDots">
    <span class="rail-hint">SWIPE ↔</span>
    <div class="rail-dots" role="group" aria-label="Choose a featured publication">
      ${featured.map((post, index) => `<button type="button" data-slide="${index}" aria-label="P${601 + index} · ${escapeHtml(post.title)}" aria-pressed="${index === 0}">P${601 + index}</button>`).join("")}
    </div>
    <button class="rail-pause" lang="en" type="button" data-rail-toggle aria-label="Pause automatic rotation" hidden>Pause</button>
  </div>` : "";
  const pinned = featured.length ? `<section class="featurehome" aria-labelledby="featuredHeading">
    <h2 id="featuredHeading">P600 · FEATURED</h2>
    <div class="featuregrid" id="featuredRail">${featured.map((post, index) => renderTextCard(post, index, 601)).join("")}</div>
    ${featuredControls}
  </section>` : "";
  const cards = (items: Entry[], offset = 0) => items.map((entry, index) =>
    entry.type === "shitpost"
      ? renderShitpostTextCard(entry.value)
      : entry.type === "digest"
        ? renderDigestTextCard(entry.value)
        : renderTextCard(entry.value, offset + index)
  ).join("");
  const expansion = hidden.length ? `<details class="textexpand">
    <summary class="texttoggle"><span class="textexpandmore">▼ POKAŻ KOLEJNE ${hidden.length}</span><span class="textexpandless">▲ ZWIŃ</span></summary>
    <div class="textgrid">${cards(hidden, 3)}</div>
  </details>` : "";
  return `<section class="texthome" aria-labelledby="textsHeading">
    <div class="labhead">
      <h2 id="textsHeading"><a class="textsheadinglink" href="/teksty/">P500 · TEKSTY</a></h2>
      <a class="textfeed" href="/teksty/feed.xml" title="Kanał Atom">ATOM ↗</a>
    </div>
    <div class="textgrid">${cards(entries.filter((entry) => visible.has(entry)))}</div>
    ${expansion}
    <a class="textsall" href="/teksty/">▶ WSZYSTKIE TEKSTY</a>
  </section>${pinned}`;
}

async function getPosts(context: HubContext): Promise<Post[]> {
  try {
    const url = new URL("/teksty/posts.json", context.request.url);
    const response = await context.env.ASSETS.fetch(url.toString());
    if (!response.ok) return [];
    const posts: unknown = await response.json();
    // Build contract: scripts emit posts.json rows matching the texts
    // collection schema in astro/src/content.config.mjs.
    return Array.isArray(posts) ? (posts as Post[]) : [];
  } catch {
    return [];
  }
}

export async function loadHomePublications(context: HubContext): Promise<string> {
  const [posts, digests, shitposts] = await Promise.all([
    getPosts(context),
    getDigestPosts(context),
    // worker/reactor-data.js contract: normalized Shitpost rows, fixed views.
    loadReactorPosts(context, "home") as Promise<Shitpost[]>,
  ]);
  return renderTexts(posts, digests, shitposts);
}
