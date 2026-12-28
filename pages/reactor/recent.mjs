import { READER_URL } from './urls.mjs';

// Same posts as the IBC `reactor_list` tool, without its credential.
export const RECENT_FEED_URL = READER_URL + '/feed.json';
export const RECENT_POSTS = 15;
export const RECENT_TEMPLATES = 5;
const MAX_FEED_CHARS = 2_000_000;
const FETCH_TIMEOUT_MS = 8_000;
const BUREAUCRACY_LIMIT = 4;
const BUREAUCRACY = /urz[ąeę]d|wnios(?:ek|k)|zezwoleni|pozwoleni|rozporządzeni|\b(?:zus|ceidg|memos?|(?<!(?:home|post|box) )offices?)\b|\b(?:municipal|council|document|permit|licen[cs]|directive|ordinance|bureau)|мэри|лиценз|протокол|распоряж|постановлен|документ|市政|许可|登记|注册|公文|规定|决议|方针/iu;

const clean = (value, max) => (typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '');

export function parseRecentPosts(payload) {
  if (!Array.isArray(payload?.items)) return [];
  return payload.items.flatMap((item) => {
    const title = clean(item?.title, 120);
    const text = clean(item?.summary, 160);
    if (!title && !text) return [];
    const template = /^https:\/\/api\.memegen\.link\/images\/([a-z0-9-]+)\//u.exec(item.image ?? '')?.[1];
    return [{ title, text, ...(template ? { template } : {}) }];
  });
}

// Optional memory: an unavailable feed never blocks generation.
export async function loadRecentPosts({ fetchImpl = fetch, url = RECENT_FEED_URL, onDiagnostic = null } = {}) {
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/feed+json', 'user-agent': 'trvny-shitpost-reactor/1' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('http_' + response.status);
    const body = await response.text();
    if (body.length > MAX_FEED_CHARS) throw new Error('oversize');
    return parseRecentPosts(JSON.parse(body));
  } catch (error) {
    onDiagnostic?.({ event: 'recent_posts_failed', reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' });
    return [];
  }
}

export function recentMemory(posts = []) {
  const latest = posts.slice(0, RECENT_POSTS);
  return {
    posts: latest.map(({ title, text }) => ({ title, text })),
    templates: [...new Set(posts.flatMap((post) => post.template ?? []).slice(0, RECENT_TEMPLATES))],
    bureaucracyOverused: latest.filter((post) => BUREAUCRACY.test(post.title + ' ' + post.text)).length >= BUREAUCRACY_LIMIT,
  };
}
