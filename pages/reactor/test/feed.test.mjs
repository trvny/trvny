import assert from 'node:assert/strict';
import { test } from 'vitest';
import worker from './worker-fixture.mjs';
import { renderAtom, renderJsonFeed, renderRss, validateEditorial, validateOidcClaims, validateRecord, validatePublishLanguage } from '../worker.ts';

const textPost = {
  id: 'gh-123-1',
  generated_at: '2026-10-01T18:00:00.000Z',
  published_at: '2026-10-01T18:01:00.000Z',
  url: 'https://shitpost-reactor.travny.workers.dev/posts/gh-123-1',
  provider: 'openrouter',
  model: 'free-model',
  skill: { source: 'https://example.test/skill.zip', sha256: 'abc' },
  topic: null,
  schema_version: 2,
  content: { kind: 'text', text: 'deploy <przeszedł> & aplikacja nie' },
};

const memePost = {
  ...textPost,
  id: 'gh-124-1',
  url: 'https://shitpost-reactor.travny.workers.dev/posts/gh-124-1',
  content: {
    kind: 'meme',
    template: 'bihw',
    top_text: 'it ain’t much',
    bottom_text: 'ale pipeline zielony',
  },
};

test('RSS exposes stable permalink and escaped text content', () => {
  const rss = renderRss([textPost]);
  assert.match(rss, /<rss version="2\.0"/);
  assert.match(rss, /rel="self" type="application\/rss\+xml"/);
  assert.match(rss, /<guid isPermaLink="false">https:\/\/shitpost-reactor\.travny\.workers\.dev\/posts\/gh-123-1<\/guid>/);
  assert.match(rss, /deploy &lt;przeszedł&gt; &amp; aplikacja nie/);
  assert.match(rss, /<category>text<\/category>/);
  assert.doesNotMatch(rss, /<language>pl-PL<\/language>/);
});

test('Atom exposes self link and stable entry id', () => {
  const atom = renderAtom([textPost]);
  assert.match(atom, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/);
  assert.match(atom, /rel="self" type="application\/atom\+xml"/);
  assert.match(atom, /<id>https:\/\/shitpost-reactor\.travny\.workers\.dev\/posts\/gh-123-1<\/id>/);
  assert.doesNotMatch(atom, /xml:lang="pl"/);
});

