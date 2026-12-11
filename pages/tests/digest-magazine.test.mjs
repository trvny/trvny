import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { magazineSchema, magazineJsonSchema } from '../astro/src/lib/digest-schema.mjs';
import { renderDigestMagazine, magazineToMarkdown } from '../astro/src/lib/digest-render.mjs';
import { isHttpsUrl, isDigestMediaUrl, chartMax, digestEmbed } from '../astro/src/lib/digest-magazine.mjs';

test('digest links reject unsafe protocols, credentials and ambiguous paths', () => {
  for (const value of ['http://example.org', 'javascript:alert(1)', '//example.org/a', 'https://user:pass@example.org', 'https://example.org\\a', 'https://example.org/a b']) {
    assert.equal(isHttpsUrl(value), false, value);
  }
  assert.equal(isHttpsUrl('https://example.org/story?q=1'), true);
});

test('digest media allows dedicated assets and HTTPS only', () => {
  assert.equal(isDigestMediaUrl('/przeglad/assets/meme.svg'), true);
  assert.equal(isDigestMediaUrl('https://example.org/clip.mp4'), true);
  assert.equal(isDigestMediaUrl('/assets/digest/meme.svg'), false);
  for (const value of ['/przeglad/assets/../other.svg', '/przeglad/assets/%2e%2e.svg', '/przeglad/assets/a.html', 'data:image/svg+xml,x', '//example.org/a.png']) {
    assert.equal(isDigestMediaUrl(value), false, value);
  }
});

test('chart has nonzero scale even for all-zero data', () => {
  assert.equal(chartMax([{ value: 0 }]), 1);
  assert.equal(chartMax([{ value: 2 }, { value: 10 }]), 10);
});

test('official source links produce restricted player URLs', () => {
  const youtube = { provider: 'YouTube', src: 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE', format: 'wide' };
  assert.deepEqual(digestEmbed('https://www.youtube.com/watch?v=M7lc1UVf-VE&autoplay=1'), youtube);
  assert.deepEqual(digestEmbed('https://youtu.be/M7lc1UVf-VE'), youtube);
  assert.deepEqual(digestEmbed('https://vimeo.com/76979871?autoplay=1'), {
    provider: 'Vimeo', src: 'https://player.vimeo.com/video/76979871?autoplay=0&dnt=1', format: 'wide',
  });
  assert.deepEqual(digestEmbed('https://www.tiktok.com/@scout2015/video/6718335390845095173'), {
    provider: 'TikTok', src: 'https://www.tiktok.com/player/v1/6718335390845095173?autoplay=0&description=1', format: 'portrait',
  });
  assert.deepEqual(digestEmbed('https://open.spotify.com/episode/7makk4oTQel546B0PZlDM5'), {
    provider: 'Spotify', src: 'https://open.spotify.com/embed/episode/7makk4oTQel546B0PZlDM5', format: 'audio',
  });
  for (const url of ['https://youtube.com.evil.test/watch?v=M7lc1UVf-VE', 'https://www.youtube.com:444/watch?v=M7lc1UVf-VE', 'https://youtu.be/not-an-id', 'https://www.youtube.com/watch?v=%3Cscript%3E', 'https://example.org/embed', 'https://www.tiktok.com/@x/video/1234/anything', 'javascript:alert(1)']) {
    assert.equal(digestEmbed(url), null, url);
  }
});

test('public JSON schema is generated from shared validator', async () => {
  const published = JSON.parse(await readFile(new URL('../astro/public/przeglad/magazine.schema.json',import.meta.url),'utf8'));
  assert.deepEqual(published,magazineJsonSchema());
});

test('shared renderer escapes content, renders rich media, cards and callouts', () => {
  const magazine = magazineSchema.parse({
    cover:{src:'https://example.com/cover.gif',alt:'Cover "quoted"',credit:'Creator'},
    stats:[{label:'Count',value:'10'}],
    sections:[{
      kind:'news',title:'Latest <script>',layout:'feature',
      gallery:[{kind:'video',src:'https://example.com/video.mp4',alt:'Clip',credit:'Creator',transcript:'Description'}],
      chart:{title:'Chart',unit:'units',items:[{label:'A',value:1},{label:'B',value:2}]},
      table:{title:'Data',columns:['A','B'],rows:[['a','b']]},
      cards:[{title:'<img src=x onerror=alert(1)>',body:'Text & details',
        media:{kind:'embed',src:'https://youtu.be/M7lc1UVf-VE',alt:'Video',credit:'Creator'},
        price:'0 PLN',facts:[{label:'Store',value:'Example'}],links:[{label:'Source',url:'https://example.com/a?x=1&y=2'}]}],
      callouts:[{title:'Tip',body:'Helpful',tone:'tip'}],
    }],
  });
  const lead=renderDigestMagazine(magazine,'lead');
  const sections=renderDigestMagazine(magazine,'sections');
  assert.match(lead,/<template><img src="https:\/\/example\.com\/cover\.gif"/);
  assert.match(lead,/alt="Cover &quot;quoted&quot;"/);
  assert.match(sections,/<template><video controls playsinline preload="none"/);
  assert.match(sections,/<template><iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/M7lc1UVf-VE"/);
  assert.doesNotMatch((lead + sections).replace(/<template>[\s\S]*?<\/template>/g, ""), /<(?:img|iframe|video|source)\b[^>]*\bsrc="https:/i);
  assert.match(sections,/sandbox="allow-scripts allow-same-origin allow-presentation"/);
  assert.match(sections,/<meter min="0" max="2" value="1"/);
  assert.match(sections,/<table>/);
  assert.match(sections,/digest-card featured/);
  assert.match(sections,/callout tone-tip/);
  assert.match(sections,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(sections,/x=1&amp;y=2/);
  assert.doesNotMatch(sections,/<script|<img src=x/);
  assert.match(magazineToMarkdown(magazine),/https:\/\/example\.com\/cover\.gif/);
  assert.match(magazineToMarkdown(magazine),/0 PLN/);
});

test('Markdown source URLs preserve literal entity-like query values', () => {
  const magazine = {sections:[{kind:'news',title:'News',cards:[{title:'Source',links:[
    {label:'Original',url:'https://example.com/?ref=x&copy;y'},
  ]}]}]};
  assert.match(magazineToMarkdown(magazine), /ref=x&amp;copy;y/);
});

test('Markdown export preserves editorial paragraphs and neutralizes block markers', () => {
  const magazine = {sections:[{kind:'news',title:'News',cards:[{title:'Story',body:'First paragraph.\n \t  \n2026. A year in review\n- Not a list\n---\n    Not code\n\n  \tStill not code & details'}]}]};
  const result = magazineToMarkdown(magazine);
  assert.match(result, /First paragraph\.\n\n2026\\\. A year in review/);
  assert.ok(result.includes('\\- Not a list'));
  assert.ok(result.includes('\\---'));
  assert.ok(result.includes('&#32;&#32;&#32;&#32;Not code'));
  assert.ok(result.includes('&#32;&#32;&#9;Still not code &amp; details'));
});
