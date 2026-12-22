import assert from 'node:assert/strict';
import { test } from 'vitest';
import worker from './worker-fixture.mjs';
import { renderAtom, renderJsonFeed, renderRss } from '../worker.ts';
import { ICON_SVG, renderIco, renderPng } from '../icons.mjs';

const post = {
  id: 'gh-123-1',
  generated_at: '2026-10-01T18:00:00.000Z',
  published_at: '2026-10-01T18:01:00.000Z',
  url: 'https://shitpost-reactor.travny.workers.dev/posts/gh-123-1',
  provider: 'openrouter',
  model: 'free-model',
  skill: { source: 'https://example.test/skill.zip', sha256: 'abc' },
  topic: null,
  schema_version: 2,
  content: { kind: 'text', text: 'deploy przeszedł. aplikacja nie.' },
};

test('public feed title and icon metadata stay aligned', () => {
  const rss = renderRss([post]);
  const atom = renderAtom([post]);
  const json = JSON.parse(renderJsonFeed([post]));

  assert.match(rss, /<title>Reactor<\/title>/);
  assert.match(rss, /<image>[\s\S]*favicon-96x96\.png/);
  assert.match(atom, /<title>Reactor<\/title>/);
  assert.match(atom, /<icon>https:\/\/shitpost\.bartek\.lol\/favicon\.svg<\/icon>/);
  assert.match(atom, /<logo>https:\/\/shitpost\.bartek\.lol\/icon-512\.png<\/logo>/);
  assert.equal(json.title, 'Reactor');
  assert.equal(json.favicon, 'https://shitpost.bartek.lol/favicon-32x32.png');
  assert.equal(json.icon, 'https://shitpost.bartek.lol/icon-512.png');
});

test('individual posts expose truthful BlogPosting schema and publication date', async () => {
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/posts/gh-123-1'), {
    FEED: {
      get: async (key) => key === `posts/${post.id}.json`
        ? { json: async () => post }
        : null,
    },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  const match = html.match(/<head>[\s\S]*?<script type="application\/ld\+json">([^<]+)<\/script>[\s\S]*?<\/head>/);
  assert.ok(match, 'BlogPosting data must be inside the document head');
  const schema = JSON.parse(match[1]);
  assert.equal(schema['@type'], 'BlogPosting');
  assert.equal(schema['@id'], 'https://bartek.lol/shitpost/posts/gh-123-1#post');
  assert.equal(schema.mainEntityOfPage['@id'], 'https://bartek.lol/shitpost/posts/gh-123-1');
  assert.equal(schema.headline, 'deploy przeszedł. aplikacja nie.');
  assert.equal(schema.articleBody, post.content.text);
  assert.equal(schema.datePublished, post.published_at);
  assert.equal(schema.inLanguage, 'pl');
  assert.match(html, /<meta property="og:type" content="article">/);
  assert.deepEqual(schema.author, {
    '@type': 'Organization',
    name: 'Reactor',
    url: 'https://bartek.lol/shitpost/',
  });
  assert.match(html, /<time datetime="2026-10-01T18:01:00.000Z">/);
});

test('sitemap includes canonical post URLs from one current archive index read', async () => {
  let reads = 0;
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/sitemap.xml'), {
    FEED: {
      get: async (key) => {
        reads++;
        assert.equal(key, 'index.json');
        return {
          customMetadata: { archive_index_version: '2' },
          json: async () => [
            { id: 'gh-123-1', published_at: '2026-12-10T12:00:00Z' },
            { id: 'gh-124-1', published_at: '2026-12-11T12:00:00Z' },
            { id: 'private-proposal', published_at: '2026-12-11T12:00:00Z' },
          ],
        };
      },
      list: async () => assert.fail('sitemap must not list R2'),
    },
  });
  assert.equal(reads, 1);
  assert.equal(response.status, 200);
  const xml = await response.text();
  assert.deepEqual([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]), [
    'https://bartek.lol/shitpost/',
    'https://bartek.lol/shitpost/archive',
    'https://bartek.lol/shitpost/posts/gh-124-1',
    'https://bartek.lol/shitpost/posts/gh-123-1',
  ]);
  assert.deepEqual([...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => match[1]), [
    '2026-12-11T12:00:00.000Z', // home: newest post
    '2026-12-11T12:00:00.000Z', // archive: newest post
    '2026-12-11T12:00:00.000Z',
    '2026-12-10T12:00:00.000Z',
  ]);
});

