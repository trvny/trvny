import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { argv } from "node:process";
import { ASTRO_MARKDOWN_ROUTES, markdownPath } from "../functions/_shared/markdown.js";

const require = createRequire(new URL("../astro/package.json", import.meta.url));
const TurndownService = require("turndown");
const { gfm } = require("turndown-plugin-gfm");
const site = new URL("../site/", import.meta.url);

const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
converter.use(gfm);
converter.addRule("ignoreUi", {
  filter: node => node.hasAttribute("data-agent-ignore") ||
    ["NAV", "SCRIPT", "STYLE", "TEMPLATE", "BUTTON", "FORM", "INPUT", "SELECT", "TEXTAREA", "IFRAME", "SVG", "VIDEO", "AUDIO"].includes(node.nodeName),
  replacement: () => "",
});

export function documentMarkdown(html) {
  const matches = [...html.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/gi)];
  if (matches.length !== 1) throw new Error("Expected one Astro main document");
  const content = converter.turndown(matches[0][1]).trim();
  if (!content.startsWith("# ") && !/^# /m.test(content)) throw new Error("Missing Markdown heading");
  return content + "\n";
}

const DATE_ID = /^\d{4}-\d{2}-\d{2}$/;

// A reused output tree may contain editions removed from the current collection.
// Remove only generated entry files, not media or other assets.
export async function pruneRetiredIssues(root, ids) {
  const directory = new URL("przeglad/", root);
  const published = new Set(ids);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !DATE_ID.test(entry.name) || published.has(entry.name)) continue;
    const issue = new URL(entry.name + "/", directory);
    await Promise.all(["index.html", "index.md"].map(file => rm(new URL(file, issue), { force: true })));
  }
}

export async function buildMarkdown(root = site) {
  const issues = JSON.parse(await readFile(new URL("przeglad/index.json", root), "utf8"));
  const ids = issues.map(({ id }) => {
    if (!DATE_ID.test(id)) throw new Error("Unexpected digest ID");
    return id;
  });
  const paths = [...ASTRO_MARKDOWN_ROUTES, ...ids.map(id => "/przeglad/" + id + "/")];
  const documents = await Promise.all(paths.map(async path => {
    const html = await readFile(new URL(path.slice(1) + "index.html", root), "utf8");
    return [new URL(markdownPath(path).slice(1), root), documentMarkdown(html)];
  }));
  await pruneRetiredIssues(root, ids);
  await Promise.all(documents.map(([file, content]) => writeFile(file, content)));
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) await buildMarkdown();
