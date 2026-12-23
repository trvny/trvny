import { ORIGIN } from "./page-seo.ts";
import type { HubContext } from "./types.ts";

// Explicit Markdown variants only; never guess a filesystem path from Accept.
const ATLAS = "/teksty/githubowa-kraina";
const ATLAS_PATHS = new Set([ATLAS, ATLAS + "/", ATLAS + "/index.html"]);
const RADIO = "/radio";
const RADIO_PATHS = new Set([RADIO, RADIO + "/", RADIO + "/index.html"]);
const TV = "/tv";
const TV_PATHS = new Set([TV, TV + "/", TV + "/index.html"]);
export const isStaticMarkdownPage = (pathname: string): boolean => ATLAS_PATHS.has(pathname) || RADIO_PATHS.has(pathname) || TV_PATHS.has(pathname);
export const ASTRO_MARKDOWN_ROUTES = ["/lab/", "/about/", "/lab/tokenizer/", "/przeglad/"];
const LAB_SHELL_ROUTES = new Set([...ASTRO_MARKDOWN_ROUTES, "/lab/field-notes/"]);
function directoryPath(pathname: string): string {
  return pathname.replace(/\/index\.html$/, "/").replace(/\/?$/, "/");
}
function digestPath(pathname: string): boolean {
  return /^\/przeglad\/\d{4}-\d{2}-\d{2}\/$/.test(pathname);
}

export function isAstroShellPage(pathname: string): boolean {
  const path = directoryPath(pathname);
  return LAB_SHELL_ROUTES.has(path) || digestPath(path);
}

const PATHS = new Map([
  ...[...ATLAS_PATHS].map((path): [string, string] => [path, ATLAS + "/index.md"]),
  ...[...RADIO_PATHS].map((path): [string, string] => [path, RADIO + "/index.md"]),
  ["/", "/index.md"], ["/index.html", "/index.md"],
  ...[...TV_PATHS].map((path): [string, string] => [path, TV + "/index.md"]),
  ["/teksty", "/teksty/index.md"], ["/teksty/", "/teksty/index.md"], ["/teksty/index.html", "/teksty/index.md"],
]);

export function markdownPath(pathname: string): string | null {
  const path = directoryPath(pathname);
  if (ASTRO_MARKDOWN_ROUTES.includes(path) || digestPath(path)) return path + "index.md";
  return PATHS.get(pathname) || null;
}

export function prefersMarkdown(accept = ""): boolean {
  const types = new Map<string, number>();
  for (const entry of accept.split(",")) {
    const [raw, ...params] = entry.trim().toLowerCase().split(";");
    const quality = params.map(p => p.trim()).find(p => p.startsWith("q="));
    const q = quality ? Number(quality.slice(2)) : 1;
    if (raw && Number.isFinite(q) && q >= 0 && q <= 1) types.set(raw.trim(), q);
  }
  const md = types.get("text/markdown") ?? 0;
  const html = types.get("text/html") ?? types.get("text/*") ?? types.get("*/*") ?? 0;
  return md > 0 && md >= html;
}

export function varyAccept(headers: Headers): void {
  const values = (headers.get("vary") || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!values.some(value => ["accept", "*"].includes(value.toLowerCase()))) values.push("Accept");
  headers.set("vary", values.join(", "));
}

export function withMarkdownVary(response: Response, pathname: string): Response {
  if (!markdownPath(pathname)) return response;
  const headers = new Headers(response.headers);
  varyAccept(headers);
  return new Response(response.body, {
    status: response.status, statusText: response.statusText, headers,
  });
}

function markdownLinks(path: string): string {
  const canonical = ORIGIN + path.slice(0, -"index.md".length);
  return `<${canonical}>; rel="canonical", </llms.txt>; rel="describedby"`;
}

export function withMarkdownCanonical(response: Response, pathname: string): Response {
  if ((!response.ok && response.status !== 304) || !pathname.endsWith("/index.md")) return response;
  const page = pathname.slice(0, -"index.md".length);
  if (markdownPath(page) !== pathname) return response;
  const headers = new Headers(response.headers);
  headers.append("link", markdownLinks(pathname));
  return new Response(response.body, {
    status: response.status, statusText: response.statusText, headers,
  });
}

export async function negotiateMarkdown(context: HubContext, url: URL): Promise<Response | null> {
  const path = markdownPath(url.pathname);
  if (!path || !["GET", "HEAD"].includes(context.request.method)
    || !prefersMarkdown(context.request.headers.get("accept") || "")
    || !context.env?.ASSETS?.fetch) return null;
  const assetUrl = new URL(path, url.origin);
  let asset: Response;
  try {
    asset = await context.env.ASSETS.fetch(new Request(assetUrl, { method: context.request.method }));
  } catch {
    return null;
  }
  if (!asset.ok) return null;
  const headers = new Headers(asset.headers);
  for (const name of ["content-length", "content-encoding", "etag", "last-modified", "content-range"]) headers.delete(name);
  headers.set("content-type", "text/markdown; charset=utf-8");
  headers.set("cache-control", "private, no-store");
  varyAccept(headers);
  headers.set("link", `${markdownLinks(path)}, <${path}>; rel="alternate"; type="text/markdown"`);
  return new Response(context.request.method === "HEAD" ? null : asset.body, { headers });
}
