import pages from './dist/functions/index.js';
import backend from './index.js';

// Keep Pages routing and API implementations; remove the network hop.
export default {
  fetch(request, env, ctx) {
    const HUB_BACKEND = {
      fetch: incoming => backend.fetch(incoming, env, ctx),
    };
    return pages.fetch(request, { ...env, HUB_BACKEND }, ctx);
  },
};
