import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { collectSearchPages } from "./build-search.mjs";
import { pathToFileURL } from "node:url";

// Keep canonical-host rows only; digest issues stay, with lastmod from the
// issue date. Runtime (D1) issues are merged in by the hub middleware.
export function pruneDigestEntries(document) {
  return document.replace(/[ \t]*<url>[\s\S]*?<\/url>(?:[ \t]*\r?\n)?/g, (entry) => {
    const loc = entry.match(/<loc>([^<]+)<\/loc>/)?.[1];
    if (!loc) return entry;
    const { origin, pathname } = new URL(loc.trim());
    if (origin !== "https://bartek.lol") return "";
    const date = pathname.match(/^\/przeglad\/(\d{4}-\d{2}-\d{2})\/$/)?.[1];
    if (date && !entry.includes("<lastmod>")) {
      return entry.replace("</loc>", `</loc><lastmod>${date}</lastmod>`);
    }
    return entry;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = new URL("../site/", import.meta.url);
  const pages = await collectSearchPages(fileURLToPath(site));
  if (!pages.length) throw new Error("No canonical sitemap pages");
  const rows = pages.map(({ path }) => `  <url><loc>https://bartek.lol${path.replaceAll("&", "&amp;")}</loc></url>\n`);
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + rows.join("") + "</urlset>\n";
  await writeFile(new URL("sitemap.xml", site), pruneDigestEntries(xml));
}
