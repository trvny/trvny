// Brand badges: light icon tile + gradient label, 28px. Same look as the static
// set in travnie/.github assets/badges (build.py BADGES); keep brand rows in sync.
import { CHAR_WIDTHS, LOBE_VERSION, MODEL_ICONS } from "./model-icons.js";
import type { IconParts, RenderBadgeOptions } from "./types.ts";

const H = 28;
const TILE = 34;
const PAD = 12;
const NEUTRAL = { c1: "#3a3f47", c2: "#161b22" };

export interface BrandExtra {
  ink?: string;
  tile?: string;
  text?: string;
}

export interface Brand {
  label: string;
  icon: string;
  color: boolean;
  c1: string;
  c2: string;
  ink?: string;
  tile?: string;
  text?: string;
}

type BrandRow = [label: string, icon: string, color: boolean, c1: string, c2: string, extra?: BrandExtra];

// slug -> [label, lobe icon, colour icon?, gradient start, gradient end, extra]
// extra: ink = mono icon colour, tile = tile bg, text = label colour
const BRAND_ROWS: Record<string, BrandRow> = {
  cloudflare: ["Cloudflare", "cloudflare", true, "#f6821f", "#c85a08"],
  "workers-ai": ["Workers AI", "workersai", true, "#f38020", "#a8420a"],
  mcp: ["MCP", "mcp", false, "#33302c", "#0b0b0b"],
  github: ["GitHub", "github", false, "#2d333b", "#0d1117", { ink: "#0d1117" }],
  copilot: ["GitHub Copilot", "githubcopilot", false, "#8957e5", "#5a32a3", { ink: "#6e40c9" }],
  openrouter: ["OpenRouter", "openrouter", false, "#6467f2", "#3b3cb8", { ink: "#4f50d6" }],
  aihubmix: ["AiHubMix", "aihubmix", true, "#2f8bff", "#0057c8"],
  groq: ["Groq", "groq", false, "#f55036", "#c2321c", { ink: "#f55036" }],
  huggingface: ["Hugging Face", "huggingface", true, "#ffd21e", "#ff9d00", { text: "#2a1a00" }],
  ollama: ["Ollama", "ollama", false, "#3a3a3a", "#111111"],
  claude: ["Claude", "claude", true, "#d97757", "#ae5131"],
  "claude-code": ["Claude Code", "claudecode", true, "#d97757", "#8f3f22"],
  anthropic: ["Anthropic", "anthropic", false, "#3d3a33", "#141413", { ink: "#141413", tile: "#f0eee6" }],
  gpt: ["GPT", "openai", false, "#10a37f", "#0a7559", { ink: "#0a7559" }],
  openai: ["OpenAI", "openai", false, "#2e2e2e", "#0d0d0d", { ink: "#0d0d0d" }],
  codex: ["Codex", "codex", true, "#2e2e2e", "#0d0d0d"],
  gemini: ["Gemini", "gemini", true, "#4285f4", "#8e63d2"],
  google: ["Google", "google", true, "#4285f4", "#1a5fd0"],
  deepseek: ["DeepSeek", "deepseek", true, "#4d6bfe", "#2b48d4"],
  qwen: ["Qwen", "qwen", true, "#615ced", "#3d36c4"],
  kimi: ["Kimi", "kimi", true, "#1783ff", "#0a55c9"],
  glm: ["GLM", "zai", false, "#3a3a3a", "#111111"],
  grok: ["Grok", "grok", false, "#3a3a3a", "#000000", { ink: "#000000" }],
  mistral: ["Mistral", "mistral", true, "#fa520f", "#c73e00"],
  brave: ["Brave", "brave", true, "#e54b00", "#a92d00"],
  "ai-studio": ["Google AI Studio", "aistudio", false, "#4285f4", "#1a5fd0", { ink: "#1a73e8" }],
  "google-cloud": ["Google Cloud", "googlecloud", true, "#4285f4", "#185abc"],
  meta: ["Meta", "meta", true, "#0875df", "#0046a8"],
  nvidia: ["NVIDIA", "nvidia", true, "#76b900", "#a3d335", { text: "#122000" }],
  microsoft: ["Microsoft", "microsoft", true, "#0078d4", "#004578"],
  "nous-research": ["Nous Research", "nousresearch", false, "#423c53", "#24202d", { ink: "#423c53" }],
  tencent: ["Tencent", "tencent", true, "#0052d9", "#00348b"],
  vercel: ["Vercel", "vercel", false, "#333333", "#000000"],
  "deep-mind": ["Google DeepMind", "deepmind", true, "#4285f4", "#2059b2"],
  alibaba: ["Alibaba", "alibaba", true, "#e85a00", "#a83a00"],
  antigravity: ["Antigravity", "antigravity", true, "#375fcf", "#6751b5"],
  "gemini-cli": ["Gemini CLI", "geminicli", true, "#207cfe", "#7456b5"],
  "grok-bot": ["Grok Bot", "grokbot", false, "#3a3a3a", "#000000"],
  "kilo-code": ["Kilo Code", "kilocode", false, "#f4e34d", "#e1bf24", {"ink":"#171717","text":"#171717"}],
  "meta-ai": ["Meta AI", "metaai", true, "#8245e8", "#5042ff"],
  venice: ["Venice", "venice", true, "#d45028", "#973817"],
  gemma: ["Gemma", "gemma", true, "#446eff", "#2e77d5"],
  "nano-banana": ["Nano Banana", "nanobanana", true, "#f9c23c", "#eaa827", { text: "#342400" }],
  "xiaomi-mi-mo": ["Xiaomi MiMo", "xiaomimimo", false, "#e95500", "#a93400", { ink: "#e95500" }],
  hunyuan: ["Hunyuan", "hunyuan", true, "#0055e9", "#003b9f"],
  poolside: ["Poolside", "poolside", true, "#4137ff", "#29229f"],
  muse: ["Muse", "muse", true, "#0866df", "#0040dc"],
  minimax: ["MiniMax", "minimax", true, "#d51c70", "#bd3929"],
  ling: ["Ling", "ling", true, "#144dff", "#1035a9"],
  liquid: ["Liquid AI", "liquid", false, "#373737", "#111111"],
  "dots-studio": ["Dots Studio", "dotsstudio", false, "#373737", "#141414"],
};

