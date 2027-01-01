import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { FRESH_DOCUMENT_PAGES, RADIO_PAGES, STATIC_PAGES } from '../../scripts/build-static-shell.mjs';

test('Pages build publishes the shared router and one radio player on native and legacy routes', async () => {
  const site = new URL('../../site/', import.meta.url);
  const home = await readFile(new URL('index.html', site), 'utf8');
  const player = /<section id="radio"[\s\S]*?<\/section>/;
  const router = /<script type="module" src="\/_astro\/RadioRouter\.[^"]+\.js">/g;
  for (const path of [...RADIO_PAGES, ...STATIC_PAGES.filter(page => page.nativeShell).map(page => page.file), "teksty/grass-mud-horse/index.html"]) {
    const html = await readFile(new URL(path, site), 'utf8');
    assert.equal(html.match(/<meta name="astro-view-transitions-enabled"/g)?.length ?? 0,
      FRESH_DOCUMENT_PAGES.includes(path) ? 0 : 1, path);
    assert.equal(html.match(/data-astro-transition-persist="hub-radio"/g)?.length, 1, path);
    assert.deepEqual(html.match(router), home.match(router), path);
    assert.equal(html.match(player)?.[0], home.match(player)?.[0], path);
  }
});

test('private pages load as fresh documents and keep the third-party script out', async () => {
  for (const path of FRESH_DOCUMENT_PAGES) {
    const html = await readFile(new URL(`../../site/${path}`, import.meta.url), 'utf8');
    assert.doesNotMatch(html, /astro-view-transitions-enabled|cdn\.nekuda\.ai/, path);
    assert.match(html, /\/_astro\/RadioRouter\./, path);
  }
});

test('native pages publish the exact verified Astro output', async () => {
  const root = new URL('../../', import.meta.url);
  const site = new URL('../../site/', import.meta.url);
  const pages = [...STATIC_PAGES.filter(page => page.nativeShell), {
    file: 'teksty/grass-mud-horse/index.html', source: 'astro/dist/teksty/grass-mud-horse/index.html',
  }];
  for (const { file, source } of pages) {
    assert.equal(await readFile(new URL(file, site), 'utf8'), await readFile(new URL(source, root), 'utf8'), file);
  }
});