test('JSON Feed exposes a rendered image only for meme entries', () => {
  const feed = JSON.parse(renderJsonFeed([textPost, memePost]));
  assert.equal(feed.version, 'https://jsonfeed.org/version/1.1');
  assert.equal(feed.items[0].id, textPost.url);
  assert.ok(!('image' in feed.items[0]));
  assert.match(feed.items[1].image, /^https:\/\/api\.memegen\.link\/images\/bihw\//);
  assert.deepEqual(feed.items[1].tags, ['meme']);
});

test('multilingual entries retain language and generated headlines without changing permalinks', async () => {
  const localized = validateRecord({
    ...textPost,
    topic: 'Feedseek / news: Polski tytuł źródłowy (https://example.test/story)',
    language: 'ja',
    content: { kind: 'text', title: '日本語の見出し', text: '日本語の本文' },
  });
  assert.equal(localized.language, 'ja');
  assert.throws(() => validateRecord({ ...textPost, language: 'javascript:alert(1)' }), /invalid_language/);
  const post = { ...localized, id: textPost.id, url: textPost.url, published_at: textPost.published_at };
  const feed = JSON.parse(renderJsonFeed([post]));
  assert.equal(feed.language, 'mul');
  assert.equal(feed.items[0].language, 'ja');
  assert.equal(feed.items[0].title, '日本語の見出し');
  assert.equal(feed.items[0].id, textPost.url);
  assert.match(renderAtom([post]), /<entry xml:lang="ja">/);
  const html = await (await worker.fetch(
    new Request('https://bartek.lol/shitpost/posts/gh-123-1'),
    { FEED: { get: () => ({ json: () => post }) } },
  )).text();
  assert.match(html, /<html lang="ja">/);
  assert.match(html, /<meta property="og:locale" content="ja_JP">/);
});

test('only generated educational details link HTTP(S) sources without credentials', async () => {
  const detail = async (topic, overrides = {}) => (await worker.fetch(
    new Request('https://bartek.lol/shitpost/posts/gh-123-1'),
    { FEED: { get: () => ({ json: () => ({ ...textPost, topic, ...overrides }) }) } },
  )).text();
  assert.match(await detail('Educational / NASA: Venus (https://science.nasa.gov/venus/venus-facts/)'),
    /href="https:\/\/science\.nasa\.gov\/venus\/venus-facts\/" rel="noreferrer">Source<\/a>/);
  for (const topic of ['Manual topic', 'BBC: News (https://example.com/)', 'Educational / Bad (javascript:alert(1))', 'Educational / Bad (https://user:pass@example.com/)']) {
    assert.doesNotMatch(await detail(topic), />Source<\/a>/);
  }
  const forged = 'Educational / NASA: Fake fact (https://phishing.example/paypal)';
  assert.doesNotMatch(await detail(forged, { provider: 'community', submission: { id: 's-1', agent: null } }), />Source<\/a>/);
  assert.doesNotMatch(await detail(forged, { provider: 'community' }), />Source<\/a>/);
  assert.doesNotMatch(await detail(forged, { id: 'ibc-author-20261228' }), />Source<\/a>/);
});

test('publish accepts only the four output languages while preserving old archive validation', () => {
  for (const language of ['pl', 'en', 'zh-Hans', 'ru']) {
    const record = validateRecord({ ...textPost, language });
    assert.equal(validatePublishLanguage(record).language, language);
  }
  for (const language of ['de', 'fr', 'es', 'it', 'ja', null]) {
    const archived = validateRecord({ ...textPost, language });
    if (language) assert.equal(archived.language, language);
    assert.throws(() => validatePublishLanguage(archived), /unsupported_publish_language/);
  }
});

test('validateRecord accepts schema v2 text and meme shapes', () => {
  const text = validateRecord(textPost);
  const meme = validateRecord(memePost);
  assert.equal(text.content.text, textPost.content.text);
  assert.equal(meme.content.template, 'bihw');
  assert.equal('id' in text, false);
});

test('validateRecord shares the roomy text safety ceiling with the generator', () => {
  const longerText = 'x'.repeat(1_200);
  assert.equal(
    validateRecord({ ...textPost, content: { kind: 'text', text: longerText } }).content.text.length,
    1_200,
  );
  assert.throws(
    () => validateRecord({
      ...textPost,
      content: { kind: 'text', text: 'x'.repeat(2_401) },
    }),
    /invalid_text/,
  );
});

test('validateRecord keeps schema v1 readable for already-published posts', () => {
  const legacy = validateRecord({
    ...textPost,
    schema_version: 1,
    content: undefined,
    meme: {
      dialect: 'dzida-core',
      format: 'fake-ui',
      caption: 'stary wpis',
      visual: 'okno błędu',
      alt_text: 'okno błędu',
    },
  });
  assert.equal(legacy.meme.caption, 'stary wpis');
});

test('validateRecord rejects an unknown meme template', () => {
  assert.throws(() => validateRecord({
    ...memePost,
    content: { ...memePost.content, template: 'invented-template' },
  }), /invalid_meme_template/);
});

test('OIDC claims are pinned to this repo, workflow and main branch', () => {
  const now = 1_800_000_000;
  const claims = validateOidcClaims({
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://bartek.lol',
    repository: 'trvny/trvny',
    ref: 'refs/heads/main',
    workflow_ref: 'trvny/trvny/.github/workflows/shitpost-reactor.yml@refs/heads/main',
    event_name: 'schedule',
    runner_environment: 'github-hosted',
    run_id: '123',
    run_attempt: '1',
    exp: now + 300,
    nbf: now - 10,
    iat: now - 10,
  }, now);
  assert.equal(claims.run_id, '123');
});

test('OIDC validation rejects a different repository', () => {
  const now = 1_800_000_000;
  assert.throws(() => validateOidcClaims({
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://bartek.lol',
    repository: 'evil/fork',
    ref: 'refs/heads/main',
    workflow_ref: 'trvny/trvny/.github/workflows/shitpost-reactor.yml@refs/heads/main',
    event_name: 'schedule',
    runner_environment: 'github-hosted',
    run_id: '123',
    run_attempt: '1',
    exp: now + 300,
  }, now), /oidc_invalid_repository/);
});

test('a meme post with a retired template degrades to text instead of failing the feed', () => {
  const retired = { ...memePost, id: 'gh-125-1', content: { ...memePost.content, template: 'retired-template' } };
  const feed = JSON.parse(renderJsonFeed([textPost, retired]));
  assert.equal(feed.items.length, 2);
  assert.ok(!('image' in feed.items[1]));
  assert.match(renderRss([retired]), /<rss version="2\.0"/);
  assert.match(renderAtom([retired]), /<feed /);
});

test('public presentation follows sourced topics and keeps stable entry IDs', async () => {
  const topical = {
    ...textPost,
    topic: "BBC World: AI policy and yesterday's meeting (https://bbc.com/news/example)",
  };
  const feed = JSON.parse(renderJsonFeed([topical]));
  assert.equal(feed.title, 'Reactor');
  assert.equal(feed.items[0].title, "AI policy and yesterday's meeting");
  assert.equal(feed.items[0].id, textPost.url);
  assert.match(renderRss([topical]), /<title>AI policy and yesterday&apos;s meeting<\/title>/);
  assert.match(renderAtom([topical]), /<author><name>TRAVNY<\/name><\/author>/);
  const html = await (await worker.fetch(
    new Request('https://bartek.lol/shitpost/posts/gh-123-1'),
    { FEED: { get: () => ({ json: () => topical }) } },
  )).text();
  assert.match(html, /<h2>AI policy and yesterday&#39;s meeting<\/h2>/);
  assert.ok(!html.includes('Shitpost Reactor'));
  assert.ok(!html.includes('bbc.com/news/example'));
  assert.match(html, /<div class="entry-body">/);
  assert.match(html, /<main class="reading">/);
  assert.match(html, /href="https:\/\/bartek\.lol\/">Back to TRAVNY<\/a>/);
  assert.match(html, /href="\/shitpost\/archive">Full archive<\/a>/);
  assert.match(html, /href="\/shitpost\/">Reactor home<\/a>/);
  assert.match(html, /href="https:\/\/bartek\.lol\/assets\/tokens\.css"/);
  assert.match(html, /property="og:title" content="AI policy and yesterday(?:&#39;|')s meeting"/);
});

test('internal routing prompts do not become published titles', () => {
  const fallback = { ...textPost, topic: 'Bacon Ipsum emergency (Esperanto)' };
  assert.equal(JSON.parse(renderJsonFeed([fallback])).items[0].title,
    'deploy <przeszedł> & aplikacja nie');
});

test('generated editorial headline survives publishing validation and feeds', () => {
  const titled = validateRecord({
    ...textPost,
    topic: null,
    content: { ...textPost.content, title: 'A departmental incident report' },
  });
  assert.equal(titled.content.title, 'A departmental incident report');
  const feed = JSON.parse(renderJsonFeed([{ ...textPost, content: titled.content }]));
  assert.equal(feed.items[0].title, 'A departmental incident report');
  assert.equal(feed.items[0].id, textPost.url);
});

test('editorial retains only the losing draft without leaking candidates to public posts', () => {
  const source = validateRecord(textPost);
  const input = {
    candidates: [
      { provider: 'groq', model: 'model-one', content: { kind: 'text', text: 'first' } },
      { provider: 'orcarouter', model: 'model-two', content: { kind: 'text', text: 'second' } },
    ],
    pick: 1, judge: { provider: 'aihubmix', model: 'judge' }, revised: true, why: 'good',
  };
  const editorial = validateEditorial(input, source);
  assert.equal(editorial.runner_up.content.text, 'first');
  assert.equal(editorial.runner_up.provider, 'groq');
  assert.deepEqual(editorial.winner, { provider: 'orcarouter', model: 'model-two' });
  assert.equal('candidates' in editorial, false);
  assert.equal(editorial.pick, 1);
  assert.equal(editorial.revised, true);
  assert.equal(validateRecord({ ...textPost, editorial }).editorial, undefined);
  assert.equal(validateEditorial({ ...input, candidates: [input.candidates[0]], pick: 0 }, source), null);
  assert.throws(() => validateEditorial({ ...input, pick: 9 }, source), /invalid_editorial_pick/);
  assert.throws(() => validateEditorial({ ...input, candidates: [...input.candidates, input.candidates[0]] }, source),
    /invalid_editorial/);
  assert.throws(() => validateEditorial({ ...input, candidates: [{ provider: 'x', model: 'y',
    content: { kind: 'text', text: 'x'.repeat(2_401) } }] }, source), /invalid_text/);
});
