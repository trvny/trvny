// Redirect retired sitemap aliases to canonical XML.
import { ORIGIN } from "./page-seo.js";

const FREE_ORIGIN = "https://bartek.travny.workers.dev";
const HUB_ORIGINS = new Set([ORIGIN, FREE_ORIGIN, "https://travny.pages.dev", "https://trfny.com", "https://www.trfny.com"]);
const REACTOR_MAP = "/sitemaps/shitpost.xml";
const SERVICE_MAPS = new Map([
  ["/sitemaps/feedseek.xml", "https://rss.bartek.lol/sitemap.xml"],
  ...["codebench", "docbench", "streambench", "weather"]
    .map(name => [`/sitemaps/${name}.xml`, `https://${name}.bartek.lol/sitemap.xml`]),
]);
const RETIRED_MAPS = new Set([
  "/sitemap-cross-site.xml",
  "/sitemap-index.xml",
  "/przeglad/sitemap.xml",
  "/sitemap.txt",
  "/sitemap.json",
  "/sitemap-atom.xml",
  "/sitemap-rss.xml",
  ...["travny", "digests"]
    .map(name => `/sitemaps/${name}.xml`),
]);

export async function crossSiteSitemap(context, url) {
  const method = context.request.method;
  if (!["GET", "HEAD"].includes(method) || !HUB_ORIGINS.has(url.origin)) return null;
  if (url.pathname === REACTOR_MAP) {
    return Response.redirect(ORIGIN + "/shitpost/sitemap.xml" + url.search, 301);
  }
  const serviceMap = SERVICE_MAPS.get(url.pathname);
  if (serviceMap) return Response.redirect(serviceMap + url.search, 301);
  if (RETIRED_MAPS.has(url.pathname)
    || (url.origin !== ORIGIN && url.origin !== FREE_ORIGIN && url.pathname === "/sitemap.xml")) {
    return Response.redirect((url.origin === FREE_ORIGIN ? FREE_ORIGIN : ORIGIN) + "/sitemap.xml" + url.search, 301);
  }
  return null;
}
