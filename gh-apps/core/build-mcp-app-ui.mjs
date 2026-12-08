import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Build-only helper. Consumers own dependencies, JSX, resource URI and MCP bridge. */
export async function buildMcpAppUi({ root, entry, outDir, output, build, tailwindcss }) {
  await build({
    root,
    configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [tailwindcss()],
    build: {
      outDir,
      emptyOutDir: true,
      cssCodeSplit: false,
      lib: { entry, name: "McpAppUI", formats: ["iife"], fileName: () => "ui.js", cssFileName: "ui" },
    },
  });
  const [js, rawCss] = await Promise.all(["ui.js", "ui.css"].map(name => readFile(join(outDir, name), "utf8")));
  // No math rendering. Omit unused remote KaTeX fonts from SDK foundation CSS.
  const css = rawCss.replace(/@font-face\s*\{[^{}]*\}/g, rule => /font-family:KaTeX_/i.test(rule) ? "" : rule);
  if (Array.from(css.matchAll(/url\(([^)]*)\)/gi)).some(([, url]) => !url.trim().replace(/^["']/, "").startsWith("data:"))) {
    throw new Error("MCP App UI contains non-inline CSS assets");
  }
  if (Buffer.byteLength(js) + Buffer.byteLength(css) > 500_000) throw new Error("MCP App UI exceeds 500 KB budget");
  await mkdir(dirname(output), { recursive: true });
  const style = css.replace(/<\/style/gi, "<\\/style");
  const script = js.replace(/<\/script/gi, "<\\/script");
  await writeFile(output, `export const UI_CSS = ${JSON.stringify(style)};\nexport const UI_JS = ${JSON.stringify(script)};\n`);
}
