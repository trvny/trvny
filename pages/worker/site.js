import pages from './dist/functions/index.js';
import backend from './index.js';
import { reactorReader } from './reactor-reader.ts';

// Keep Pages routing and API implementations; remove the network hop.
export default {
  async fetch(request, env, ctx) {
    const reactor = await reactorReader(request, env);
    if (reactor) return reactor;
    const HUB_BACKEND = {
      fetch: incoming => backend.fetch(incoming, env, ctx),
    };
    return pages.fetch(request, { ...env, HUB_BACKEND }, ctx);
  },
};
