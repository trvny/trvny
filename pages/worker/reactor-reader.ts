import { REACTOR_HOME_PATH } from '../functions/_shared/shitpost.js';
import { ORIGIN } from '../functions/_shared/page-seo.js';

const READER_ROOT = REACTOR_HOME_PATH.slice(0, -1);
const HUB_HOSTS = new Set(['bartek.lol', 'bartek.travny.workers.dev']);
const READER_FILES = new Set([
  '/', '/archive', '/rss.xml', '/feed.xml', '/atom.xml', '/feed.json', '/sitemap.xml',
  '/browserconfig.xml', '/webmcp.js', '/llms.txt', '/llms-full.txt', '/site.webmanifest',
  '/favicon.svg', '/favicon.ico', '/favicon-16x16.png', '/favicon-32x32.png', '/favicon-96x96.png',
  '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/mstile-150x150.png',
  '/icon-192.png', '/icon-512.png', '/icon-512-maskable.png',
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://bartek.lol; img-src 'self' https://api.memegen.link; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const FEED_PATHS = new Set(['/feed.json', '/feed.xml', '/rss.xml', '/atom.xml']);
const READER_TIMEOUT_MS = 5_000;
const FORWARDED_HEADERS = ['content-type', 'cache-control', 'last-modified'];

type ReaderEnv = { REACTOR_SERVICE?: { fetch(request: Request): Promise<Response> } };

function error(request: Request, message: string, status: number, extra: Record<string, string> = {}) {
  return new Response(request.method === 'HEAD' ? null : message + '\n', {
    status,
    headers: {
      ...extra,
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function unavailable(request: Request, reason: 'binding_missing' | 'invalid_response' | 'timeout' | 'binding_error') {
  console.warn('reactor_reader_unavailable', reason);
  return error(request, 'Reactor unavailable', 503);
}

export async function reactorReader(request: Request, env: ReaderEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!HUB_HOSTS.has(url.hostname)) return null;
  if (url.pathname !== READER_ROOT && !url.pathname.startsWith(READER_ROOT + '/')) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return error(request, 'method not allowed', 405, { allow: 'GET, HEAD' });
  }
  const slashless = url.pathname === READER_ROOT;
  if (slashless || url.protocol !== 'https:') {
    url.protocol = 'https:';
    url.port = '';
    if (slashless) url.pathname = REACTOR_HOME_PATH;
    return Response.redirect(url.href, 308);
  }

  const path = url.pathname.slice(READER_ROOT.length);
  if (!READER_FILES.has(path) && !/^\/posts\/gh-\d+-\d+$/u.test(path)) return error(request, 'not found', 404);
  if (!env.REACTOR_SERVICE) return unavailable(request, 'binding_missing');

  const target = new URL(ORIGIN);
  target.pathname = url.pathname;
  if (path === '/archive' && url.searchParams.has('cursor')) {
    target.searchParams.set('cursor', url.searchParams.get('cursor') ?? '');
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Reactor reader timed out'));
    }, READER_TIMEOUT_MS);
  });
  try {
    const upstream = await Promise.race([
      env.REACTOR_SERVICE.fetch(new Request(target, {
        method: request.method,
        redirect: 'manual',
        signal: controller.signal,
      })),
      deadline,
    ]);
    if (upstream.headers.get('x-reactor-reader') !== '1' || (upstream.status >= 300 && upstream.status < 400)) {
      return unavailable(request, 'invalid_response');
    }
    const headers = new Headers();
    for (const name of FORWARDED_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (FEED_PATHS.has(path)) headers.set('access-control-allow-origin', '*');
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
    headers.set('content-security-policy', CSP);
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
  } catch {
    return unavailable(request, controller.signal.aborted ? 'timeout' : 'binding_error');
  } finally {
    clearTimeout(timer);
  }
}