export const BRANDS: Record<string, Brand> = Object.fromEntries(
  Object.entries(BRAND_ROWS).map(([slug, [label, icon, color, c1, c2, extra = {}]]) => [
    slug,
    { label, icon, color, c1, c2, ...extra },
  ]),
);

// Model badges reuse brand colours by icon; anything else stays neutral.
const ICON_COLOURS: Record<string, Brand> = {};
for (const brand of Object.values(BRANDS)) ICON_COLOURS[brand.icon] ??= brand;
ICON_COLOURS.moonshot = BRANDS.kimi;
ICON_COLOURS.chatglm = BRANDS.glm;
ICON_COLOURS.glmv = BRANDS.glm;

interface ModelMatcher {
  icon: string;
  keywords: string[];
  color?: boolean;
  regexes: RegExp[];
}

const MATCHERS: ModelMatcher[] = MODEL_ICONS.map((entry) => ({
  ...entry,
  regexes: entry.keywords.map((keyword) => new RegExp(keyword, "i")),
}));

export function matchModel(model: unknown): ModelMatcher | null {
  const id = String(model ?? "").toLowerCase();
  if (!id) return null;
  return MATCHERS.find((entry) => entry.regexes.some((re) => re.test(id))) ?? null;
}

export interface ModelStyle {
  c1: string;
  c2: string;
  ink?: string;
  tile?: string;
  text?: string;
  icon: string | null;
  color?: boolean;
}

export function modelStyle(model: unknown): ModelStyle {
  const hit = matchModel(model);
  if (!hit) return { ...NEUTRAL, icon: null };
  const brand = ICON_COLOURS[hit.icon];
  return {
    ...(brand ? { c1: brand.c1, c2: brand.c2, ink: brand.ink, tile: brand.tile, text: brand.text } : NEUTRAL),
    icon: hit.icon,
    color: Boolean(hit.color),
  };
}

export function iconUrl(icon: string, color?: boolean): string {
  return `https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@${LOBE_VERSION}/icons/${icon}${color ? "-color" : ""}.svg`;
}

// Generated CHAR_WIDTHS has literal keys; view it as a char -> px map.
const WIDTHS: Record<string, number> = CHAR_WIDTHS;

export function labelWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += WIDTHS[ch] ?? 8;
  return width;
}

