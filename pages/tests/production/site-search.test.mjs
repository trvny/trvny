import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { collectSearchPages } from '../../scripts/build-search.mjs';

test('published Pagefind index matches canonical HTML and omits noindex pages', async () => {
  const site = new URL('../../site/', import.meta.url);
  const expected = await collectSearchPages(fileURLToPath(site));
  const catalog = JSON.parse(await readFile(new URL('pagefind/pages.json', site), 'utf8'));
  const entry = JSON.parse(await readFile(new URL('pagefind/pagefind-entry.json', site), 'utf8'));
  assert.deepEqual(catalog.pages, expected.map(({ path }) => 'https://bartek.lol' + path));
  const indexed = new Set(catalog.pages);
  assert.ok(indexed.has('https://bartek.lol/'));
  assert.ok(indexed.has('https://bartek.lol/lab/about/'));
  assert.ok(catalog.pages.some(url => /\/przeglad\/\d{4}-\d{2}-\d{2}\/$/.test(url)));
  assert.ok(!catalog.pages.some(url => /field-notes|effort-matrix|radio-shell/.test(url)));
  assert.equal(Object.keys(entry.languages).length, 1);
  assert.equal(Object.values(entry.languages)[0].page_count, catalog.pages.length);
  assert.ok((await readFile(new URL('pagefind/pagefind.js', site))).length > 0);
});
