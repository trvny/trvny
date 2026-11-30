import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const dist = new URL('../astro/dist/', import.meta.url);

test('Papagenerator renders the local editor and stable runtime URL', async () => {
  const html = await readFile(new URL('papagenerator/index.html', dist), 'utf8');
  for (const id of ['canvas', 'backgroundFile', 'stickerFile', 'download', 'undo', 'stickers']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /<html lang="en">/);
  assert.match(html, /from '\/papagenerator\/brainrot\.js'/);
  assert.match(html, /data-astro-rerun/);
  const runtime = await readFile(new URL('papagenerator/brainrot.js', dist), 'utf8');
  assert.match(runtime, /skibidiClamp/);
});

test('badge catalogue retains the builder, copy controls and live fallback', async () => {
  const html = await readFile(new URL('badges/index.html', dist), 'utf8');
  for (const id of ['b-icon', 'b-label', 'b-preview', 'b-md', 'b-html', 'groups']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /<html lang="pl">/);
  assert.match(html, /\/assets\/badge-previews\/catalogue\.json/);
  assert.match(html, /\/badge\/index\.json/);
  assert.match(html, /data-astro-rerun/);
});
