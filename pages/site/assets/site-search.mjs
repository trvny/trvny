const ORIGIN = 'https://bartek.lol';
const FREE_ORIGIN = 'https://bartek.travny.workers.dev';
const currentOrigin = () => globalThis.location?.origin === FREE_ORIGIN ? FREE_ORIGIN : ORIGIN;

// Pagefind plain_excerpt omits mark tags but still escapes HTML entities.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
function plainExcerpt(value) {
  return String(value || '').replace(/&(amp|lt|gt|quot|apos|#39|#x27);/g,
    (match, entity) => entity === '#x27' ? "'" : ENTITIES[entity] ?? match);
}

export function normalizeSearchResult(data, origin = currentOrigin()) {
  if (!data || typeof data.url !== 'string') return null;
  try {
    const url = new URL(data.url, ORIGIN);
    if (url.origin !== ORIGIN || url.username || url.password) return null;
    url.pathname = url.pathname.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
    return {
      url: new URL(url.pathname + url.search + url.hash, origin === FREE_ORIGIN ? FREE_ORIGIN : ORIGIN).href,
      title: String(data.meta?.title || url.pathname).slice(0, 180),
      excerpt: plainExcerpt(data.plain_excerpt).slice(0, 300),
    };
  } catch {
    return null;
  }
}

export function createSiteSearch(load = () => import('/pagefind/pagefind.js')) {
  let bundle;
  return async (query, limit = 8) => {
    if (typeof query !== 'string' || query.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 12) {
      throw new Error('Invalid search parameters');
    }
    const needle = query.trim();
    if (needle.length < 2) return [];
    try {
      bundle ??= Promise.resolve().then(load);
      const pagefind = await bundle;
      const { results } = await pagefind.search(needle);
      const data = await Promise.all(results.slice(0, limit).map(result => result.data()));
      return data.map(item => normalizeSearchResult(item)).filter(Boolean);
    } catch (error) {
      bundle = undefined;
      throw error;
    }
  };
}

export const searchHub = createSiteSearch();
