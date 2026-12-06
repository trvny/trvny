import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pageShellHead } from '../functions/_shared/page-shell.js';

const site = new URL('../site/', import.meta.url);

test('shared shell serves local WOFF2 subsets and retains font licenses', async () => {
  const css = await readFile(new URL('assets/nav.css', site), 'utf8');
  const faces = [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(match => match[1]);
  assert.equal(faces.length, 7);
  const paths = new Set();
  for (const face of faces) {
    assert.match(face, /font-display:\s*swap/);
    assert.match(face, /unicode-range:/);
    const path = face.match(/url\(\/assets\/fonts\/([\w-]+\.woff2)\)/)?.[1];
    assert.ok(path);
    paths.add(path);
    const file = await readFile(new URL(`assets/fonts/${path}`, site));
    assert.equal(file.subarray(0, 4).toString(), 'wOF2');
  }
  assert.equal(paths.size, 7);
  for (const family of ['silkscreen', 'vt323']) {
    assert.match(await readFile(new URL(`assets/fonts/${family}-OFL.txt`, site), 'utf8'), /SIL OPEN FONT LICENSE/);
    for (const subset of ['latin', 'latin-ext']) assert.ok(paths.has(`${family}-400-${subset}.woff2`));
  }
  assert.ok(paths.has('silkscreen-700-latin.woff2'));
  assert.ok(paths.has('silkscreen-700-latin-ext.woff2'));
  assert.ok(paths.has('vt323-400-vietnamese.woff2'));
  assert.doesNotMatch(css, /fonts\.(?:googleapis|gstatic)\.com/);
  assert.match(pageShellHead('/'), /href="\/assets\/nav\.css\?v=\d+"/);
});

test('font consumers no longer request Google Fonts', async () => {
  for (const path of ['layouts/DigestLayout.astro', 'pages/index.astro', 'components/RadioPanel.astro', 'pages/teksty/index.astro', 'styles/texts.css', 'pages/tv/index.astro', 'styles/lab.css']) {
    const source = await readFile(new URL(`../astro/src/${path}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /fonts\.(?:googleapis|gstatic)\.com/, path);
  }
});
