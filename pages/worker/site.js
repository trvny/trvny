import pages from './dist/functions/index.js';
import backend from './index.js';
import { ORIGIN } from '../functions/_shared/page-seo.js';
import { REACTOR_HOME_PATH } from '../functions/_shared/shitpost.js';
import { handleSocialRequest } from '../reactor/social/mcp.mjs';
import { editorialApi } from '../reactor/social/editorial-api.mjs';
import { isOAuthRoute, handleOAuth } from '../reactor/social/oauth.mjs';
import editorialSkill from './dist/ibc-skill.mjs';
import { scheduleSocialRelay } from '../reactor/social/relay.mjs';

const ROOT = REACTOR_HOME_PATH.slice(0, -1);
const FREE_ORIGIN = 'https://bartek.travny.workers.dev';

async function runReactor(request, env, ctx) {
  const { default: reactor } = await import('./dist/reactor-entry.mjs');
  // Reactor SSR owns its HTML, icons and inline CSS. Do not resolve
  // unprefixed Astro routes against unrelated Hub static assets.
  const ASSETS = { fetch: async () => new Response(null, { status: 404 }) };
  return reactor.fetch(request, { ...env, HUB_RUNTIME: true, ASSETS }, ctx);
}

// One deployed Worker; both Pages handlers and Reactor run in-process.
export function createSite(reactorFetch = runReactor) {
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (url.origin === ORIGIN && isOAuthRoute(url.pathname)) return handleOAuth(request, env);
      if (url.origin === ORIGIN && (url.pathname === ROOT + '/mcp' || url.pathname === ROOT + '/social/digest')) {
        return handleSocialRequest(request, env, editorialSkill);
      }
      const editorial = editorialApi(request, env, editorialSkill, url);
      if (editorial) return editorial;
      const isReactor = url.pathname === ROOT || url.pathname.startsWith(REACTOR_HOME_PATH);
      if (isReactor && [ORIGIN, FREE_ORIGIN].some(origin => new URL(origin).hostname === url.hostname)) {
        const read = request.method === 'GET' || request.method === 'HEAD';
        if (url.origin !== ORIGIN && !read) {
          return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
        }
        if (url.pathname === ROOT || url.protocol !== 'https:') {
          if (!read) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
          return Response.redirect(ORIGIN + (url.pathname === ROOT ? REACTOR_HOME_PATH : url.pathname) + url.search, 308);
        }
        const canonical = new URL(url.pathname + url.search, ORIGIN);
        const result = await reactorFetch(url.origin === ORIGIN ? request : new Request(canonical, request), env, ctx);
        if (url.origin === ORIGIN && request.method === 'POST' && url.pathname === ROOT + '/api/publish') {
          scheduleSocialRelay('reactor', result, env, ctx);
        }
        return result;
      }
      const REACTOR_LOCAL = {
        fetch: (input, init) => reactorFetch(new Request(input, init), env, ctx),
      };
      const localEnv = { ...env, REACTOR_LOCAL };
      const HUB_BACKEND = {
        fetch: incoming => backend.fetch(incoming, localEnv, ctx),
      };
      const result = await pages.fetch(request, { ...localEnv, HUB_BACKEND }, ctx);
      if (url.origin === ORIGIN && request.method === 'POST' && (url.pathname === '/api/przeglad/publish' || /^\/api\/przeglad\/submissions\/[a-f0-9-]{36}\/approve$/u.test(url.pathname))) {
        scheduleSocialRelay('digest', result, env, ctx);
      }
      return result;
    },
  };
}

export default createSite();
