import { randomBytes } from "node:crypto";
import { isAstroShellPage, isStaticMarkdownPage, markdownPath, negotiateMarkdown, prefersMarkdown, varyAccept, withMarkdownCanonical, withMarkdownVary } from "./_shared/markdown.ts";
import { NAV_BODY, pageShellHead } from "./_shared/page-shell.ts";
import { loadHomeData } from "../worker/home-data.js";
import { loadHomePublications } from "./_shared/home-publications.ts";
import { ORIGIN } from "./_shared/page-seo.ts";
import { crossSiteSitemap } from "./_shared/cross-site-sitemap.ts";
import { isTvRoute, tvRoute } from "../worker/tv-api.js";
import { forwardHubRequest } from "./_shared/hub-backend.ts";
import { breadcrumbJson } from "../astro/src/lib/breadcrumbs.mjs";
import { digestArticleJson } from "../astro/src/lib/digest-article.mjs";
import { MAGAZINE_HEAD } from "../astro/src/lib/digest-magazine.mjs";
import { renderDigestMagazine } from "../astro/src/lib/digest-render.mjs";
import { digestApi, getPublishedIssue, listPublishedIssues, staticDigestIndex, renderDigestMarkdown, markdownResponse } from "./_shared/digest-runtime.ts";
import { escapeHtml } from "./_shared/html.ts";
import type { DigestIssue, DigestIssueListItem, HubContext, StaticDigestItem } from "./_shared/types.ts";

// Edge rules also cover static paths that bypass Functions.
const CANONICAL_HOST = new URL(ORIGIN).hostname;
const REDIRECT_HOSTS = new Set(["tvpi.pages.dev", "travny.pages.dev", "www.bartek.lol"]);
const PREVIEW_SUFFIX = ".travny.pages.dev";
const AGENT_DISCOVERY = new Map([
  ["/.well-known/api-catalog", 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'],
  ["/.well-known/ard.json", "application/ard+json"],
  ["/openapi.json", "application/json"],
  ["/przeglad/openapi.json", "application/json"],
  ["/przeglad/magazine.schema.json", "application/schema+json"],
  ["/przeglad/llms.txt", "text/plain"],
  ["/.well-known/ai-catalog.json", "application/ai-catalog+json"],
  ["/.well-known/aistee-oauth-client.json", "application/json"],
]);

function isPreviewHost(hostname: string): boolean {
  return hostname.endsWith(PREVIEW_SUFFIX);
}

const CONDITIONS: Record<string, [string, string]> = {
  clear: ["Słonecznie", "☀"],
  clouds: ["Pochmurno", "☁"],
  fewclouds: ["Mało chmur", "⛅"],
  rain: ["Deszcz", "🌧"],
  drizzle: ["Mżawka", "🌦"],
  snow: ["Śnieg", "❄"],
  thunder: ["Burza", "⚡"],
  storm: ["Burza", "⚡"],
  fog: ["Mgła", "🌫"],
  mist: ["Mgiełka", "🌫"],
  unknown: ["Brak danych", "•"],
};

interface MedianGroup {
  median?: unknown;
}

interface WeatherState {
  ensemble?: {
    tempC?: MedianGroup;
    feelsC?: MedianGroup;
    windMs?: MedianGroup;
    humidity?: MedianGroup;
    condition?: string;
  };
  airQuality?: {
    europeanAqi?: unknown;
    topPollen?: { species?: unknown; grains?: unknown };
  };
  warnings?: unknown;
  forecast?: {
    days?: { date?: string; tMaxC?: MedianGroup; tMinC?: MedianGroup; precipProb?: MedianGroup; condition?: string }[];
  };
}

interface WeatherView {
  temperature: string;
  condition: string;
  meta: string;
  tomorrow: string;
  warning: string;
}

function roundMedian(group: MedianGroup | undefined): number | null {
  const value = group?.median;
  return value != null && Number.isFinite(Number(value)) ? Math.round(Number(value)) : null;
}

function aqiClass(value: unknown): [string, string] {
  const aqi = Number(value);
  if (!Number.isFinite(aqi)) return ["mid", "?"];
  if (aqi <= 40) return ["good", String(Math.round(aqi))];
  if (aqi <= 80) return ["mid", String(Math.round(aqi))];
  return ["bad", String(Math.round(aqi))];
}

function renderTomorrow(forecast: WeatherState["forecast"]): string {
  // sv-SE formats as YYYY-MM-DD, the key used by weather-feed.
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date());
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const day = (Array.isArray(forecast?.days) ? forecast.days : []).find((item) => item?.date === tomorrow);
  const high = roundMedian(day?.tMaxC);
  if (!day || high == null) return "";
  const low = roundMedian(day.tMinC);
  const rain = roundMedian(day.precipProb);
  const [text, icon] = CONDITIONS[day.condition ?? ""] || CONDITIONS.unknown;
  return `jutro <b>${high}°${low == null ? "" : ` / ${low}°`}</b> · ${icon} ${escapeHtml(text)}${rain == null ? "" : ` · opady ${rain}%`}`;
}

