import { readFile, writeFile } from 'node:fs/promises';

// Astro SSR compiler input only. Hub owns deployment and storage bindings.
const hub = JSON.parse(await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8'));
const config = {
  name: hub.name,
  main: 'src/worker.ts',
  compatibility_date: hub.compatibility_date > '2026-11-18' ? hub.compatibility_date : '2026-11-18',
  compatibility_flags: [...new Set([...(hub.compatibility_flags ?? []), 'nodejs_compat'])],
  workers_dev: false,
  preview_urls: false,
};
await writeFile(new URL('wrangler.jsonc', import.meta.url), JSON.stringify(config, null, 2) + '\n');
