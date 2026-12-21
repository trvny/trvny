import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('digest archive and static issues are listed in the sitemap with lastmod', async () => {
  const html = await readFile(new URL('../astro/dist/przeglad/index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="canonical" href="https:\/\/bartek\.lol\/przeglad\/"/);
  const sitemap = await readFile(new URL('../site/sitemap.xml', import.meta.url), 'utf8');
  const digestUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map(([, url]) => url.trim())
    .filter((url) => /^\/przeglad(?:\/|$)/.test(new URL(url).pathname));
  assert.ok(digestUrls.some((url) => new URL(url).pathname === '/przeglad/'));
  for (const url of digestUrls) {
    const date = url.match(/\/(\d{4}-\d{2}-\d{2})\/$/)?.[1];
    if (date) assert.ok(sitemap.includes(`<loc>${url}</loc><lastmod>${date}</lastmod>`), url);
  }
  const entries = (await readdir(new URL('../astro/src/content/digests/', import.meta.url))).filter((name) => name.endsWith('.md'));
  if (entries.length === 0) {
    assert.match(html, /Pierwsze publiczne wydanie/);
  }
});

test('featured project metadata remains in the canonical publication catalog', async () => {
  const posts = JSON.parse(await readFile(new URL('../site/teksty/posts.json', import.meta.url), 'utf8'));
  for (const slug of ['githubowa-kraina', 'token-worldcup', 'grass-mud-horse']) {
    assert.equal(posts.find((post) => post.slug === slug)?.featured, true);
  }
});

// Future generated issues are public HTML, so reject chat-only markup and unsafe embeds.
test('digest files use dated names, ordinary Markdown, and direct source links', async () => {
  const directory = new URL('../astro/src/content/digests/', import.meta.url);
  for (const name of (await readdir(directory)).filter((file) => file.endsWith('.md'))) {
    assert.match(name, /^\d{4}-\d{2}-\d{2}\.md$/);
    const text = await readFile(new URL(name, directory), 'utf8');
    assert.doesNotMatch(text, /<\/?[a-zA-Z!][^>]*>/, `${name} contains raw HTML or a chat component`);
    assert.doesNotMatch(text, /(?:javascript|data):/i, `${name} contains an unsafe URL`);
    assert.match(text, /(?<!!)\[[^\]]+\]\(https?:\/\/[^)]+\)/, `${name} needs a direct source link`);
  }
});
