import { FetchState, pages } from 'astro/fetch';
import { cf } from '@astrojs/cloudflare/fetch';
import { createWorker } from '../worker.mjs';

// Existing router owns methods, redirects, R2, OIDC, feeds and response headers.
export default createWorker(async (request, view, env, ctx) => {
  const state = new FetchState(request);
  const asset = await cf(state, env, ctx);
  if (asset) return asset;
  state.locals.reactor = view;
  return pages(state);
});
