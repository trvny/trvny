import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: 'https://shitpost.bartek.lol',
  output: 'server',
  trailingSlash: 'never',
  session: false,
  adapter: cloudflare({ imageService: 'passthrough' }),
});
