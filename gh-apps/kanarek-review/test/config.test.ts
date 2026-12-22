import assert from 'node:assert/strict';
import { wranglerConfig } from './wrangler-config.ts';
import test from 'node:test';

import { FREE_PROVIDER_IDS, PAID_PROVIDER_IDS, configuredRoutingList } from '../src/review-router.ts';
import { DECISION_PROVIDERS } from '../src/decision-model.ts';

const config = wranglerConfig;
const tasks = new Set(['general', 'quip', 'review', 'judge', 'shitpost']);
const modelPools = new Set(['aihubmix', 'orcarouter', 'openrouter', 'vercel', 'ollama']);
const free = new Set<string>([...FREE_PROVIDER_IDS, 'workers-ai']);
const paid = new Set<string>(PAID_PROVIDER_IDS);
const decisions = new Set(Object.keys(DECISION_PROVIDERS));

function assertRecord(value: unknown, name: string): asserts value is Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), name);
}

function entries(value: unknown, name: string): [string, unknown][] {
  if (value === undefined) return [];
  assertRecord(value, name);
  return Object.entries(value);
}

function assertList(value: unknown, name: string, allowed?: ReadonlySet<string>): asserts value is string[] {
  assert.ok(Array.isArray(value), name);
  assert.ok(value.every((item: unknown) => typeof item === 'string' && item.trim() === item && item.length > 0), name);
  assert.equal(new Set(value).size, value.length, name);
  if (allowed) for (const item of value) assert.ok(allowed.has(item), `${name}: ${item}`);
}

function assertCsvOrder(value: unknown, name: string, allowed: ReadonlySet<string>) {
  if (value === undefined) return;
  assert.equal(typeof value, 'string', name);
  const raw = String(value).trim();
  assertList(raw ? raw.split(',').map((item) => item.trim().toLowerCase()) : [], name, allowed);
}

// Validate supplied routes, not a particular production policy.
function validateRouting(routing: unknown) {
  assertRecord(routing, 'KANAREK_REVIEW_ROUTING');
  for (const [section] of Object.entries(routing)) {
    assert.ok(['providerOrders', 'taskModels', 'decisionModels'].includes(section), section);
  }
  for (const [task, order] of entries(routing.providerOrders, 'providerOrders')) {
    assert.ok(tasks.has(task), task);
    assertList(order, task, free);
    assert.deepEqual(configuredRoutingList(routing, 'providerOrders', task), order);
  }
  for (const [provider, profiles] of entries(routing.taskModels, 'taskModels')) {
    assert.ok(modelPools.has(provider), provider);
    assertRecord(profiles, provider);
    for (const [task, models] of Object.entries(profiles)) {
      const name = `${provider}/${task}`;
      assert.ok(tasks.has(task), name);
      assertList(models, name);
      assert.deepEqual(configuredRoutingList(routing, 'taskModels', provider, task), models);
    }
  }
  for (const [provider, models] of entries(routing.decisionModels, 'decisionModels')) {
    assert.ok(decisions.has(provider), provider);
    assertList(models, provider);
    assert.deepEqual(configuredRoutingList(routing, 'decisionModels', provider), models);
  }
}

// These keep or train on prompts; `general` also serves callers with non-public input.
test('prompt-retaining models stay out of the general pool', () => {
  for (const task of ['general', 'quip', 'shitpost']) {
    const models = configuredRoutingList(config.vars.KANAREK_REVIEW_ROUTING, 'taskModels', 'vercel', task) ?? [];
    for (const model of ['reflection/beam-contributor', 'stealth/glyph-cluster']) {
      assert.ok(!models.includes(model), `${model} in ${task}`);
    }
  }
});

// Cloudflare rejects a larger binding at deploy time (API error 10054); dry-run does not check.
test('every var fits the Workers binding size limit', () => {
  for (const [name, value] of Object.entries(config.vars)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const bytes = new TextEncoder().encode(text).length;
    assert.ok(bytes <= 5 * 1024, `${name} is ${bytes} B, limit 5120 B`);
  }
});

