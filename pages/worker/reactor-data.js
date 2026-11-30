import { readShitposts } from '../functions/_shared/shitpost.js';
import { latestFirst } from '../functions/_shared/digests.js';
import { serviceFetch } from '../functions/_shared/service-fetch.js';
import { loadPrivateJson } from '../functions/_shared/hub-backend.js';

export const REACTOR_DATA_PATH = '/__hub/reactor';
const VIEWS = {
  home: { limit: 1, compare: latestFirst },
  latest: { limit: 1 },
  feed: { limit: 50 },
};

function readReactor(context, view) {
  const { limit, compare } = VIEWS[view];
  return readShitposts(serviceFetch(context, 'REACTOR_SERVICE'), limit, compare);
}

export async function reactorDataResponse(context) {
  const view = new URL(context.request.url).searchParams.get('view');
  if (!Object.hasOwn(VIEWS, view)) return new Response('Invalid view', { status: 400 });
  const posts = await readReactor(context, view);
  return Response.json(posts ?? [], {
    status: posts === null ? 503 : 200,
    headers: { 'cache-control': 'no-store' },
  });
}

// Fixed views; retain the existing publication/updated sort semantics.
export function loadReactorPosts(context, view = 'feed', timeoutMs = 4000) {
  if (!Object.hasOwn(VIEWS, view)) throw new Error('Invalid Reactor view');
  return loadPrivateJson(context, {
    path: REACTOR_DATA_PATH + '?view=' + view,
    local: async ctx => (await readReactor(ctx, view)) ?? [],
    valid: data => Array.isArray(data) && data.length <= VIEWS[view].limit,
    empty: [],
    timeoutMs,
  });
}
