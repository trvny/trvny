import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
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

const issues = JSON.parse(await readFile(new URL("przeglad/index.json", site), "utf8"));
const paths = [...ASTRO_MARKDOWN_ROUTES, ...issues.map(({ id }) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(id)) throw new Error("Unexpected digest ID");
  return "/przeglad/" + id + "/";
})];
for (const path of paths) {
  const html = await readFile(new URL(path.slice(1) + "index.html", site), "utf8");
  await writeFile(new URL(markdownPath(path).slice(1), site), documentMarkdown(html));
}
