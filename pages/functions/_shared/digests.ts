import type { HubContext, Post, PostDate, StaticDigestItem } from "./types.ts";

const INDEX_ID_RE = /^\d{4}-\d{2}-\d{2}$/;

// Acceptance checks for /przeglad/index.json rows, mirroring the original
// inline filter exactly (String() around id keeps RegExp.test's ToString
// coercion). The predicate records the shape the map step relies on; the file
// is build output (astro/src/pages/przeglad/index.json.js) whose rows carry
// string id/title/description/date/updated by construction.
function isDigestIndexItem(value: unknown): value is StaticDigestItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return INDEX_ID_RE.test(String(item.id))
    && typeof item.title === "string" && Boolean(item.title.trim())
    && typeof item.description === "string" && Boolean(item.description.trim())
    && typeof item.date === "string" && Number.isFinite(Date.parse(item.date))
    && (item.updated === undefined || (typeof item.updated === "string" && Number.isFinite(Date.parse(item.updated))));
}

// Static index read; failures degrade to an empty list with a warning.
async function readStaticItems(context: HubContext): Promise<unknown[]> {
  try {
    const url = new URL('/przeglad/index.json', context.request.url);
    const response = await context.env.ASSETS.fetch(url.toString());
    if (response.ok) {
      const items: unknown = await response.json();
      if (Array.isArray(items)) return items;
    }
  } catch { console.warn("digest_index_unavailable"); }
  return [];
}

// D1 published issues; failures degrade to an empty list with a warning.
async function readRuntimePosts(context: HubContext): Promise<Post[]> {
  try {
    if (context.env?.DIGEST_DB?.prepare) {
      const { listPublishedIssues } = await import('./digest-runtime.ts');
      return (await listPublishedIssues(context.env)).map((issue) => ({
        slug: issue.id,
        title: issue.title,
        summary: issue.description,
        date: issue.date,
        runtime: true,
        // Published rows always carry both timestamps (set by the publish
        // UPDATE); new Date(null) would silently become the epoch.
        updated: new Date((issue.updated || issue.published_at) as string).toISOString(),
        kind: 'PRZEGLĄD',
        tags: ['CoCzyDziennik'],
        lang: 'pl',
        digest: true,
      }));
    }
  } catch { console.warn("digest_runtime_unavailable"); }
  return [];
}

export async function getDigestPosts(context: HubContext): Promise<Post[]> {
  // The static index fetch and the D1 read are independent; run them together.
  const [staticItems, runtimePosts] = await Promise.all([readStaticItems(context), readRuntimePosts(context)]);
  const staticPosts: Post[] = staticItems.filter(isDigestIndexItem).map((item) => ({
    slug: item.id,
    title: item.title,
    summary: item.description,
    date: item.date.slice(0, 10),
    updated: new Date(item.updated ?? item.date).toISOString(),
    kind: 'PRZEGLĄD',
    tags: ['CoCzyDziennik'],
    lang: 'pl',
    digest: true,
  }));
  const byDate = new Map<string, Post>(staticPosts.map(post => [post.slug, post]));
  for (const post of runtimePosts) if (!byDate.has(post.slug)) byDate.set(post.slug, post);
  return [...byDate.values()];
}

export function publicationPath(post: { slug?: unknown; digest?: unknown }): string {
  const slug = String(post.slug || '');
  if (!/^[a-z0-9-]+$/.test(slug)) return '';
  return `/${post.digest === true ? 'przeglad' : 'teksty'}/${slug}/`;
}

// Publication timestamp where available, date otherwise. Edits break ties.
// A missing updated parses as NaN either way (Date.parse(undefined) and
// Date.parse("") are both NaN), so ?? "" keeps the original ordering.
export function latestFirst(first: PostDate, second: PostDate): number {
  return (Date.parse(second.published || second.date) || 0) - (Date.parse(first.published || first.date) || 0)
    || (Date.parse(second.updated ?? "") || 0) - (Date.parse(first.updated ?? "") || 0);
}
