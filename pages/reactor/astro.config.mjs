import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import { HUB_ORIGIN } from './urls.mjs';

export default defineConfig({
  site: HUB_ORIGIN,
  output: 'server',
  trailingSlash: 'never',
  session: false,
  adapter: cloudflare({ imageService: 'passthrough' }),
});