function renderWeather(state: WeatherState | null | undefined): WeatherView | null {
  if (!state) return null;

  const ensemble = state.ensemble || {};
  const temperature = roundMedian(ensemble.tempC);
  const feels = roundMedian(ensemble.feelsC);
  const wind = roundMedian(ensemble.windMs);
  const humidity = roundMedian(ensemble.humidity);
  // No "" key exists in CONDITIONS, so ?? "" selects the same fallback as
  // the original undefined index did.
  const [conditionText, conditionIcon] = CONDITIONS[ensemble.condition ?? ""] || CONDITIONS.unknown;
  const air = state.airQuality || {};
  const [airClass, airValue] = aqiClass(air.europeanAqi);

  const pollen =
    air.topPollen && Number(air.topPollen.grains) > 0
      ? ` · pyłki: <span class="g">${escapeHtml(air.topPollen.species)} ${escapeHtml(air.topPollen.grains)}</span>`
      : "";

  const warnings = (Array.isArray(state.warnings) ? state.warnings : [])
    .filter((warning): warning is { event: unknown } => Boolean(warning && typeof warning === "object" && "event" in warning && warning.event));

  return {
    temperature: `${temperature ?? "—"}°`,
    condition: `${conditionIcon} ${escapeHtml(conditionText)}`,
    meta:
      `odczuwalna <b>${feels == null ? "—" : `${feels}°`}</b> · ` +
      `wiatr <b>${wind == null ? "—" : `${wind} m/s`}</b> · ` +
      `wilg. <b>${humidity == null ? "—" : `${humidity}%`}</b>` +
      `<br>AQI <span class="aqi ${airClass}">${airValue}</span>${pollen}`,
    tomorrow: renderTomorrow(state.forecast),
    warning:
      warnings.length > 0
        ? `⚠ ${escapeHtml(warnings[0].event)}${warnings.length > 1 ? ` · +${warnings.length - 1}` : ""}`
        : "",
  };
}

class SetAttribute {
  declare name: string;
  declare value: string;
  constructor(name: string, value: string) {
    this.name = name;
    this.value = value;
  }
  element(element: Element): void {
    element.setAttribute(this.name, this.value);
  }
}

class SetText {
  declare value: string;
  declare html: boolean;
  constructor(value: string, html = false) {
    this.value = value;
    this.html = html;
  }
  element(element: Element): void {
    element.setInnerContent(this.value, { html: this.html });
  }
}

class AppendHtml {
  declare value: string;
  constructor(value: string) {
    this.value = value;
  }
  element(element: Element): void {
    element.append(this.value, { html: true });
  }
}

function identifyPage(pathname: string): string | null {
  if (pathname === "/" || pathname === "/index.html") return "home";
  if (pathname === "/tv" || pathname === "/tv/" || pathname === "/tv/index.html") return "tv";
  if (pathname === "/papagenerator" || pathname === "/papagenerator/" || pathname === "/papagenerator/index.html") return "papagenerator";
  if (pathname === "/teksty" || pathname === "/teksty/" || pathname === "/teksty/index.html") return "texts";
  if (pathname === "/teksty/token-worldcup" || pathname === "/teksty/token-worldcup/" || pathname === "/teksty/token-worldcup/token-worldcup" || pathname === "/teksty/token-worldcup/token-worldcup.html") return "token-worldcup";
  if (pathname === "/teksty/githubowa-kraina" || pathname === "/teksty/githubowa-kraina/" || pathname === "/teksty/githubowa-kraina/index.html") return "githubowa-kraina";
  if (pathname === "/teksty/grass-mud-horse" || pathname === "/teksty/grass-mud-horse/" || pathname === "/teksty/grass-mud-horse/index.html") return "grass-mud-horse";
  return null;
}

