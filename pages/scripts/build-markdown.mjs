import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { argv } from "node:process";
import { ASTRO_MARKDOWN_ROUTES, markdownPath } from "../functions/_shared/markdown.ts";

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

// The interactive benchmark renders these rows in the browser. Preserve the
// published dataset in Markdown without maintaining a second data source.
function tokenWorldcupMarkdown(html) {
  const match = /<script\b(?=[^>]*\bid=["']token-worldcup-data["'])[^>]*>([\s\S]*?)<\/script>/iu.exec(html);
  if (!match) throw new Error("Missing published Token Worldcup dataset");
  const rows = JSON.parse(match[1]);
  const keys = ["rank", "tokens", "claude_tokens", "deepseek_tokens", "kimi_tokens", "glm_tokens", "qwen_tokens",
    "minimax_tokens", "mistral_tokens", "cl100k_tokens", "harmony_tokens", "r50k_tokens"];
  if (!Array.isArray(rows) || !rows.length || rows.some(row =>
    typeof row.name !== "string" || typeof row.lang !== "string" || typeof row.text !== "string" ||
    keys.some(key => !Number.isSafeInteger(row[key]) || row[key] < 1))) {
    throw new Error("Invalid published Token Worldcup dataset");
  }
  const cell = value => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
  const table = [
    "## Published token counts",
    "",
    "| Language | Locale | o200k rank | GPT-5 · 6.2 · 6.3 | Claude 5.5 · 5.6 | DeepSeek V4.1 | Kimi K3 | GLM 5.4 | Qwen4 | MiniMax M3.1 | Mistral Large 4 | cl100k_base | o200k_harmony | r50k_base |",
    "| --- | --- |" + " ---: |".repeat(keys.length),
    ...rows.map(row => "| " + [row.name, row.lang, ...keys.map(key => row[key])].map(cell).join(" | ") + " |"),
  ];
  const samples = rows.map(row => ["### " + row.name + " (" + row.lang + ")", "", row.text].join("\n\n"));
  return [...table, "", "## Benchmark samples", "", samples.join("\n\n")].join("\n");
}

// The static article catalog is the source of truth. Render Markdown from
// published HTML, not another copy of the article. The atlas has its own guide.
export async function buildArticleMarkdown(root = site) {
  const posts = JSON.parse(await readFile(new URL("teksty/posts.json", root), "utf8"));
  for (const { slug, title } of posts) {
    if (typeof slug !== "string" || !/^[a-z0-9-]{1,120}$/u.test(slug) ||
        typeof title !== "string" || !title.trim()) throw new Error("Invalid article catalog");
    if (slug === "githubowa-kraina") continue; // maintained Markdown guide
    const base = new URL("teksty/" + slug + "/", root);
    const html = await readFile(new URL("index.html", base), "utf8");
    // Bilingual articles have two main elements, one per language.
    const sections = [...html.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/gi)]
      .map(match => converter.turndown(match[1]).trim()).filter(Boolean);
    if (!sections.length) throw new Error("Missing published article: " + slug);
    const body = sections.join("\n\n---\n\n");
    const text = /^# /u.test(body) ? body : "# " + title + "\n\n" + body;
    const supplemental = slug === "token-worldcup" ? "\n\n" + tokenWorldcupMarkdown(html) : "";
    await writeFile(new URL("index.md", base), text + supplemental + "\n");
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
  await buildArticleMarkdown(root);
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) await buildMarkdown();
