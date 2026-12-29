import { readFile, writeFile, rm } from 'node:fs/promises';

// Compiler input only. Hub owns deployment and storage bindings.
// Reactor builds on its own locked workerd: keep the Hub date within it (1.20261208.1).
// The Hub config is read with JSON.parse, so no comments there.
const hub = JSON.parse(await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8'));
const config = {
  worker: {
    name: hub.name,
    entrypoint: './src/worker.ts',
    compatibilityDate: hub.compatibility_date > '2026-11-18' ? hub.compatibility_date : '2026-11-18',
    compatibilityFlags: [...new Set([...(hub.compatibility_flags ?? []), 'nodejs_compat'])],
    workersDev: false,
    previewUrls: false,
  },
};
await rm(new URL('wrangler.jsonc', import.meta.url), { force: true });
await writeFile(new URL('cloudflare.config.ts', import.meta.url),
  "import { defineConfig } from 'cf/config';\nexport default defineConfig(" + JSON.stringify(config, null, 2) + ");\n");
