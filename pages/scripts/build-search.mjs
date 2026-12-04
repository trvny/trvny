import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { argv } from 'node:process';

const ORIGIN = 'https://bartek.lol';
const SITE = fileURLToPath(new URL('../site/', import.meta.url));

export function attribute(tag, name) {
  const match = [...tag.matchAll(/\s+([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
    .find(parts => parts[1].toLowerCase() === name);
  return match?.slice(2).find(value => value !== undefined);
}

export function canonicalSearchPath(html, file) {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1];
  if (!head) return null;
  const tags = [...head.matchAll(/<(?:meta|link)\b[^>]*>/gi)].map(match => match[0]);
  if (tags.some(tag => ['robots', 'googlebot', 'bingbot'].includes(attribute(tag, 'name')?.toLowerCase())
    && /(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(attribute(tag, 'content') || ''))) return null;
  const canonicals = tags.filter(tag => attribute(tag, 'rel')?.toLowerCase() === 'canonical');
  if (canonicals.length !== 1) return null;
  try {
    const url = new URL(attribute(canonicals[0], 'href'));
    if (url.origin !== ORIGIN || url.search || url.hash || url.username || url.password) return null;
    const path = '/' + file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
    return url.pathname === path ? path : null;
  } catch {
    return null;
  }
}

export async function collectSearchPages(site) {
  const pages = [];
  for (const entry of await readdir(site, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
    const source = join(entry.parentPath, entry.name);
    const file = relative(site, source).split(sep).join('/');
    const html = await readFile(source, 'utf8');
    const path = canonicalSearchPath(html, file);
    if (path !== null) pages.push({ file, path });
  }
  return pages.sort((a, b) => a.path.localeCompare(b.path));
}

async function build() {
  const pages = await collectSearchPages(SITE);
  if (!pages.length) throw new Error('No canonical search pages');
  const stage = await mkdtemp(join(tmpdir(), 'travny-search-'));
  const output = join(SITE, 'pagefind');
  try {
    for (const { file } of pages) {
      const target = join(stage, file);
      await mkdir(fileURLToPath(new URL('.', pathToFileURL(target))), { recursive: true });
      await writeFile(target, await readFile(join(SITE, file)));
    }
    await rm(output, { recursive: true, force: true });
    // One cross-language index; search from Polish and English pages alike.
    execFileSync('npm', ['exec', '--no', '--', 'pagefind', '--site', stage,
      '--output-path', output, '--force-language', 'en',
      '--exclude-selectors', '#trvny-nav-drawer, #trvny-nav-toggle, #trvny-nav-backdrop, [data-astro-transition-persist], .crumb'],
    { cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit' });
    await writeFile(join(output, 'pages.json'), JSON.stringify({
      version: 1, pages: pages.map(({ path }) => ORIGIN + path),
    }, null, 2) + '\n');
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) await build();
