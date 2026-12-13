import { getViteConfig } from 'astro/config';

// The component tests run in Node with mocked R2. Production build smoke uses workerd.
export default getViteConfig({
  test: { include: ['test/*.test.mjs'], maxWorkers: 2, testTimeout: 10_000 },
}, { configFile: false });