test('sitemap recovers older post URLs from a legacy index', async () => {
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/sitemap.xml'), {
    FEED: {
      get: async () => ({
        json: async () => [{ id: 'gh-124-1', published_at: '2026-12-11T12:00:00Z' }],
      }),
      list: async () => ({
        objects: [{ key: 'posts/gh-123-1.json', uploaded: new Date('2026-12-10T12:00:00Z') }],
        truncated: false,
      }),
    },
  });
  const xml = await response.text();
  assert.match(xml, /<loc>https:\/\/bartek\.lol\/shitpost\/posts\/gh-123-1<\/loc>/);
  assert.match(xml, /<loc>https:\/\/bartek\.lol\/shitpost\/posts\/gh-124-1<\/loc>/);
});

test('sitemap keeps stable pages during an archive storage outage', async () => {
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/sitemap.xml'), {
    FEED: { get: async () => { throw new Error('R2 unavailable'); } },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
  assert.match(await response.text(), /<loc>https:\/\/bartek\.lol\/shitpost\/archive<\/loc>/);
});

test('homepage hides the description while retaining discovery metadata', async () => {
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/'), {
    FEED: { get: () => null },
  });
  const html = await response.text();
  const body = html.slice(html.indexOf('<body>'));
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)?.[1]?.replace(/<!--[\s\S]*?-->/g, "");
  assert.ok(head, 'Verification metadata must be inside <head>');
  const metaTags = head.match(/<meta\b[^>]*>/gi) ?? [];
  const hasVerification = (name, content) => metaTags.some((tag) => {
    const attributes = Object.fromEntries(
      [...tag.matchAll(/\s+(name|content)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
        .map(([, name, quoted, singleQuoted, bare]) => [name.toLowerCase(), quoted ?? singleQuoted ?? bare]),
    );
    return attributes.name?.toLowerCase() === name && attributes.content === content;
  });

  assert.match(html, /<title>Reactor<\/title>/);
  assert.ok(hasVerification("msvalidate.01", "23A368B2C5F4DF3471A67EA6CB057149"), "Bing verification must be an active meta tag inside head");
  assert.ok(hasVerification("google-site-verification", "Qu5-7v2tWoKtUYUVlQXisaFkGGVEImYlmycKDUg0QBw"), "Google verification must be an active meta tag inside head");
  assert.match(html, /rel="describedby" href="\/shitpost\/llms\.txt"/);
  assert.match(html, /rel="manifest" href="\/shitpost\/site\.webmanifest"/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /mask-icon/);
  assert.match(body, /<header class="masthead"[^>]*>[\s\S]*?<h1><a href="\/shitpost\/">Reactor<\/a><\/h1>\s*<div class="feeds">/);
  const masthead = body.match(/<header class="masthead"[^>]*>([\s\S]*?)<\/header>/)?.[1];
  assert.ok(masthead);
  assert.match(masthead, /<a href="\/shitpost\/archive">Full archive<\/a>/);
  assert.doesNotMatch(body, /Automatycznie generowane polskie shitposty/);
});

test('version endpoint exposes only a valid injected GitHub SHA', async () => {
  const sha = 'a'.repeat(40);
  const valid = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/version'), { DEPLOY_COMMIT: sha });
  assert.equal(await valid.text(), `${sha}\n`);
  const unknown = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/version'), {});
  assert.equal(await unknown.text(), 'unknown\n');
  const invalid = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/version'), { DEPLOY_COMMIT: 'not-a-hash' });
  assert.equal(await invalid.text(), 'unknown\n');
});

