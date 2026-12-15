import assert from 'node:assert/strict';
import test from 'node:test';
import { ANCHOR_COLLECTOR_CRON, anchorCollectorSlot, dispatchAnchorCollector } from '../src/gptomek/anchor-collector-clock.ts';

test('collector clock validates both weekly UTC slots and rejects unrelated events', () => {
  for (const date of ['2026-12-15T04:17:00Z', '2026-12-15T08:17:00Z', '2026-12-18T04:17:00Z']) {
    assert.equal(anchorCollectorSlot(ANCHOR_COLLECTOR_CRON, Date.parse(date)), date.slice(0, 10));
  }
  assert.equal(anchorCollectorSlot(ANCHOR_COLLECTOR_CRON, Date.parse('2026-12-16T04:17:00Z')), null);
  assert.equal(anchorCollectorSlot(ANCHOR_COLLECTOR_CRON, Date.parse('2026-12-15T04:18:00Z')), null);
  assert.equal(anchorCollectorSlot('0 * * * *', Date.parse('2026-12-15T04:17:00Z')), null);
});

function clockClient(runs: { display_title: string }[] = [], total = runs.length, state = 'active') {
  const writes: { path: string; init?: RequestInit }[] = [];
  const client = {
    permissions: { contents: 'write' },
    async json<T>(path: string): Promise<T> {
      if (path.includes('/runs?')) {
        assert.match(path, /event=repository_dispatch&branch=main&created=2026-12-15/);
        return { total_count: total, workflow_runs: runs } as T;
      }
      return { state, path: '.github/workflows/anchor-ci.yml' } as T;
    },
    async void(path: string, _operation: string, init?: RequestInit) {
      writes.push({ path, init });
    },
  };
  return { client, writes };
}

test('dispatches only the fixed collector event when missing', async () => {
  const { client, writes } = clockClient();
  assert.equal(await dispatchAnchorCollector(client, '2026-12-15'), 'dispatched');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, '/repos/trvny/trvny/dispatches');
  assert.equal(writes[0].init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(writes[0].init?.body)), {
    event_type: 'anchor-collector', client_payload: { slot: '2026-12-15' },
  });
});

test('backup does not dispatch an existing slot', async () => {
  const { client, writes } = clockClient([{ display_title: 'Anchor Collector 2026-12-15' }]);
  assert.equal(await dispatchAnchorCollector(client, '2026-12-15'), 'already_dispatched');
  assert.equal(writes.length, 0);
});

test('fails closed on incomplete results, disabled workflow or missing write access', async () => {
  for (const input of [clockClient([], 1), clockClient([], 0, 'disabled_manually')]) {
    await assert.rejects(dispatchAnchorCollector(input.client, '2026-12-15'));
    assert.equal(input.writes.length, 0);
  }
  const { client, writes } = clockClient();
  client.permissions.contents = 'read';
  await assert.rejects(dispatchAnchorCollector(client, '2026-12-15'));
  assert.equal(writes.length, 0);
});
