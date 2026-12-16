import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assetsConfig } from '../worker/prepare-assets.mjs';

const base = JSON.parse(await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8'));
const routes = JSON.parse(await readFile(new URL('../site/_routes.json', import.meta.url), 'utf8'));

test('hub Worker preserves Pages route precedence', () => {
  const config = assetsConfig(base, routes);
  assert.equal(config.name, "bartek");
  assert.equal(config.main, "../site.js");
  assert.ok(config.compatibility_date >= base.compatibility_date);
  assert.ok(config.compatibility_date >= '2026-11-18');
  assert.ok(config.compatibility_flags.includes('nodejs_compat'));
  assert.ok(config.compatibility_flags.includes('fetch_redirect_error'));
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.equal(config.observability.enabled, true);
  assert.equal(config.observability.redact_query_string, true);
  assert.equal(config.observability.logs.head_sampling_rate, 0.01);
  assert.equal(config.observability.logs.enabled, true);
  assert.equal(config.observability.logs.invocation_logs, false);
  assert.equal(config.observability.logs.persist, true);
  assert.equal(config.observability.traces.enabled, false);
  assert.equal(config.observability.traces.persist, false);
  assert.deepEqual(config.assets.run_worker_first, [...routes.include, ...routes.exclude.map(path => '!' + path)]);
  assert.equal(config.d1_databases[0].migrations_dir, "../migrations");
  assert.equal(config.assets.binding, 'ASSETS');
  assert.equal(config.assets.not_found_handling, '404-page');
  assert.equal(config.assets.html_handling, 'auto-trailing-slash');
  assert.ok(!config.services.some(binding => binding.binding === 'REACTOR_SERVICE'));
  assert.deepEqual(config.r2_buckets, [{ binding: 'FEED', bucket_name: 'shitpost-reactor' }]);
  assert.ok(config.ratelimits.some(binding => binding.name === 'SUBMISSION_LIMIT' && binding.namespace_id === '9361201'));
  assert.ok(!config.services.some(binding => binding.binding === 'HUB_BACKEND'));
  assert.equal(base.assets, undefined);
});

test('unsupported routing config fails before deployment', () => {
  assert.throws(() => assetsConfig(base, { version: 2 }), /Unsupported/);
  assert.throws(() => assetsConfig(base, { version: 1, include: ['/*'], exclude: Array(100).fill('/x') }), /Too many/);
});
