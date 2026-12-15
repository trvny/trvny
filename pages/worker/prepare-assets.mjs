import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { argv, env } from 'node:process';

export function assetsConfig(base, routes) {
  if (routes.version !== 1 || !Array.isArray(routes.include) || !Array.isArray(routes.exclude)) {
    throw new Error('Unsupported Pages route config');
  }
  const patterns = [...routes.include, ...routes.exclude.map(path => '!' + path)];
  if (patterns.length > 100) throw new Error('Too many Worker route patterns');
  const services = (base.services ?? []).filter(service => service.binding !== 'HUB_BACKEND');
  return {
    ...base,
    main: '../site.js',
    // Live Pages production uses this date and Node compatibility.
    compatibility_date: base.compatibility_date > '2026-11-18' ? base.compatibility_date : '2026-11-18',
    compatibility_flags: [...new Set([...(base.compatibility_flags ?? []), 'nodejs_compat'])],
    services,
    ...(base.d1_databases ? { d1_databases: base.d1_databases.map(binding => ({
      ...binding, ...(binding.migrations_dir ? { migrations_dir: '../' + binding.migrations_dir } : {}),
    })) } : {}),
    assets: {
      directory: '../../site',
      binding: 'ASSETS',
      html_handling: 'auto-trailing-slash',
      not_found_handling: '404-page',
      run_worker_first: patterns,
    },
  };
}

async function prepare() {
  const base = JSON.parse(await readFile(new URL('wrangler.jsonc', import.meta.url), 'utf8'));
  const routes = JSON.parse(await readFile(new URL('../site/_routes.json', import.meta.url), 'utf8'));
  const output = new URL('dist/', import.meta.url);
  await mkdir(output, { recursive: true });
  const config = assetsConfig(base, routes);
  const sha = env.WORKERS_CI_COMMIT_SHA;
  if (sha && /^[a-f0-9]{40}$/u.test(sha)) config.vars = { ...config.vars, DEPLOY_COMMIT: sha };
  await writeFile(new URL('wrangler.json', output), JSON.stringify(config, null, 2) + '\n');
  // Vite plugin v2 emits Build Output v1. Resolve its declared main module;
  // keep the Hub as sole deployment, without guessing a generated filename.
  const worker = new URL('../reactor/.cloudflare/output/v1/workers/default/', import.meta.url);
  const { manifest } = JSON.parse(await readFile(new URL('worker.config.json', worker), 'utf8'));
  const entry = manifest?.mainModule;
  if (typeof entry !== 'string' || !/^[\w./-]+\.(?:mjs|js)$/u.test(entry) ||
      entry.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid Reactor Build Output main module');
  }
  await access(new URL('bundle/' + entry, worker));
  await writeFile(new URL('reactor-entry.mjs', output),
    'export { default } from ' + JSON.stringify('../../reactor/.cloudflare/output/v1/workers/default/bundle/' + entry) + ';\n');
  const editorial = await readFile(new URL('../reactor/social/skills/imperial-editorial/SKILL.md', import.meta.url), 'utf8');
  await writeFile(new URL('ibc-skill.mjs', output), 'export default ' + JSON.stringify(editorial) + ';\n');
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) await prepare();
