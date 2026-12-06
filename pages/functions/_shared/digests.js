export async function getDigestPosts(context) {
  let staticItems = [];
  try {
    const url = new URL('/przeglad/index.json', context.request.url);
    const response = await context.env.ASSETS.fetch(url.toString());
    if (response.ok) {
      const items = await response.json();
      if (Array.isArray(items)) staticItems = items;
    }
  } catch { console.warn("digest_index_unavailable"); }
  const staticPosts = staticItems.filter((item) =>
      item && /^\d{4}-\d{2}-\d{2}$/.test(item.id)
      && typeof item.title === 'string' && item.title.trim()
      && typeof item.description === 'string' && item.description.trim()
      && typeof item.date === 'string' && Number.isFinite(Date.parse(item.date))
      && (item.updated === undefined || (typeof item.updated === 'string' && Number.isFinite(Date.parse(item.updated))))
    ).map((item) => ({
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
  let runtimePosts = [];
  try {
    if (context.env?.DIGEST_DB?.prepare) {
      const { listPublishedIssues } = await import('./digest-runtime.js');
      runtimePosts = (await listPublishedIssues(context.env)).map((issue) => ({
        slug: issue.id,
        title: issue.title,
        summary: issue.description,
        date: issue.date,
        runtime: true,
        updated: new Date(issue.updated || issue.published_at).toISOString(),
        kind: 'PRZEGLĄD',
        tags: ['CoCzyDziennik'],
        lang: 'pl',
        digest: true,
      }));
    }
  } catch { console.warn("digest_runtime_unavailable"); }
  const byDate = new Map(staticPosts.map(post => [post.slug, post]));
  for (const post of runtimePosts) if (!byDate.has(post.slug)) byDate.set(post.slug, post);
  return [...byDate.values()];
}

export function publicationPath(post) {
  const slug = String(post.slug || '');
  if (!/^[a-z0-9-]+$/.test(slug)) return '';
  return `/${post.digest === true ? 'przeglad' : 'teksty'}/${slug}/`;
}

// Publication timestamp where available, date otherwise. Edits break ties.
export function latestFirst(first, second) {
  return (Date.parse(second.published || second.date) || 0) - (Date.parse(first.published || first.date) || 0)
    || (Date.parse(second.updated) || 0) - (Date.parse(first.updated) || 0);
}
