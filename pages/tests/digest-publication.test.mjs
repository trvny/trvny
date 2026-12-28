import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDigestPosts } from '../functions/_shared/digests.ts';
import { onRequest as texts } from '../functions/teksty/index.ts';
import { onRequestGet as feed } from '../functions/teksty/feed.xml.ts';
import { onRequest as middleware } from '../functions/_middleware.ts';
import { digestTopics } from '../astro/src/lib/digest-topics.mjs';

test('digest archive combines Markdown and magazine topics', () => {
  const headings = [
    { depth: 2, text: '🇵🇱 Polska i świat' },
    { depth: 2, text: '⚽ Piłka nożna' },
    { depth: 2, text: '🤖 AI i technologie — rozszerzony przegląd' },
    { depth: 3, text: 'Motoryzacja' },
  ];
  assert.deepEqual(digestTopics(headings), ['poland', 'world', 'football', 'ai']);
  assert.deepEqual(digestTopics(headings, [{ kind: 'memes' }, { kind: 'football' }]), ['memes', 'football', 'poland', 'world', 'ai']);
});

const posts = [
  { slug: 'old', title: 'Older text', summary: 'Old summary', date: '2026-01', updated: '2026-01-01T00:00:00Z', kind: 'TEXT', tags: [], lang: 'en' },
  { slug: 'token-worldcup', title: 'Token World Cup', titleLang: 'pl', summary: 'Featured', date: '2025-01', updated: '2025-01-01T00:00:00Z', kind: 'TEXT', tags: [], lang: 'en', featured: true },
  { slug: '../broken', title: 'Broken slug', summary: 'Invalid URL', date: '2024-01', updated: '2024-01-01T00:00:00Z', kind: 'TEXT', tags: [] },
];
const issues = [
  { id: '2026-11-02', title: 'News & <more>', description: 'Latest issue', date: '2026-11-02T00:00:00.000Z', updated: '2026-11-03T09:00:00.000Z' },
  { id: '../bad', title: 'Invalid', description: 'Bad slug', date: '2026-11-02T00:00:00.000Z' },
];
const textsPage = await readFile(new URL('../astro/dist/teksty/index.html', import.meta.url), 'utf8');
const warsawToday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(Date.now());
// Calendar arithmetic: 24-hour steps repeat a date when clocks fall back.
const warsawDay = offset => new Date(Date.parse(`${warsawToday}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const homeTargets = ['wxtemp', 'wxcond', 'wxmeta', 'wxnext', 'wxwarn']
  .map(id => `<div id="${id}"></div>`).join('');
const homePage = `<html><head></head><body>${homeTargets}<nav class="fastext"></nav></body></html>`;

function context(path = '/') {
  const ctx = {
    request: new Request(`https://bartek.lol${path}`),
    env: { HUB_BACKEND: { fetch: request => new URL(request.url).pathname === "/__hub/home-data"
      ? Response.json({ weatherState: null }) : new Response(null, { status: 404 }) }, ASSETS: { fetch: (url) => {
      if (url instanceof Request) return Promise.resolve(new Response(path === '/teksty/' ? textsPage : homePage, { headers: { 'content-type': 'text/html' } }));
      if (new URL(url).pathname === '/przeglad/index.json') return Promise.resolve(Response.json(issues));
      if (new URL(url).pathname === '/teksty/posts.json') return Promise.resolve(Response.json(posts));
      return Promise.resolve(new Response('', { status: 404 }));
    } } },
  };
  ctx.next = () => ctx.env.ASSETS.fetch(ctx.request);
  return ctx;
}
function applyRewrite(html, marker, handler) {
  let output = html;
  const element = {
    append: (value) => { output = output.replace(marker, `${value}${marker}`); },
    before: (value) => { output = output.replace(marker, `${value}${marker}`); },
    setInnerContent: (value) => { output = output.replace(`${marker}</div>`, `${marker}${value}</div>`); },
    setAttribute: (name, value) => { output = output.replace(marker, `${marker.slice(0, -1)} ${name}="${value}">`); },
  };
  handler.element(element);
  return output;
}
class FakeRewriter {
  handlers = [];
  on(selector, handler) { this.handlers.push({ selector, handler }); return this; }
  transform(response) {
    const handlers = this.handlers;
    return new Response(new ReadableStream({
      async start(controller) {
        try {
          let html = await response.text();
          for (const { selector, handler } of handlers) {
            const marker = selector.startsWith('#')
              ? `<div id="${selector.slice(1)}">`
              : { head: '</head>', '.fastext': '<nav class="fastext">' }[selector];
            assert.ok(marker && html.includes(marker), `missing rewrite target: ${selector}`);
            html = applyRewrite(html, marker, handler);
          }
          controller.enqueue(new TextEncoder().encode(html));
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    }), { status: response.status, headers: response.headers });
  }
}

test('home and Teksty link latest digest title and archive separately; Atom keeps issue entries', async () => {
  const originalFetch = globalThis.fetch;
  const originalRewriter = globalThis.HTMLRewriter;
  globalThis.fetch = () => Promise.resolve(Response.json({ version: 'https://jsonfeed.org/version/1.1', items: [] }));
  globalThis.HTMLRewriter = FakeRewriter;
  try {
    const homeHtml = await (await middleware(context())).text();
    const textsHtml = await (await texts(context('/teksty/'))).text();
    const xml = await (await feed(context('/teksty/feed.xml'))).text();
    assert.match(homeHtml, /href="\/przeglad\/"/);
    assert.match(homeHtml, /lang="en">Older text/);
    assert.match(homeHtml, /lang="pl">Token World Cup/);
    assert.match(homeHtml, /lang="en">Featured/);
    assert.doesNotMatch(homeHtml, /Invalid/);
    assert.match(homeHtml, /<a class="textdigestcategory" href="\/przeglad\/">CoCzyDziennik<\/a>/);
    assert.match(homeHtml, /<a class="texttitlelink" href="\/przeglad\/2026-11-02\/">News &amp; &lt;more&gt;<\/a>/);
    assert.match(homeHtml, /<a class="textsheadinglink" href="\/teksty\/">P500 · TEKSTY<\/a>/);
    assert.doesNotMatch(homeHtml, /ARCHIWUM/);
    // Teksty uses the built collection, not the mocked request-time digest index.
    assert.doesNotMatch(textsHtml, /News &amp; &lt;more&gt;/);
    assert.ok(homeHtml.includes('P600 · POLECANE'));
    assert.equal([...homeHtml.matchAll(/href="\/teksty\/token-worldcup\/"/g)].length, 1);
    assert.match(homeHtml, /id="featuredRail"><a class="textitem" href="\/teksty\/token-worldcup\/"/);
    assert.doesNotMatch(homeHtml, /<details class="textexpand">/);
    assert.ok(homeHtml.indexOf('CoCzyDziennik') < homeHtml.indexOf('<nav class="fastext">'));
    const archive = textsHtml.indexOf('href="/przeglad/"');
    const article = textsHtml.indexOf('href="/teksty/grass-mud-horse/"');
    const atlas = textsHtml.indexOf('href="/teksty/githubowa-kraina/"');
    const worldcup = textsHtml.indexOf('href="/teksty/token-worldcup/"');
    assert.ok(archive >= 0 && archive < article, 'archive precedes articles');
    assert.ok(article < atlas && atlas < worldcup, 'featured items are not pinned');
    assert.match(textsHtml, /<h2 lang="pl">GitHubowa Kraina<\/h2>/);
    assert.match(xml, /<id>https:\/\/travny\.pages\.dev\/przeglad\/2026-11-02\/<\/id>/);
    assert.match(xml, /<link rel="alternate" href="https:\/\/bartek\.lol\/przeglad\/2026-11-02\/"\/>/);
    assert.ok(xml.indexOf('News &amp; &lt;more&gt;') < xml.indexOf('Older text'));
    assert.match(xml, /<id>https:\/\/bartek\.lol\/teksty\/old\/<\/id>/);
    assert.match(xml, /<entry xml:lang="pl">\s*<title>News &amp; &lt;more&gt;<\/title>\s*<id>https:\/\/travny\.pages\.dev\/przeglad\/2026-11-02\/<\/id>\s*<link rel="alternate" href="https:\/\/bartek\.lol\/przeglad\/2026-11-02\/"\/>\s*<updated>2026-11-03T09:00:00.000Z<\/updated>/);
    assert.doesNotMatch(xml, /Broken slug/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.HTMLRewriter = originalRewriter;
  }
});

test('missing or broken digest index leaves existing publications available', async () => {
  for (const result of [new Response('', { status: 404 }), new Response('not json'), Response.json({})]) {
    const ctx = context();
    ctx.env.ASSETS.fetch = () => Promise.resolve(result);
    assert.deepEqual(await getDigestPosts(ctx), []);
  }
});

test('Teksty redirects return before the Reactor lookup finishes', { timeout: 1000 }, async () => {
  const ctx = context('/teksty');
  const redirect = Response.redirect('https://bartek.lol/teksty/', 301);
  ctx.env.ASSETS.fetch = async () => redirect;
  const { promise, resolve } = Promise.withResolvers();
  ctx.env.REACTOR_LOCAL = { fetch: () => promise };
  try {
    assert.equal(await texts(ctx), redirect);
  } finally {
    resolve(Response.json({ items: [] }));
  }
});

test('home shows only the latest digest and latest Shitpost even when articles dominate', async () => {
  const originalFetch = globalThis.fetch;
  const originalRewriter = globalThis.HTMLRewriter;
  const articles = Array.from({ length: 7 }, (_, index) => ({
    slug: `article-${index + 1}`,
    title: `Article ${index + 1}`,
    summary: 'A normal article',
    date: '2026-11-03',
    updated: new Date(Date.UTC(2026, 10, 3, 12, index)).toISOString(),
    kind: 'TEXT',
    tags: [],
  }));
  const reactor = Array.from({ length: 7 }, (_, index) => ({
    id: `https://shitpost-reactor.travny.workers.dev/posts/gh-1-${index + 1}`,
    url: `https://shitpost-reactor.travny.workers.dev/posts/gh-1-${index + 1}`,
    summary: `Shit ${index + 1} <meme>`,
    language: 'zh-Hans-CN',
    title: `Policy topic ${index + 1}`,
    date_published: new Date(Date.UTC(2026, 10, 2, 12, index + 1)).toISOString(),
  }));
  reactor.push(...Array.from({ length: 10 }, (_, index) => ({
    url: `https://shitpost.bartek.lol/posts/gh-2-${index + 1}`,
    title: `Recently edited older Shitpost ${index + 1}`,
    date_published: '2026-11-02T10:00:00Z',
    date_modified: '2026-11-05T12:00:00Z',
  })));
  globalThis.fetch = () => Promise.resolve(Response.json({ items: reactor }));
  globalThis.HTMLRewriter = FakeRewriter;
  const ctx = context();
  const originalAssetsFetch = ctx.env.ASSETS.fetch;
  ctx.env.ASSETS.fetch = (url) => {
    if (!(url instanceof Request) && new URL(url).pathname === '/teksty/posts.json') {
      return Promise.resolve(Response.json(articles));
    }
    if (!(url instanceof Request) && new URL(url).pathname === '/przeglad/index.json') {
      return Promise.resolve(Response.json([{
        id: '2026-11-01',
        title: 'CoCzyDziennik edition',
        description: 'A digest',
        date: '2026-11-01T00:00:00.000Z',
      }, {
        id: '2026-10-31',
        title: 'Recently edited older digest',
        description: 'An older issue',
        date: '2026-10-31T00:00:00.000Z',
        updated: '2026-11-04T00:00:00.000Z',
      }]));
    }
    return originalAssetsFetch(url);
  };
  try {
    const html = await (await middleware(ctx)).text();
    const start = html.indexOf('<section class="texthome"');
    const end = html.indexOf('</section>', start);
    const listing = html.slice(start, end);
    const [initial, rest] = listing.split('<details class="textexpand">');
    assert.equal((initial.match(/class="textitem/gu) || []).length, 3);
    assert.equal((rest.match(/class="textitem/gu) || []).length, 6);
    assert.equal((listing.match(/class="textitem/gu) || []).length, 9);
    assert.match(rest, /<summary class="texttoggle">/);
    assert.match(rest, /POKAŻ KOLEJNE 6/);
    assert.match(rest, /▲ ZWIŃ/);
    assert.ok(initial.includes('Shit 7 &lt;meme&gt;'));
    assert.match(initial, /lang="zh-Hans-CN"><a[^>]*>Policy topic 7<\/a>/);
    assert.ok(initial.includes('lang="zh-Hans-CN">Shit 7 &lt;meme&gt;'));
    assert.doesNotMatch(listing, /SHITPOST REACTOR|· SHITPOST|SHITPOST OF THE DAY/);
    const titles = (section) => [...section.matchAll(/<h3[^>]*>(?:<a[^>]*>)?([^<]+)(?:<\/a>)?<\/h3>/gu)].map((match) => match[1]);
    assert.deepEqual(titles(initial), ['Article 7', 'Policy topic 7', 'CoCzyDziennik edition']);
    assert.deepEqual(titles(rest), ['Article 6', 'Article 5', 'Article 4', 'Article 3', 'Article 2', 'Article 1']);
    assert.equal(listing.split('href="/przeglad/"').length - 1, 1);
    assert.equal(listing.split('href="/przeglad/2026-11-01/"').length - 1, 1);
    assert.doesNotMatch(listing, /Recently edited older digest|ARCHIWUM/);
    assert.match(listing, /href="\/shitpost\/posts\/gh-1-7"/);
    assert.doesNotMatch(listing, /href="\/shitpost\/posts\/gh-1-6"/);
    assert.match(listing, /href="\/teksty\/">P500 · TEKSTY<\/a>/);
    const reactorHome = 'href="/shitpost/"';
    assert.equal(listing.split(reactorHome).length - 1, 1);
    assert.match(initial, /href="\/shitpost\/">Reactor<\/a>/);
    const textsHtml = await (await texts(context('/teksty/'))).text();
    const main = textsHtml.match(/<main\b[^>]*>[\s\S]*?<\/main>/)?.[0];
    assert.ok(main, 'publication list is present');
    assert.ok(main.includes(reactorHome));
    assert.equal(main.split('href="/przeglad/"').length - 1, 1);
    assert.equal(textsHtml.split('href="/przeglad/"').length - 1, 2, 'one archive link in the list and one in the navigation');
    assert.ok(main.includes('REACTOR ↗'));
    assert.ok(!textsHtml.includes('href="/shitpost/posts/gh-1-7"'));
    const atom = await (await feed(context('/teksty/feed.xml'))).text();
    assert.ok(atom.includes('<link rel="alternate" href="https://bartek.lol/shitpost/posts/gh-1-7"/>'));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.HTMLRewriter = originalRewriter;
  }
});

test('Astro builds the shared shell once on dynamic publication pages', async () => {
  const builtHome = await readFile(new URL('../astro/dist/index.html', import.meta.url), 'utf8');
  for (const html of [builtHome, textsPage]) {
    assert.equal(html.match(/id="trvny-nav-toggle"/g)?.length, 1);
    assert.equal(html.match(/src="\/assets\/nav\.js\?v=\d+"/g)?.length, 1);
    assert.equal(html.match(/src="\/assets\/webmcp\.js\?v=\d+"/g)?.length, 1);
  }
  const styles = await Promise.all([...builtHome.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)]
    .map(match => readFile(new URL('../astro/dist' + match[1], import.meta.url), 'utf8')));
  assert.match(builtHome + styles.join('\n'), /\.texthome\s*\{/);
});

test('texts middleware preserves the rendered shell without another HTML rewrite', async () => {
  const request = new Request('https://bartek.lol/teksty/');
  const response = await middleware({
    request,
    next: async () => new Response(textsPage, { headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(await response.text(), textsPage);
  assert.equal(response.headers.get('content-language'), 'pl');
  assert.match(response.headers.get('vary'), /Accept/i);
  assert.match(response.headers.get('link'), /<\/teksty\/index\.md>/);
});

test('Teksty renders exactly the latest published issue from the Astro collection', async () => {
  const issues = JSON.parse(await readFile(new URL('../astro/dist/przeglad/index.json', import.meta.url), 'utf8'));
  const [latest] = issues.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)
    || Date.parse(b.updated) - Date.parse(a.updated));
  const main = textsPage.match(/<main\b[^>]*>[\s\S]*?<\/main>/)?.[0];
  assert.ok(main);
  const links = [...main.matchAll(/href="(\/przeglad\/[^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(links, latest ? ['/przeglad/', '/przeglad/' + latest.id + '/'] : ['/przeglad/']);
  if (latest) {
    const card = main.match(/<article class="card digest-card">[\s\S]*?<\/article>/)?.[0];
    assert.ok(card);
    assert.match(card, /<a class="digest-archive" href="\/przeglad\/">CoCzyDziennik/);
    const title = card.match(/<h2 lang="pl"><a href="([^"]+)">([^<]+)<\/a><\/h2>/);
    assert.equal(title?.[1], '/przeglad/' + latest.id + '/');
    const entities = { amp: '&', lt: '<', gt: '>', '#39': "'", quot: '"' };
    assert.equal(title?.[2].replace(/&(amp|lt|gt|#39|quot);/g, (_, key) => entities[key]), latest.title);
  }
});

test('Teksty owns its native Astro layout and stylesheet', async () => {
  const page = await readFile(new URL('../astro/src/pages/teksty/index.astro', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /LegacyPage|legacy\/texts\.html/);
  assert.match(page, /<!doctype html>/i);
  assert.match(page, /import '\.\.\/\.\.\/styles\/texts\.css'/);
  assert.match(textsPage, /<html lang="pl">/);
  assert.match(textsPage, /<link rel="canonical" href="https:\/\/bartek\.lol\/teksty\/"\s*\/?\s*>/);
  const styles = await Promise.all([...textsPage.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)]
    .map(match => readFile(new URL(`../astro/dist${match[1]}`, import.meta.url), 'utf8')));
  assert.match(`${textsPage}${styles.join('\n')}`, /\.digest-card\s*\.meta\s*\{/);
});

test('home aliases use one rewrite for publications and weather', async t => {
  const selectors = [];
  class CountingRewriter extends FakeRewriter {
    transform(response) {
      selectors.push(this.handlers.map(handler => handler.selector));
      return super.transform(response);
    }
  }
  const original = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = CountingRewriter;
  t.after(() => { globalThis.HTMLRewriter = original; });
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ items: [] })));
  for (const path of ['/', '/index.html']) {
    const ctx = context(path);
    const backend = ctx.env.HUB_BACKEND;
    ctx.env.HUB_BACKEND = { fetch: request => new URL(request.url).pathname === "/__hub/home-data"
      ? Response.json({
        weatherState: {
          ensemble: { tempC: { median: 7 }, condition: 'clear' },
          forecast: { days: [
            { date: warsawDay(0), tMaxC: { median: -40 } },
            { date: warsawDay(2), tMaxC: { median: 30 } },
            { date: warsawDay(1), tMaxC: { median: 3.4 }, tMinC: { median: -2 }, precipProb: { median: 40 }, condition: 'rain' },
          ] },
          warnings: [{ event: 'Test alert' }],
        },
      }) : backend.fetch(request) };
    const response = await middleware(ctx);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /P500 · TEKSTY/);
    assert.match(html, /News &amp; &lt;more&gt;/);
    assert.match(html, /lang="en">Older text/);
    assert.match(html, /id="wxtemp">7°</);
    assert.match(html, /id="wxcond">☀ Słonecznie</);
    assert.match(html, /id="wxmeta">odczuwalna/);
    assert.match(html, /id="wxnext">jutro <b>3° \/ -2°<\/b> · \S+ Deszcz · opady 40%</u);
    assert.match(html, /id="wxwarn" class="wxwarn show">⚠ Test alert</);
    assert.equal(response.headers.get('content-language'), 'pl');
  }
  assert.equal(selectors.length, 2);
  for (const pass of selectors) {
    assert.ok(pass.includes('.fastext'));
    for (const id of ['#tvchips', '#tvbig', '#tvcount']) assert.ok(!pass.includes(id));
    assert.ok(pass.includes('#wxtemp'));
  }
});
