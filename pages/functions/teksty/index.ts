import { getDigestPosts, latestFirst, publicationPath } from "../_shared/digests.ts";
import { REACTOR_HOME_PATH, renderAuthorBadge } from "../_shared/shitpost.ts";
import { loadReactorPosts } from "../../worker/reactor-data.js";
import { publicationLang } from "../_shared/publication-lang.ts";
import type { HubContext, Post, Shitpost } from "../_shared/types.ts";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderShitpostCard(post: Shitpost): string {
  const tags = post.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
  const meta = post.date ? `<div class="meta">${renderAuthorBadge(post.ibcAuthor)} ${escapeHtml(post.date)}</div>` : "";
  const caption = escapeHtml(post.excerpt).replaceAll("\n", "<br>");
  return `<a class="card" href="${REACTOR_HOME_PATH}">
<span class="go">REACTOR ↗</span>
${meta}
<h2 lang="${publicationLang(post.titleLang ?? post.lang)}">${escapeHtml(post.title)}</h2>
${post.excerpt ? `<p lang="${publicationLang(post.lang)}">${caption}</p>` : ""}
<div class="tags">${tags}</div>
</a>`;
}

export async function onRequest(context: HubContext): Promise<Response> {
  const asset = context.env.ASSETS.fetch(context.request);
  // worker/reactor-data.js contract: normalized Shitpost rows, fixed views.
  const latestShitpost = loadReactorPosts(context, "latest") as Promise<Shitpost[]>;
  const response = await asset;
  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !contentType.includes("text/html")) return response;

  let timer: number | null = null;
  const deadline = new Promise<Post[]>(resolve => {
    timer = setTimeout(() => { console.warn("digest_lookup_timeout"); resolve([]); }, 4000);
  });
  const [[shitpost], digests] = await Promise.all([latestShitpost,
    Promise.race([getDigestPosts(context), deadline]).finally(() => clearTimeout(timer))]);
  const newest = digests.sort(latestFirst)[0];
  const latest = newest?.runtime ? newest : null;
  const rewriter = new HTMLRewriter();
  if (latest) rewriter.on(".digest-card", {
    element(element) {
      const date = escapeHtml(latest.date);
      element.setInnerContent('<div class="meta"><a class="digest-archive" href="/przeglad/">CoCzyDziennik · ARCHIWUM ›</a> · <time datetime="' + date + '">' + date + '</time></div><h2 lang="pl"><a href="' + publicationPath(latest) + '">' + escapeHtml(latest.title) + '</a></h2><p lang="pl">' + escapeHtml(latest.summary) + '</p>', { html: true });
    },
  });
  if (shitpost) rewriter.on("#text-list", {
    element(element) {
      element.before(renderShitpostCard(shitpost), { html: true });
    },
  });
  return latest || shitpost ? rewriter.transform(response) : response;
}