function withPreviewNoindex(response: Response, hostname: string): Response {
  if (!isPreviewHost(hostname)) return response;
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", "noindex, follow");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function digestUnavailable(): Response {
  console.warn("digest_index_unavailable");
  return new Response("Digest temporarily unavailable", { status: 503, headers: { "cache-control": "no-store" } });
}

type MergedIssue = StaticDigestItem | DigestIssueListItem;

async function mergedDigestIndex(context: HubContext): Promise<MergedIssue[]> {
  const [historical, runtime] = await Promise.all([staticDigestIndex(context), listPublishedIssues(context.env)]);
  const byDate = new Map<string, MergedIssue>(historical.map(item => [item.id, item]));
  for (const issue of runtime) if (!byDate.has(issue.id)) byDate.set(issue.id, issue);
  return [...byDate.values()].sort((a, b) => b.id.localeCompare(a.id));
}

// Static sitemap rows come from the build; runtime digest issues live in D1
// and publish without a rebuild, so merge them in at request time.
async function hubSitemap(context: HubContext): Promise<Response> {
  // Fetch without conditional validators: a 304 from the static asset would
  // skip the D1 merge and keep serving the pre-merge sitemap.
  const asset = context.env?.ASSETS
    ? await context.env.ASSETS.fetch(new URL("/sitemap.xml", ORIGIN).href)
    : await context.next();
  if (!asset.ok) return asset;
  try {
    const [xml, issues] = await Promise.all([asset.clone().text(), mergedDigestIndex(context)]);
    const known = new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => loc));
    const rows = issues
      .filter(issue => /^\d{4}-\d{2}-\d{2}$/.test(issue.id) && !known.has(`${ORIGIN}/przeglad/${issue.id}/`))
      .map(issue => `  <url><loc>${ORIGIN}/przeglad/${issue.id}/</loc><lastmod>${String(issue.updated || issue.date || issue.id).slice(0, 10)}</lastmod></url>\n`)
      .join("");
    const body = rows ? xml.replace("</urlset>", rows + "</urlset>") : xml;
    const headers = new Headers(asset.headers);
    headers.set("content-type", "application/xml; charset=utf-8");
    headers.delete("content-length");
    headers.delete("etag");
    headers.delete("last-modified");
    return new Response(context.request.method === "HEAD" ? null : body, { status: asset.status, headers });
  } catch {
    return asset;
  }
}

