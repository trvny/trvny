import { getDigestPosts, latestFirst, publicationPath } from "./_shared/digests.js";
import { getShitposts, REACTOR_HOME_URL } from "./_shared/shitpost.js";
import { serviceFetch } from "./_shared/service-fetch.js";
import { publicationLang } from "./_shared/publication-lang.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderTextCard(post, index, firstPage = 501) {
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

function renderDigestTextCard(post) {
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

function renderShitpostTextCard(post) {
  const tags = post.tags.slice(0, 3).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  const meta = post.date ? escapeHtml(post.date) : "";
  const caption = escapeHtml(post.excerpt).replaceAll("\n", "<br>");
  return `<article class="textitem textdigest">
    <div class="textmeta"><a class="textdigestcategory" href="${REACTOR_HOME_URL}">Reactor</a>${meta}</div>
    <h3 lang="${publicationLang(post.titleLang ?? post.lang)}"><a class="texttitlelink" href="${escapeHtml(post.url)}">${escapeHtml(post.title)}</a></h3>
    ${post.excerpt ? `<p lang="${publicationLang(post.lang)}">${caption}</p>` : ""}
    <div class="texttags">${tags}</div>
  </article>`;
}

function renderTexts(posts, digests, shitposts) {
  const latestDigest = digests.filter((post) => publicationPath(post)).sort(latestFirst)[0];
  const entries = [
    ...posts.filter((post) => publicationPath(post)).map((value) => ({ type: "text", value })),
    ...(latestDigest ? [{ type: "digest", value: latestDigest }] : []),
    ...shitposts.slice(0, 1).map((value) => ({ type: "shitpost", value })),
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
  const featured = posts.filter((post) => post.featured === true);
  const pinned = featured.length ? `<section class="featurehome" aria-labelledby="featuredHeading"><div class="labhead"><h2 id="featuredHeading">P600 · FEATURED</h2></div><div class="featuregrid">${featured.map((post, index) => renderTextCard(post, index, 601)).join("")}</div></section>` : "";
  const cards = (items, offset = 0) => items.map((entry, index) =>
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

async function getPosts(context) {
  try {
    const url = new URL("/teksty/posts.json", context.request.url);
    const response = await context.env.ASSETS.fetch(url.toString());
    if (!response.ok) return [];
    const posts = await response.json();
    return Array.isArray(posts) ? posts : [];
  } catch {
    return [];
  }
}

export async function onRequest(context) {
  const [response, posts, digests, shitposts] = await Promise.all([
    context.env.ASSETS.fetch(context.request),
    getPosts(context),
    getDigestPosts(context),
    getShitposts(serviceFetch(context, "REACTOR_SERVICE"), 1, latestFirst),
  ]);
  const contentType = response.headers.get("content-type") || "";

  if (!response.ok || !contentType.includes("text/html")) {
    return response;
  }

  return new globalThis.HTMLRewriter()
    .on(".fastext", {
      element(element) {
        element.before(renderTexts(posts, digests, shitposts), { html: true });
      },
    })
    .transform(response);
}
