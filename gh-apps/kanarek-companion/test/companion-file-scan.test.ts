import assert from 'node:assert/strict';
import test from 'node:test';
import { CompanionEvidenceIncomplete } from '../src/companion/companion-budget.ts';
import { scanFileAreas, sameFileEvidence, type FileScanState } from '../src/companion/companion-file-scan.ts';
import type { PullRequest } from '../src/companion/companion-types.ts';

const pr: PullRequest = {
  additions: 2_500, deletions: 0, changed_files: 2_500, draft: false,
  state: 'open', merged: false, number: 12, mergeable: true, mergeable_state: 'clean',
  head: { sha: 'a'.repeat(40) }, base: { ref: 'main', sha: 'b'.repeat(40) },
};
function memoryStore() {
  let state: FileScanState | undefined;
  return {
    load: async () => state && structuredClone(state),
    save: async (value: FileScanState) => { state = structuredClone(value); },
    clear: async () => { state = undefined; },
  };
}

function fixture(expected: number) {
  const pages: number[] = [];
  let failAt = 0;
  let duplicate = false;
  let current = { ...pr, changed_files: expected };
  let afterPage: ((page: number) => void) | undefined;
  const client = {
    json: async <T>() => current as T,
    jsonPage: async <T>(path: string, _operation: string, init?: RequestInit) => {
      assert.ok(init?.signal);
      const page = Number(new URL('https://example.test' + path).searchParams.get('page'));
      pages.push(page);
      if (page === failAt) throw new Error('HTTP 502');
      const count = Math.min(100, Math.max(0, expected - (page - 1) * 100));
      const data = Array.from({ length: count }, (_, i) => ({
        filename: (page < 10 ? 'src/' : 'docs/') + (duplicate ? 0 : (page - 1) * 100 + i) + '.txt',
      }));
      afterPage?.(page);
      return {
        data: data as T,
        link: page < Math.ceil(expected / 100) ? '<https://example.test/next>; rel="next"' : null,
      };
    },
  };
  return { client, pages, fail: (page: number) => { failAt = page; }, duplicates: () => { duplicate = true; }, revision: (value: PullRequest) => { current = value; }, onPage: (hook?: (page: number) => void) => { afterPage = hook; } };
}

test('2,500 files resume in bounded batches; retry preserves the prior checkpoint', async () => {
  const store = memoryStore();
  const f = fixture(pr.changed_files);
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal((await store.load())?.nextPage, 9);
  f.fail(11);
  await assert.rejects(scanFileAreas(f.client, 'trvny/test', pr, store), /HTTP 502/);
  assert.equal((await store.load())?.nextPage, 9);
  f.fail(0);
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal((await store.load())?.nextPage, 17);
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal((await store.load())?.fingerprints.length, 2_500);
  const calls = f.pages.length;
  assert.deepEqual(await scanFileAreas(f.client, 'trvny/test', pr, store), ['Source', 'Documentation']);
  assert.equal(f.pages.length, calls);
  assert.deepEqual(f.pages.slice(0, 8), [1,2,3,4,5,6,7,8]);
  assert.deepEqual(f.pages.slice(8, 14), [9,10,11,9,10,11]);
  assert.equal(f.pages.at(-1), 25);
});

test('head/base changes and checkpoint expiry restart the scan', async () => {
  const store = memoryStore();
  const f = fixture(pr.changed_files);
  await scanFileAreas(f.client, 'trvny/test', pr, store, 1_000);
  const updated = { ...pr, base: { ...pr.base, sha: 'c'.repeat(40) } };
  assert.equal(sameFileEvidence(pr, updated), false);
  f.revision(updated);
  await scanFileAreas(f.client, 'trvny/test', updated, store, 2_000);
  assert.equal(f.pages[8], 1);
  await scanFileAreas(f.client, 'trvny/test', updated, store, 1_000_000);
  assert.equal(f.pages[16], 1);
});

test('duplicate, truncated and beyond-API-limit file evidence fails closed', async () => {
  const store = memoryStore();
  const short = fixture(2);
  await assert.rejects(scanFileAreas(short.client, 'trvny/test', pr, store), CompanionEvidenceIncomplete);
  const duplicate = fixture(pr.changed_files);
  duplicate.duplicates();
  await assert.rejects(scanFileAreas(duplicate.client, 'trvny/test', pr, store), CompanionEvidenceIncomplete);
  await assert.rejects(scanFileAreas(short.client, 'trvny/test', { ...pr, changed_files: 3_001 }, store), CompanionEvidenceIncomplete);
  assert.equal(await store.load(), undefined);
});


test('revision changes during a batch discard all checkpointed evidence', async () => {
  const store = memoryStore();
  const f = fixture(pr.changed_files);
  await scanFileAreas(f.client, 'trvny/test', pr, store);
  assert.equal((await store.load())?.nextPage, 9);
  f.onPage(page => { if (page === 9) f.revision({ ...pr, head: { sha: 'd'.repeat(40) } }); });
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal(await store.load(), undefined);
  f.revision(pr);
  f.onPage(page => { if (page === 1) f.revision({ ...pr, updated_at: '2026-12-09T14:00:00Z' }); });
  assert.equal(await scanFileAreas(f.client, 'trvny/test', pr, store), null);
  assert.equal(await store.load(), undefined);
  f.onPage();
  f.revision(pr);
  await scanFileAreas(f.client, 'trvny/test', pr, store);
  assert.equal((await store.load())?.nextPage, 9);
});


test('updated timestamp changes between invocations invalidate checkpoint', async () => {
  const store = memoryStore();
  const f = fixture(pr.changed_files);
  await scanFileAreas(f.client, 'trvny/test', pr, store);
  const updated = { ...pr, updated_at: '2026-12-09T14:00:00Z' };
  f.revision(updated);
  await scanFileAreas(f.client, 'trvny/test', updated, store);
  assert.equal(f.pages[8], 1);
  assert.equal((await store.load())?.updatedAt, updated.updated_at);
  assert.equal(sameFileEvidence(pr, { ...pr, changed_files: undefined as unknown as number }), false);
});