// Drop XML 1.0-invalid chars (C0 controls, lone surrogates, U+FFFE/F); collapse whitespace.
export function cleanLabel(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF￾￿]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function escapeXml(value: unknown): string {
  return cleanLabel(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

// Icon file (lobe / octicon) -> { attrs, body } with ids namespaced; null when unusable.
// fill: force a fill on the root (octicons ship without one).
export function iconParts(source: unknown, id: string, ink: string, { fill = false }: { fill?: boolean } = {}): IconParts | null {
  // String() keeps RegExp.exec's own ToString coercion of the source.
  const m = /^\s*<svg([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(String(source ?? ""));
  if (!m) return null;
  const [, attrs, raw] = m;
  // Any quote style (or none) for href; only same-document #refs allowed, also in url().
  if (/<script|<foreignObject|<style|\son\w+\s*=|(?:href\s*=|url\()\s*(?:["'](?!#)|(?!["'#]))/i.test(raw)) return null;
  const body = raw
    .replace(/<title>[\s\S]*?<\/title>/g, "")
    .replace(/\bid=(["'])([^"']+)\1/g, `id=$1${id}-$2$1`)
    .replace(/url\((["']?)#([^)"']+)\1\)/g, `url($1#${id}-$2$1)`)
    .replace(/href=(["'])#([^"']+)\1/g, `href=$1#${id}-$2$1`)
    .replaceAll("></path>", "/>")
    .replaceAll("currentColor", ink);
  let keep = "";
  if (fill || attrs.includes('fill="currentColor"')) keep += ` fill="${ink}"`;
  if (attrs.includes('fill-rule="evenodd"')) keep += ' fill-rule="evenodd"';
  const viewBox = /viewBox="(0 0 \d{1,3} \d{1,3})"/.exec(attrs)?.[1] ?? "0 0 24 24";
  return { keep, body, viewBox };
}

export function placeIcon(parts: IconParts | null): string | null {
  return parts ? `<svg x="8" y="5" width="18" height="18" viewBox="${parts.viewBox ?? "0 0 24 24"}"${parts.keep}>${parts.body}</svg>` : null;
}

// Back-compat wrapper used by tests and model badges.
export function iconMarkup(source: unknown, id: string, ink: string, opts?: { fill?: boolean }): string | null {
  return placeIcon(iconParts(source, id, ink, opts));
}

// Standalone square mark (no pill), for logos in READMEs/sites.
export function renderMark(parts: IconParts, size: number, label: unknown): string {
  const safe = escapeXml(label);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${parts.viewBox ?? "0 0 24 24"}" role="img" aria-label="${safe}"${parts.keep}><title>${safe}</title>${parts.body}</svg>
`;
}

// [icon tile] [label on gradient] [optional value on light segment]
// Preserve dark brand value text; bright gradients need neutral ink on the pale value tile.
function defaultValueText(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const rgb = [n >> 16, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return luminance > 0.15 ? "#1f2328" : hex;
}

export function renderBadge({
  label,
  c1,
  c2,
  tile = "#f8fafc",
  text = "#fff",
  icon = null,
  id = "b",
  value = null,
  valueBg = "#f6f8fa",
  valueText = null,
  credit = "",
}: RenderBadgeOptions): string {
  const safe = escapeXml(label);
  const val = value == null ? "" : cleanLabel(value);
  const safeVal = escapeXml(val);
  const tileW = icon ? TILE : 0;
  const labelW = Math.round(labelWidth(cleanLabel(label)) + 2 * PAD);
  const valueW = val ? Math.round(labelWidth(val) + 2 * (PAD - 2)) : 0;
  const w = tileW + labelW + valueW;
  const title = val ? `${safe}: ${safeVal}` : safe;
  const tileRects = icon
    ? `<rect width="${TILE}" height="${H}" fill="${tile}"/>`
    : "";
  const divider = icon ? `<rect x="${TILE}" width="1" height="${H}" fill="${c2}" fill-opacity=".5"/>` : "";
  const valueRects = val
    ? `<rect x="${tileW + labelW}" width="${valueW}" height="${H}" fill="${valueBg}"/><rect x="${tileW + labelW}" width="1" height="${H}" fill="${c2}" fill-opacity=".5"/>`
    : "";
  const valueTextEl = val
    ? `\n  <text x="${tileW + labelW + valueW / 2}" y="18.5" text-anchor="middle" fill="${valueText ?? defaultValueText(c2)}" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" font-weight="700" text-rendering="geometricPrecision">${safeVal}</text>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}" role="img" aria-label="${title}">
  <title>${title}</title>${credit ? `\n  <metadata>${escapeXml(credit)}</metadata>` : ""}
  <defs>
    <linearGradient id="${id}-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
    <linearGradient id="${id}-shine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".14"/><stop offset=".55" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
    <clipPath id="${id}-clip"><rect width="${w}" height="${H}" rx="6"/></clipPath>
  </defs>
  <g clip-path="url(#${id}-clip)">
    ${tileRects}<rect x="${tileW}" width="${labelW}" height="${H}" fill="url(#${id}-g)"/><rect x="${tileW}" width="${labelW}" height="14" fill="url(#${id}-shine)"/>${divider}${valueRects}
  </g>
  <rect x=".5" y=".5" width="${w - 1}" height="${H - 1}" rx="5.5" fill="none" stroke="${c2}" stroke-opacity=".55"/>
  ${icon ?? ""}
  <text x="${tileW + labelW / 2}" y="18.5" text-anchor="middle" fill="${text}" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" font-weight="700" text-rendering="geometricPrecision">${safe}</text>${valueTextEl}
</svg>
`;
}
