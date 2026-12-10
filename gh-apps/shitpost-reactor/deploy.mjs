// Workers Builds deploy command (`npm run deploy`): guarded deploy (newest-commit
// fence, live /version + /archive probe, safe rollback) via ../core/worker-deploy.mjs.
import { access } from 'node:fs/promises';
import { guardedDeploy, poll } from '../core/worker-deploy.mjs';
import { PUBLIC_ORIGIN } from './urls.mjs';

const sha = process.env.WORKERS_CI_COMMIT_SHA ?? '';
if (!/^[0-9a-f]{40}$/.test(sha)) {
  console.error('WORKERS_CI_COMMIT_SHA must be a 40-char commit SHA; refusing to deploy.');
  process.exit(1);
}

await access(new URL('./.wrangler/deploy/config.json', import.meta.url));
await access(new URL('./dist/server/entry.mjs', import.meta.url));

async function text(path) {
  const response = await fetch(`${PUBLIC_ORIGIN}${path}?deploy-check=${sha}`, { signal: AbortSignal.timeout(15_000) });
  return response.ok ? await response.text() : null;
}

process.exit(
  await guardedDeploy({
    name: 'shitpost-reactor',
    sha,
    // Mirrors the Workers Builds watch paths.
    paths: [
      'gh-apps/shitpost-reactor',
      'gh-apps/core/worker-deploy.mjs',
      'gh-apps/core/deploy-lock.mjs',
      ':(exclude,glob)gh-apps/shitpost-reactor/**/*.md',
    ],
    deployArgs: ['--var', `DEPLOY_COMMIT:${sha}`],
    keepCurrentTriggersOnRollback: true,
    verify: () =>
      poll(async () => (await text('/version'))?.trim() === sha && Boolean((await text('/archive'))?.includes('Newest first'))),
  }),
);
