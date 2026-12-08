import { fileURLToPath } from "node:url";
import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { buildMcpAppUi } from "../../../gh-apps/core/build-mcp-app-ui.mjs";

const path = name => fileURLToPath(new URL(`../${name}`, import.meta.url));
await buildMcpAppUi({
  root: path(""),
  entry: path("ui/main.jsx"),
  outDir: path(".cache/cockpit-ui"),
  output: path(".cache/cockpit-ui.ts"),
  build,
  tailwindcss,
});