export async function onRequest(context: HubContext): Promise<Response> {
  const url = new URL(context.request.url);

  const sitemap = await crossSiteSitemap(context, url);
  if (sitemap) return sitemap;

  if (["GET", "HEAD"].includes(context.request.method)
    && url.pathname === "/sitemap.xml" && url.origin === ORIGIN) {
    return withPreviewNoindex(await hubSitemap(context), url.hostname);
  }

  if (REDIRECT_HOSTS.has(url.hostname)) {
    url.protocol = "https:";
    url.hostname = CANONICAL_HOST;
    url.port = "";
    return withMarkdownVary(Response.redirect(url.toString(), 301), url.pathname);
  }

  if ((context.request.method === "GET" || context.request.method === "HEAD")
    && ["/teksty/grass-mud-horse-pl", "/teksty/grass-mud-horse-pl/", "/teksty/grass-mud-horse-pl/index.html"].includes(url.pathname)) {
    url.pathname = "/teksty/grass-mud-horse/";
    url.searchParams.set("lang", "pl");
    return Response.redirect(url.toString(), 301);
  }

  if ((context.request.method === "GET" || context.request.method === "HEAD")
    && ["/lab/privacy", "/lab/privacy/", "/lab/privacy/index.html"].includes(url.pathname)) {
    url.pathname = "/about/";
    url.hash = "privacy";
    return Response.redirect(url.toString(), 301);
  }

  if ((context.request.method === "GET" || context.request.method === "HEAD")
    && ["/lab/about", "/lab/about/", "/lab/about/index.html", "/lab/about/index.md"].includes(url.pathname)) {
    url.pathname = url.pathname.endsWith(".md") ? "/about/index.md" : "/about/";
    return Response.redirect(url.toString(), 301);
  }

  // Former duplicate of the Token Worldcup index; build no longer publishes it.
  if ((context.request.method === "GET" || context.request.method === "HEAD")
    && ["/teksty/token-worldcup/token-worldcup", "/teksty/token-worldcup/token-worldcup.html"].includes(url.pathname)) {
    url.pathname = "/teksty/token-worldcup/";
    return Response.redirect(url.toString(), 301);
  }

  if ((context.request.method === "GET" || context.request.method === "HEAD")
    && AGENT_DISCOVERY.has(url.pathname)) {
    const asset = await context.next();
    if (!asset.ok) return withPreviewNoindex(asset, url.hostname);
    const headers = new Headers(asset.headers);
    // has() above guarantees the key exists.
    headers.set("content-type", (AGENT_DISCOVERY.get(url.pathname) as string) + "; charset=utf-8");
    headers.set("access-control-allow-origin", "*");
    if (url.pathname === "/.well-known/api-catalog") {
      headers.set("link", '</.well-known/api-catalog>; rel="api-catalog"');
      headers.set("access-control-expose-headers", "Link");
      headers.set("x-robots-tag", "noindex, follow");
    }
    return withPreviewNoindex(new Response(context.request.method === "HEAD" ? null : asset.body, {
      status: asset.status,
      statusText: asset.statusText,
      headers,
    }), url.hostname);
  }

  if (isTvRoute(url.pathname)) {
    // isTvRoute above guarantees tvRoute finds a match (never returns null).
    const local = (ctx: HubContext): Promise<Response> => tvRoute(ctx, url) as Promise<Response>;
    const response = ["GET", "HEAD"].includes(context.request.method)
      ? await forwardHubRequest(context, local, { fallbackOnMissingRoute: true })
      : await local(context);
    return withPreviewNoindex(response, url.hostname);
  }

  if (url.pathname.startsWith("/api/przeglad/")) {
    const response = await digestApi(context);
    return withPreviewNoindex(response, url.hostname);
  }

  if (url.pathname === "/przeglad/index.json") {
    if (!["GET", "HEAD"].includes(context.request.method)) return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    try {
      const items = await mergedDigestIndex(context);
      return withPreviewNoindex(new Response(context.request.method === "HEAD" ? null : JSON.stringify(items), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      }), url.hostname);
    } catch {
      return digestUnavailable();
    }
  }

  const runtimeDateMatch = /^\/przeglad\/(\d{4}-\d{2}-\d{2})(\/(?:index\.md)?|\/index\.html)?$/u.exec(url.pathname);
  if (runtimeDateMatch) {
    const date = runtimeDateMatch[1];
    let issue: DigestIssue | null = null;
    if (context.env?.DIGEST_DB) {
      try {
        const historical = (await staticDigestIndex(context)).some(item => item.id === date);
        if (!historical) issue = await getPublishedIssue(context.env, date);
      } catch {
        return digestUnavailable();
      }
    }
    if (issue) {
      if (!["GET", "HEAD"].includes(context.request.method)) {
        return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
      }
      if (url.pathname.endsWith("/index.md") || prefersMarkdown(context.request.headers.get("accept") || "")) {
        return withPreviewNoindex(markdownResponse(issue, context.request.method === "HEAD"), url.hostname);
      }
      const shellResponse = await context.env.ASSETS.fetch(new URL("/przeglad/", url.origin).toString());
      if (!shellResponse.ok) return withPreviewNoindex(shellResponse, url.hostname);
      const canonical = `https://bartek.lol/przeglad/${date}/`;
      const articleDate = new Intl.DateTimeFormat("pl-PL", { dateStyle: "long", timeZone: "UTC" })
        .format(new Date(date + "T00:00:00Z"));
      const prose = issue.markdown ? `<div class="digest-prose">${renderDigestMarkdown(issue.markdown)}</div>` : "";
      const textView = prose && issue.magazine?.sections?.length
        ? `<details class="digest-text"><summary>Oryginalny tekst wydania</summary>${prose}</details>`
        : prose;
      const html = `<nav class="crumb" aria-label="Breadcrumb"><a href="/">TRAVNY</a> / <a href="/przeglad/">CoCzyDziennik</a> / <span aria-current="page">${escapeHtml(issue.title)}</span></nav>
<article class="article${issue.magazine ? " magazine-issue" : ""}">
<p class="date"><time datetime="${escapeHtml(issue.date)}">${escapeHtml(articleDate)}</time></p>
<h1>${escapeHtml(issue.title)}</h1>
<p class="lede">${escapeHtml(issue.description)}</p>
<div class="rule"></div>
${renderDigestMagazine(issue.magazine, "lead")}
${textView}
${issue.magazineUnavailable ? '<p role="status">Część magazynowa jest chwilowo niedostępna.</p>' : ""}
${renderDigestMagazine(issue.magazine, "sections")}
${issue.magazine ? `<p><a href="/przeglad/${date}/index.md">Pełna wersja tekstowa</a></p>` : ""}
<p><a href="/przeglad/">Wszystkie wydania</a></p>
</article>`;
      const ld = digestArticleJson({ headline: issue.title, description: issue.description, url: canonical, datePublished: issue.date });
      const crumbs = breadcrumbJson([
        { name: "TRAVNY", item: ORIGIN + "/" },
        { name: "CoCzyDziennik", item: ORIGIN + "/przeglad/" },
        { name: issue.title, item: canonical },
      ]);
      // CSP belongs to the document, not a client-side navigation.
      // Remove the Astro transition marker in both navigation directions.
      // Nonce only original trusted shell scripts, never inserted article markup.
      const scriptNonce = randomBytes(16).toString("base64");
      let rewriter = new HTMLRewriter()
        .on("meta[name=\"astro-view-transitions-enabled\"]", { element(element) { element.remove(); } })
        .on("script:not([src])", { element(element) { element.setAttribute("nonce", scriptNonce); } })
        .on("title", { element(element) { element.setInnerContent(issue.title + " · TRAVNY"); } })
        .on("meta[name=\"description\"]", { element(element) { element.setAttribute("content", issue.description); } })
        .on("link[rel=\"canonical\"]", { element(element) { element.setAttribute("href", canonical); } })
        .on("main.shell", { element(element) { element.setInnerContent(html, { html: true }); } });
      rewriter = rewriter.on("meta[property^=\"og:\"]", { element(element) { element.remove(); } })
        .on("link[rel=\"alternate\"][type=\"text/markdown\"]", { element(element) { element.remove(); } })
        .on("script[type=\"application/ld+json\"]", { element(element) { element.remove(); } })
        .on("head", { element(element) {
        if (issue.magazine) element.append(MAGAZINE_HEAD, { html: true });
        element.append(`<meta property="og:type" content="article"><meta property="og:title" content="${escapeHtml(issue.title)} · TRAVNY"><meta property="og:description" content="${escapeHtml(issue.description)}"><meta property="og:url" content="${canonical}"><link rel="alternate" type="text/markdown" href="/przeglad/${date}/index.md"><script type="application/ld+json">${ld}</script><script type="application/ld+json">${crumbs}</script><meta property="og:image" content="https://bartek.lol/assets/og.png">`, { html: true });
      } });
      const response = rewriter.transform(shellResponse);
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      headers.delete("content-length");
      headers.delete("etag");
      headers.set("content-language", "pl");
      headers.set("referrer-policy", "no-referrer");
      headers.set("x-content-type-options", "nosniff");
      headers.append("content-security-policy", `script-src 'self' 'nonce-${scriptNonce}'; script-src-attr 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.tiktok.com https://open.spotify.com`);
      varyAccept(headers);
      headers.set("link", `</przeglad/${date}/index.md>; rel="alternate"; type="text/markdown", <${canonical}>; rel="canonical", </.well-known/api-catalog>; rel="api-catalog"`);
      return withPreviewNoindex(new Response(context.request.method === "HEAD" ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }), url.hostname);
    }
  }

  if ((url.pathname === "/przeglad/index.md" || (["/przeglad", "/przeglad/", "/przeglad/index.html"].includes(url.pathname)
    && prefersMarkdown(context.request.headers.get("accept") || ""))) && ["GET", "HEAD"].includes(context.request.method)) {
    if (context.env?.DIGEST_DB) {
      try {
        const items = await mergedDigestIndex(context);
        const lines = items.map(item => `- [${item.id}](/przeglad/${item.id}/): ${item.title}`);
        return withPreviewNoindex(new Response(context.request.method === "HEAD" ? null : "# CoCzyDziennik\n\n" + lines.join("\n") + "\n", {
          headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store", vary: "Accept" },
        }), url.hostname);
      } catch {
        console.warn("digest_archive_static_fallback");
        const fallback = await context.env.ASSETS.fetch(new URL("/przeglad/index.md", url.origin).href);
        if (!fallback.ok) return digestUnavailable();
        const headers = new Headers(fallback.headers);
        headers.set("cache-control", "no-store");
        headers.set("x-digest-index", "partial");
        varyAccept(headers);
        return withPreviewNoindex(new Response(context.request.method === "HEAD" ? null : fallback.body, { status: fallback.status, headers }), url.hostname);
      }
    }
  }

  const markdown = await negotiateMarkdown(context, url);
  if (markdown) return withPreviewNoindex(markdown, url.hostname);

  // The atlas already has the build-time shell. Do not inject it a second time.
  if (isStaticMarkdownPage(url.pathname)) {
    const asset = await context.next();
    return withPreviewNoindex(withMarkdownVary(asset, url.pathname), url.hostname);
  }

  if (context.request.method !== "GET") {
    const result = withPreviewNoindex(await context.next(), url.hostname);
    if (context.request.method !== "HEAD") return result;
    const response = withMarkdownCanonical(withMarkdownVary(result, url.pathname), url.pathname);
    if (response.ok && response.headers.get("content-type")?.includes("text/html") && !response.headers.get("link")?.includes('rel="api-catalog"')) {
      const headers = new Headers(response.headers);
      headers.append("link", '</.well-known/api-catalog>; rel="api-catalog"');
      return new Response(null, { status: response.status, headers });
    }
    return response;
  }

  const page = identifyPage(url.pathname);
  const isEnglishPage = page === "grass-mud-horse" || page === "papagenerator"
    || url.pathname === "/lab" || url.pathname.startsWith("/lab/")
    || ["/about", "/about/", "/about/index.html"].includes(url.pathname);
  const pageLanguage = page === "grass-mud-horse" && url.searchParams.get("lang") === "pl"
    ? "pl" : (isEnglishPage ? "en" : "pl");
  const [assetResponse, { weatherState }, publications] = await Promise.all([
    context.next(),
    // worker/home-data.js contract: { weatherState } from the private reader.
    page === "home" ? (loadHomeData(context) as Promise<{ weatherState: WeatherState | null }>) : { weatherState: null },
    page === "home" ? loadHomePublications(context) : "",
  ]);

  const contentType = assetResponse.headers.get("content-type") || "";
  if (!assetResponse.ok || !contentType.includes("text/html")) {
    const response = withMarkdownCanonical(withMarkdownVary(assetResponse, url.pathname), url.pathname);
    return withPreviewNoindex(response, url.hostname);
  }

  // Astro renders the shared shell for home, texts, Lab and digests at build time.
  let transformed = assetResponse;
  if (page === "home") {
    let rewriter = new HTMLRewriter()
      .on(".fastext", { element: element => { element.before(publications, { html: true }); } });

    const weather = renderWeather(weatherState);
    if (weather) {
      rewriter = rewriter
        .on("#wxtemp", new SetText(weather.temperature))
        .on("#wxcond", new SetText(weather.condition, true))
        .on("#wxmeta", new SetText(weather.meta, true))
        .on("#wxnext", new SetText(weather.tomorrow, true));
      if (weather.warning) {
        rewriter = rewriter
          .on("#wxwarn", new SetText(weather.warning))
          .on("#wxwarn", new SetAttribute("class", "wxwarn show"));
      }
    }
    transformed = rewriter.transform(assetResponse);
  } else if (["/przeglad", "/przeglad/", "/przeglad/index.html"].includes(url.pathname)) {
    if (context.env?.DIGEST_DB) {
      try {
        const items = await mergedDigestIndex(context);
        const formatDate = new Intl.DateTimeFormat("pl-PL", { dateStyle: "long", timeZone: "UTC" });
        const rows = items.map(issue => ({
          id: issue.id, date: formatDate.format(new Date(issue.id + "T00:00:00Z")),
          title: issue.title, summary: issue.description, topics: issue.topics || [],
        }));
        const runtime = rows.filter((_, index) => items[index].runtime);
        if (runtime.length) {
          const cards = rows.map(issue => `<a class="issue" href="/przeglad/${issue.id}/"><span class="date">${escapeHtml(issue.date)}</span><h2>${escapeHtml(issue.title)}</h2><p>${escapeHtml(issue.summary)}</p></a>`).join("");
          transformed = new HTMLRewriter()
            .on("#runtime-issues", {
              element(element) {
                element.setAttribute("data-issues", JSON.stringify(runtime));
                element.setInnerContent(cards, { html: true });
              },
            })
            .on("#digest-archive-island", { element(element) { element.setAttribute("hidden", ""); } })
            .transform(assetResponse);
        }
      } catch {
        console.warn("digest_archive_static_fallback");
        const headers = new Headers(assetResponse.headers);
        headers.set("cache-control", "no-store");
        headers.set("x-digest-index", "partial");
        transformed = new Response(assetResponse.body, { status: assetResponse.status, headers });
      }
    }
  } else if (url.pathname.startsWith("/przeglad/inbox")) {
    // Full document load, so no script from another page survives into the owner-token form.
    transformed = new HTMLRewriter()
      .on("meta[name=\"astro-view-transitions-enabled\"]", { element(element) { element.remove(); } })
      .transform(assetResponse);
  } else if (page === "grass-mud-horse") {
    // Native Astro shell; select the Polish edition even without JavaScript.
    if (pageLanguage === "pl") {
      transformed = new HTMLRewriter()
        .on("html", new SetAttribute("lang", pageLanguage))
        .on("#lang-en", { element: element => { element.removeAttribute("checked"); } })
        .on("#lang-pl", new SetAttribute("checked", ""))
        .transform(assetResponse);
    }
  } else if (page !== "texts" && !url.pathname.startsWith("/przeglad/inbox") && !isAstroShellPage(url.pathname)) {
    transformed = new HTMLRewriter()
      .on("html", new SetAttribute("lang", pageLanguage))
      .on("head", new AppendHtml(pageShellHead(url.pathname, page)))
      .on("body", new AppendHtml(NAV_BODY))
      .transform(assetResponse);
  }

  const headers = new Headers(transformed.headers);
  if (headers.get("x-digest-index") === "partial" || (context.env?.DIGEST_DB && ["/przeglad", "/przeglad/", "/przeglad/index.html"].includes(url.pathname))) {
    headers.set("cache-control", "no-store");
  } else {
    headers.set("cache-control", "public, max-age=0, s-maxage=120, stale-while-revalidate=300");
  }
  headers.set("content-language", pageLanguage);

  const alternate = markdownPath(url.pathname)
    || (page === "githubowa-kraina" ? "/teksty/githubowa-kraina/index.md" : null);
  if (markdownPath(url.pathname)) varyAccept(headers);
  headers.set(
    "link",
    alternate
      ? `<${alternate}>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"`
      : "</llms.txt>; rel=\"describedby\"",
  );
  headers.append("link", '</.well-known/api-catalog>; rel="api-catalog"');
  if (isPreviewHost(url.hostname) || url.pathname.startsWith("/przeglad/inbox")) headers.set("x-robots-tag", "noindex, follow");
  headers.delete("content-length");
  headers.delete("etag");

  return new Response(transformed.body, {
    status: transformed.status,
    statusText: transformed.statusText,
    headers,
  });
}
