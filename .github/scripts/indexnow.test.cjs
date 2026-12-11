'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { notify, hubUrls } = require('./indexnow.cjs');

test('digest-only publication selects the permalink and directories', () => {
  const paths = ['pages/astro/src/content/digests/2026-11-18.md'];
  assert.deepEqual(hubUrls(paths, ''), [
    'https://bartek.lol/przeglad/',
    'https://bartek.lol/przeglad/2026-11-18/',
    'https://bartek.lol/teksty/',
  ]);
  assert.deepEqual(hubUrls(['README.md', 'pages/tests/example.mjs'], ''), []);
});

test('shared site changes select static canonical routes', () => {
  const home = '<loc>https://bartek.lol/</loc>';
  const removed = '<loc>https://bartek.lol/old/</loc>';
  assert.deepEqual(hubUrls(['pages/site/assets/app.js'], home, home + removed), [
    'https://bartek.lol/', 'https://bartek.lol/old/',
  ]);
  for (const path of ['pages/token-worldcup/token-worldcup.html', 'pages/scripts/worldcup-seo.mjs', 'pages/scripts/worldcup-locales.mjs']) {
    assert.deepEqual(hubUrls([path], home), [
      'https://bartek.lol/teksty/token-worldcup/',
      'https://bartek.lol/teksty/token-worldcup/en/',
    ]);
  }
});

test('shared layouts include tracked digest routes and prefixed sitemap routes', () => {
  assert.deepEqual(hubUrls(['pages/astro/src/layouts/DigestLayout.astro'],
    '<s:loc>https://bartek.lol/</s:loc>', '',
    ['pages/astro/src/content/digests/2026-11-18.md', 'pages/astro/src/content/digests/README.md']), [
    'https://bartek.lol/',
    'https://bartek.lol/przeglad/',
    'https://bartek.lol/przeglad/2026-11-18/',
    'https://bartek.lol/teksty/',
  ]);
});

test('submit scoped URLs once; failures do not fail publishing', async () => {
  const requests = [];
  const options = {
    log() {}, warn() {},
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return { status: 202 };
    },
  };
  const root = 'https://trvny.github.io/feedseek/';
  assert.equal(await notify('feedseek', [root, root], options), true);
  assert.equal(await notify('feedseek', ['https://trvny.github.io/other/'], options), false);
  assert.equal(await notify('feedseek', [root + 'guide%2Fintro'], options), false);
  assert.equal(requests.length, 1);
  const { url, init } = requests[0];
  assert.equal(url, 'https://api.indexnow.org/indexnow');
  assert.equal(init.redirect, 'error');
  const payload = JSON.parse(init.body);
  assert.equal(payload.host, 'trvny.github.io');
  assert.deepEqual(payload.urlList, [root]);
  assert.match(payload.keyLocation, /^https:\/\/trvny\.github\.io\/feedseek\//);
  assert.equal(await notify('hub', undefined, { ...options, fetchImpl: async () => ({ status: 429 }) }), false);
});

test('Reactor submits scoped Hub permalinks using the Hub proof', async () => {
  const submitted = [];
  const options = {
    log() {}, warn() {},
    fetchImpl: async (url, init) => {
      submitted.push(JSON.parse(init.body));
      return { status: 200 };
    },
  };
  const page = 'https://bartek.lol/shitpost/posts/gh-123-1';
  assert.equal(await notify('reactor', [page], options), true);
  assert.equal(await notify('reactor', ['https://bartek.lol/'], options), false);
  assert.equal(await notify('reactor', ['https://shitpost.bartek.lol/'], options), false);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].host, 'bartek.lol');
  assert.match(submitted[0].keyLocation, /^https:\/\/bartek\.lol\/[a-f0-9]+\.txt$/u);
  assert.deepEqual(submitted[0].urlList, [page]);
});
