import type { FeedseekBindingEnv } from '../../src/tools/registry.ts';

export const feedseekBinding = (fetcher: typeof fetch): FeedseekBindingEnv => ({
  FEEDSEEK_SERVICE: { fetch: fetcher },
});

export const noPublicFetch: typeof fetch = () => {
  throw new Error('Public fetch forbidden');
};
