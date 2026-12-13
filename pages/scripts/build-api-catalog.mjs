import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Project existing ARD entries into RFC 9727; no duplicate service registry.
export function buildApiCatalog(ard, digestSpec) {
  const guide = ard.host.documentationUrl;
  const origin = new URL(guide).origin;
  const catalog = origin + "/.well-known/api-catalog";
  const item = [];
  const nested = [];
  const descriptions = [];
  for (const entry of ard.entries) {
    if (entry.type === "application/linkset+json") {
      nested.push({ href: entry.url, type: entry.type, title: entry.displayName });
    } else if (entry.identifier.includes(":api:")) {
      const digest = entry.identifier.endsWith(":api:coczydziennik");
      const submissionPath = "/api/przeglad/submissions";
      if (digest && !digestSpec.paths[submissionPath]?.post?.security?.some(s => !Object.keys(s).length)) {
        throw new Error("Missing public digest submission operation");
      }
      const href = digest ? origin + submissionPath : entry.url;
      const spec = digest ? entry.url : new URL("/openapi.json", href).href;
      item.push({ href, title: entry.displayName });
      descriptions.push({
        anchor: href,
        "service-desc": [{ href: spec, type: "application/json" }],
        "service-doc": [{ href: digest ? origin + "/przeglad/llms.txt" : guide, type: "text/plain" }],
      });
    }
  }
  return { linkset: [{ anchor: catalog, item, "api-catalog": nested }, ...descriptions] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = new URL("../site/", import.meta.url);
  const ard = JSON.parse(await readFile(new URL(".well-known/ard.json", site), "utf8"));
  const spec = JSON.parse(await readFile(new URL("../astro/public/przeglad/openapi.json", import.meta.url), "utf8"));
  await writeFile(new URL(".well-known/api-catalog", site), JSON.stringify(buildApiCatalog(ard, spec), null, 2) + "\n");
}
