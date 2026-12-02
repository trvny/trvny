import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSearchPath } from '../scripts/build-search.mjs';
import { createSiteSearch, normalizeSearchResult } from '../site/assets/site-search.mjs';

function doc(path, robots = 'index,follow') {
  return '<html><head><meta content="' + robots
  + '" name="robots"><link href="https://bartek.lol' + path + '" rel="canonical"></head><body><h1>Title</h1></body></html>';
}

test('search selects only canonical public final HTML', () => {
  assert.equal(canonicalSearchPath(doc('/about/'), 'about/index.html'), '/about/');
  assert.equal(canonicalSearchPath(doc('/'), 'index.html'), '/');
  assert.equal(canonicalSearchPath(doc('/teksty/universe'), 'teksty/universe.html'), '/teksty/universe');
  assert.equal(canonicalSearchPath(doc('/lab/field-notes/', 'noindex,follow'), 'lab/field-notes/index.html'), null);
  assert.equal(canonicalSearchPath(doc('/lab/'), 'lab/duplicate.html'), null);
  assert.equal(canonicalSearchPath('<html><head></head><body>internal</body></html>', 'radio-shell/index.html'), null);
  assert.equal(canonicalSearchPath(doc('/lab/').replace('bartek.lol', 'other.test'), 'lab/index.html'), null);
});

test('one lazy search client returns bounded plain canonical results', async () => {
  let loads = 0;
  const queries = [];
  const search = createSiteSearch(async () => {
    loads++;
    return { async search(query) {
      queries.push(query);
      return { results: [
        { data: async () => ({ url: '/teksty/universe.html', meta: { title: 'Universe' }, plain_excerpt: '&lt;plain text&gt; &amp; &quot;quote&quot; &#39;apostrophe&#39;' }) },
        { data: async () => ({ url: 'https://evil.test/', meta: { title: 'Bad' } }) },
      ] };
    } };
  });
  assert.deepEqual(await search('a'), []);
  assert.equal(loads, 0);
  assert.deepEqual(await search(' universe ', 2), [{
    url: 'https://bartek.lol/teksty/universe', title: 'Universe', excerpt: `<plain text> & "quote" 'apostrophe'`,
  }]);
  assert.equal((await search('radio', 1)).length, 1);
  assert.equal(loads, 1);
  assert.deepEqual(queries, ['universe', 'radio']);
  await assert.rejects(search('radio', 13), /Invalid/);
  assert.equal(normalizeSearchResult({ url: '//evil.test/' }), null);
});


test('free hub search stays on the free origin', () => {
  const result = normalizeSearchResult({ url: '/lab/' }, 'https://bartek.travny.workers.dev');
  assert.equal(result.url, 'https://bartek.travny.workers.dev/lab/');
  const nested = normalizeSearchResult({ url: 'https://bartek.lol//evil.test/' }, 'https://bartek.travny.workers.dev');
  assert.equal(new URL(nested.url).origin, 'https://bartek.travny.workers.dev');
});