test('robots policy explicitly welcomes AI crawlers and everyone else', async () => {
  const response = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/robots.txt'), {});
  const text = await response.text();

  assert.match(text, /User-agent: GPTBot/);
  assert.match(text, /User-agent: ChatGPT-User/);
  assert.match(text, /User-agent: ClaudeBot/);
  assert.match(text, /^User-agent: Claude-Agent$/m);
  assert.match(text, /^User-agent: Claude-Web$/m);
  assert.match(text, /^User-agent: Google-Agent$/m);
  assert.match(text, /^User-agent: Googlebot-Mobile$/m);
  assert.match(text, /^User-agent: APIs-Google$/m);
  assert.match(text, /^User-agent: QwantBot$/m);
  assert.match(text, /^User-agent: SeznamBot$/m);
  assert.match(text, /^User-agent: MojeekBot$/m);
  assert.match(text, /^User-agent: SeekportBot$/m);
  assert.match(text, /^User-agent: search\.marginalia\.nu$/m);
  assert.match(text, /User-agent: PerplexityBot/);
  assert.match(text, /User-agent: Meta-ExternalAds/);
  assert.match(text, /User-agent: facebookexternalhit/);
  assert.match(text, /User-agent: HatchFeed/);
  assert.match(text, /User-agent: Google-Extended/);
  assert.match(text, /User-agent: Applebot-Extended/);
  assert.match(text, /User-agent: \*\nContent-Signal: ai-train=yes, search=yes, ai-input=yes\nAllow: \//);
  assert.match(text, /Sitemap: https:\/\/bartek\.lol\/shitpost\/sitemap\.xml/);
});

test('llms.txt exposes canonical feeds and discovery routes', async () => {
  const response = await worker.fetch(new Request('https://bartek.lol/shitpost/llms.txt'), {});
  const text = await response.text();

  assert.match(text, /^# Reactor/m);
  assert.match(text, /RSS 2\.0/);
  assert.match(text, /Atom 1\.0/);
  assert.match(text, /JSON Feed 1\.1/);
  assert.match(text, /^- \[RSS 2\.0\]\(https:\/\/bartek\.lol\/shitpost\/rss\.xml\)$/m);
  assert.match(text, /^- \[Atom 1\.0\]\(https:\/\/bartek\.lol\/shitpost\/atom\.xml\)$/m);
  assert.match(text, /^- \[JSON Feed 1\.1\]\(https:\/\/bartek\.lol\/shitpost\/feed\.json\)$/m);
  assert.match(text, /^- \[Full archive\]\(https:\/\/bartek\.lol\/shitpost\/archive\)$/m);
  assert.match(text, /Existing Atom feed IDs and entry identifiers are preserved/);
  assert.match(text, /Robots policy/);
  assert.match(text, /site\.webmanifest/);
});

test('web manifest propagates raster, SVG and maskable icons', async () => {
  const response = await worker.fetch(new Request('https://shitpost-reactor.travny.workers.dev/site.webmanifest'), {});
  const manifest = JSON.parse(await response.text());

  assert.equal(manifest.name, 'Reactor');
  assert.equal(manifest.theme_color, '#111111');
  assert.ok(manifest.icons.some((icon) => icon.src === '/favicon.svg' && icon.sizes === 'any'));
  assert.ok(manifest.icons.some((icon) => icon.src === '/icon-192.png'));
  assert.ok(manifest.icons.some((icon) => icon.src === '/icon-512.png'));
  assert.ok(manifest.icons.some((icon) => icon.src === '/icon-512-maskable.png' && icon.purpose === 'maskable'));
});

test('generated favicon formats have valid signatures', () => {
  assert.match(ICON_SVG, /^<svg/);
  assert.deepEqual(Array.from(renderPng(32).slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(Array.from(renderIco(32).slice(0, 6)), [0, 0, 1, 0, 1, 0]);
});

test('collection pages expose site and archive schema', async () => {
  for (const path of ['/', '/archive']) {
    const r = await worker.fetch(new Request('https://bartek.lol/shitpost' + path), { FEED: { get: async () => null, list: async () => ({ objects: [], truncated: false }) } });
    assert.equal(r.status, 200);
    const html = await r.text();
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.ok(schema['@graph'].some(x => x['@type'] === 'WebSite'));
    assert.ok(schema['@graph'].some(x => x['@type'] === 'CollectionPage' && x.url === 'https://bartek.lol/shitpost' + path));
    if (path === '/archive') {
      const breadcrumbs = schema['@graph'].find(x => x['@type'] === 'BreadcrumbList');
      assert.deepEqual(breadcrumbs?.itemListElement, [
        { '@type': 'ListItem', position: 1, name: 'Reactor', item: 'https://bartek.lol/shitpost/' },
        { '@type': 'ListItem', position: 2, name: 'Full archive', item: 'https://bartek.lol/shitpost/archive' },
      ]);
    }
  }
});

test('full LLM guide extends the same public discovery contract', async () => {
  const origin = 'https://bartek.lol/shitpost';
  const short = await (await worker.fetch(new Request(origin + '/llms.txt'), {})).text();
  const fullResponse = await worker.fetch(new Request(origin + '/llms-full.txt'), {});
  assert.equal(fullResponse.status, 200);
  const full = await fullResponse.text();
  assert.ok(full.startsWith(short));
  assert.match(full, /API details/);
  assert.match(full, /never direct publication/);
});