test('kanarek-review stays reachable only through the Service Binding', () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  for (const key of ['route', 'routes']) assert.equal(config[key], undefined, key);
});

test('Workers AI is disabled in the shared router', () => {
  assert.equal(config.ai, undefined);
  assert.equal(config.vars.KANAREK_REVIEW_WORKERS_AI_ENABLED, 'false');
});

test('operator routing validates configured entries without pinning queue contents', () => {
  validateRouting(config.vars.KANAREK_REVIEW_ROUTING);
  assertCsvOrder(config.vars.KANAREK_REVIEW_PAID_PROVIDER_ORDER, 'paid', paid);
  assertCsvOrder(config.vars.KANAREK_REVIEW_DECISION_PROVIDER_ORDER, 'decision', decisions);
  for (const name of [
    'KANAREK_REVIEW_ROUTER_TIMEOUT_MS', 'KANAREK_REVIEW_WORK_TIMEOUT_MS',
    'KANAREK_REVIEW_REASONING_EFFORT',
  ]) {
    if (config.vars[name] !== undefined) assert.equal(typeof config.vars[name], 'string', name);
  }

  // Keep production routing in one binding; no duplicated legacy queues.
  assert.equal(config.vars.KANAREK_OPENROUTER_MODELS, undefined);
  assert.equal(config.vars.KANAREK_REVIEW_AIHUBMIX_MODEL, undefined);
  assert.equal(config.vars.KANAREK_REVIEW_PROVIDER_ORDER, undefined);
  for (const task of tasks) {
    assert.equal(config.vars[`KANAREK_REVIEW_${task.toUpperCase()}_PROVIDER_ORDER`], undefined);
  }
  for (const provider of modelPools) {
    assert.equal(config.vars[`KANAREK_REVIEW_${provider.toUpperCase()}_MODELS`], undefined);
    for (const task of tasks) {
      assert.equal(config.vars[`KANAREK_REVIEW_${provider.toUpperCase()}_${task.toUpperCase()}_MODELS`], undefined);
    }
  }
  for (const provider of decisions) {
    assert.equal(config.vars[`KANAREK_REVIEW_DECISION_${provider.toUpperCase()}_MODELS`], undefined);
  }
  // Reserve at least 16 Free-plan slots for secrets and future changes.
  assert.ok(Object.keys(config.vars).length <= 48);
});

test('sparse routing permits inheritance, omitted providers and empty free pools', () => {
  validateRouting({});
  validateRouting({
    providerOrders: { general: ['ollama'], review: [], quip: ['openrouter', 'ollama'] },
    taskModels: { ollama: { general: ['example/new-model'], quip: [] } },
    decisionModels: { vercel: ['example/new-decision-model'] },
  });
  assertCsvOrder(undefined, 'paid', paid);
  assertCsvOrder('', 'paid', paid);
  assertCsvOrder('mistral, xai', 'paid', paid);
  assertCsvOrder('vercel', 'decision', decisions);
});

test('routing validation rejects malformed lists, unknown routes and cross-budget providers', () => {
  for (const routing of [
    { providerOrders: { review: 'orcarouter' } },
    { providerOrders: { review: ['xai'] } },
    { providerOrders: { typo: ['orcarouter'] } },
    { taskModels: { openrouter: { review: [123] } } },
    { taskModels: { openrouter: { review: ['x', 'x'] } } },
    { decisionModels: { unknown: ['x'] } },
  ]) assert.throws(() => validateRouting(routing));
  assert.throws(() => assertCsvOrder('orcarouter', 'paid', paid));
  assert.throws(() => assertCsvOrder('xai', 'decision', decisions));
});

test('structured routing normalizes malformed and duplicate model preferences', () => {
  assert.deepEqual(configuredRoutingList({ taskModels: { orcarouter: { review: [' x ', 'x', '', 123, 'y'] } } }, 'taskModels', 'orcarouter', 'review'), ['x', 'y']);
  assert.equal(configuredRoutingList({ taskModels: 'invalid' }, 'taskModels', 'orcarouter', 'review'), undefined);
  assert.equal(configuredRoutingList(null, 'providerOrders', 'review'), undefined);
});
