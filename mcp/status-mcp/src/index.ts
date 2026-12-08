/** One protected, read-only health sweep. Service bindings + published GitHub Pages data. */

import { ICON_BYTES } from "./icon.ts";
import { withMcpApp, readDashboard } from "../../../gh-apps/core/mcp-app.ts";
import { withMcpSkills, InvalidToolArgumentsError } from "../../../gh-apps/core/mcp-skills.ts";
import { isObject, boundedJson, type JsonObject } from "../../../gh-apps/core/http-response.ts";
import { entries, files } from "../.cache/skills.ts";
import { LATEST, LEGACY, SUPPORTED, inspectRpc, validRpc, type RpcRequest } from "./rpc-protocol.ts";
import { autkaVerdict, feedVerdict, inspectCatalog, parseIndexHeader, parseStatusArgs, PROJECTS, type Project, type HealthVerdict } from "./status-logic.ts";

const APP = {
  name: "status_dashboard_open", uri: "ui://status/dashboard/v1", title: "Service health",
  description: "Open the read-only service health dashboard.", readTools: ["status"],
  html: readDashboard({ title: "Service health", kind: "status", projects: PROJECTS }),
};
const INSTRUCTIONS = "Read-only morning check: status without arguments. detail for diagnostics; deep for requested TVPI probes. Skill: trvny-service-health (fallback status_skill).";
const CAPABILITIES = { tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } };
// Everything a client shows about this server comes from here, in the reply to
// `initialize` — a connector list has nothing else to go on. Without `icons` it
// falls back to a letter avatar; the favicon of this host is never consulted.
// The URL is absolute and unauthenticated on purpose: see wrangler.jsonc.
const SERVER_INFO = {
  name: "status-mcp",
  version: "1.0.0",
  description: "One read-only health sweep of TRAVNY services.",
  websiteUrl: "https://github.com/trvny/trvny/tree/main/mcp/status-mcp",
  icons: [{ src: "https://status-mcp.travny.workers.dev/icon.png", mimeType: "image/png", sizes: ["512x512"] }],
};
const FETCH_TIMEOUT_MS = 9_000;

/**
 * Service bindings to the three same-account Workers. A public workers.dev fetch
 * from one Worker to another on the same account hairpins and fails, so tvpi,
 * weather, and autka are reached via internal bindings instead. feeds is GitHub
 * (external), so it stays on plain fetch.
 */
interface Env {
  TVPI: Fetcher;
  WEATHER: Fetcher;
  AUTKA: Fetcher;
  KANAREK: Fetcher;
  FEEDSEEK: Fetcher;
}

const timeout = (ms: number) => AbortSignal.timeout(ms);
const UA = "status-mcp (+https://github.com/trvny/status-mcp)";

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** pass/fail from an Actions status-badge SVG (CDN — no API rate limit). */
async function badgeStatus(owner: string, repo: string, workflow: string): Promise<string> {
  try {
    const res = await fetch(`https://github.com/${owner}/${repo}/actions/workflows/${workflow}/badge.svg?branch=main`, {
      headers: { "User-Agent": UA },
      signal: timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return `unknown (HTTP ${res.status})`;
    const m = (await res.text()).match(/<title>[^<]*-\s*([^<]+)<\/title>/);
    return m ? m[1].trim() : "unknown";
  } catch (e) {
    return `unknown (${e instanceof Error ? e.message : String(e)})`;
  }
}

type Verdict = HealthVerdict | "error";

interface ProjectResult {
  project: string;
  verdict: Verdict;
  headline: string;
  lines: string[];
  data: unknown;
}

// ===========================================================================
// tvpi — read the Worker's X-Source-* headers in one request (service binding)
// ===========================================================================

const TVPI_SLUGS = ["tvp1", "tvp2", "tvpinfo", "tvpsport", "tvpdokument", "tvpnauka", "tvprozrywka", "tvphistoria", "tvpmuzyka"];
type TvpiSource = "cache" | "live" | "d1" | "kv" | "raw" | "r2" | "unknown";

function parseTvpiHeaders(headers: Headers): Map<string, TvpiSource> {
  const map = new Map<string, TvpiSource>();
  for (const layer of ["cache", "live", "d1", "kv", "raw", "r2"] as TvpiSource[]) {
    const raw = headers.get(`X-Source-${layer[0].toUpperCase()}${layer.slice(1)}`);
    if (!raw || raw === "none") continue;
    for (const slug of raw.split(",").map((s) => s.trim()).filter(Boolean)) map.set(slug, layer);
  }
  return map;
}

async function probeTvpi(env: Env, slug: string): Promise<boolean> {
  try {
    const r = await env.TVPI.fetch(`https://tvpi/${slug}.m3u8`, { method: "GET", redirect: "manual", signal: timeout(FETCH_TIMEOUT_MS) });
    return r.status === 302 && !!r.headers.get("Location");
  } catch {
    return false;
  }
}

async function checkTvpi(env: Env, deep: boolean): Promise<ProjectResult> {
  try {
    const [res, ci] = await Promise.all([
      env.TVPI.fetch("https://tvpi/playlist.m3u", { signal: timeout(FETCH_TIMEOUT_MS) }),
      badgeStatus("trvny", "tvpi", "worker-ci.yml"),
    ]);
    const sources = res.ok ? parseTvpiHeaders(res.headers) : new Map<string, TvpiSource>();
    const slugs = Array.from(new Set([...TVPI_SLUGS, ...sources.keys()])).sort();

    const channels = await mapWithConcurrency(slugs, 4, async (slug) => {
      const src = sources.get(slug) ?? "unknown";
      const live = src === "live" || src === "cache";
      const fallback = src === "d1" || src === "kv" || src === "raw" || src === "r2";
      const v: Verdict = live ? "ok" : fallback ? "degraded" : "down";
      const probe = deep && v !== "down" ? await probeTvpi(env, slug) : undefined;
      return { slug, source: src, verdict: v, probe };
    });

    const ok = channels.filter((c) => c.verdict === "ok").length;
    const degraded = channels.filter((c) => c.verdict === "degraded").length;
    const down = channels.filter((c) => c.verdict === "down").length;
    const probeFail = channels.filter((c) => c.probe === false).length;
    const verdict: Verdict = down ? "down" : degraded || probeFail || ci !== "passing" ? "degraded" : "ok";

    const lines = channels.map(
      (c) => `    ${c.slug.padEnd(12)} ${c.verdict}${c.source !== "unknown" ? ` (${c.source})` : ""}${c.probe === false ? " probe=FAIL" : ""}`,
    );
    return {
      project: "tvpi",
      verdict,
      headline: `${ok}/${channels.length} ok, ${degraded} degraded, ${down} down; CI ${ci}`,
      lines,
      data: { channels, ci },
    };
  } catch (e) {
    return errorResult("tvpi", e);
  }
}

// ===========================================================================
// feeds — pipeline badge + best-effort directory cross-check
// ===========================================================================

const FEEDS_OWNER = "trvny";
const FEEDS_REPO = "feedseek";
const FEEDS_PAGES = "https://trvny.github.io/feedseek";
const INDEX_HEADER_BYTES = 64 * 1024;
const INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000;

// Only read the metadata prefix of the compact index, never its article bodies.
async function indexHeader(): Promise<ReturnType<typeof parseIndexHeader>> {
  const response = await fetch(`${FEEDS_PAGES}/feedseek-search-index.json`, {
    headers: { Range: `bytes=0-${INDEX_HEADER_BYTES - 1}` }, signal: timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let prefix = "", bytes = 0;
  try {
    while (bytes < INDEX_HEADER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, INDEX_HEADER_BYTES - bytes);
      bytes += chunk.byteLength;
      prefix += decoder.decode(chunk, { stream: true });
      const parsed = parseIndexHeader(prefix);
      if (parsed) return parsed;
    }
    return parseIndexHeader(prefix + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function checkFeeds(env: Env): Promise<ProjectResult> {
  const [catalog, index, pipeline, proxy] = await Promise.all([
    fetch(`${FEEDS_PAGES}/model-feeds.json`, { signal: timeout(FETCH_TIMEOUT_MS) })
      .then(async r => r.ok ? await boundedJson(r, 1024 * 1024, "invalid_catalog", "catalog_too_large") : null).catch(() => null),
    indexHeader().catch(() => null),
    badgeStatus(FEEDS_OWNER, FEEDS_REPO, "update-feeds.yml"),
    env.FEEDSEEK.fetch("https://rss.bartek.lol/health", { signal: timeout(FETCH_TIMEOUT_MS) })
      .then(r => r.ok).catch(() => false),
  ]);
  const checked = inspectCatalog(catalog);
  const present = checked?.present ?? null;
  const inventoryAvailable = checked !== null;
  const catalogCount = checked?.count ?? null;
  const missing = checked?.mismatch ?? 0;
  const empty = checked?.empty ?? [];
  const ageMs = index ? Date.now() - Date.parse(index.generated_at) : null;
  const indexFresh = ageMs !== null && ageMs >= -60_000 && ageMs <= INDEX_MAX_AGE_MS;
  const verdict: Verdict = !proxy || (present === 0 && inventoryAvailable) ? "down" : feedVerdict({
    pipelineOk: pipeline === "passing", pipelineKnown: pipeline === "passing" || pipeline === "failing",
    registryAvailable: inventoryAvailable, inventoryAvailable, missing, tiny: 0, indexFresh,
  });
  const age = ageMs !== null && Number.isFinite(ageMs) ? `${Math.round(ageMs / 60_000)} min` : "unknown";
  const headline = `pipeline ${pipeline}, ${present ?? "?"} published, index ${age}, proxy ${proxy ? "ok" : "down"}`;
  return {
    project: "feeds", verdict, headline,
    lines: [
      `    catalog: ${present ?? "unavailable"} feeds; ${empty.length} empty (informational); ${missing} catalog count mismatch`,
      `    index: ${age}; ${index?.item_count ?? "?"} entries; ${indexFresh ? "fresh" : "stale/unavailable"}`,
      `    pipeline: ${pipeline}; proxy: ${proxy ? "healthy" : "unavailable"}`,
      ...(empty.length ? [`    EMPTY: ${empty.slice(0, 20).join(", ")}${empty.length > 20 ? " …" : ""}`] : []),
    ],
    data: { pipeline, catalogCount, present, inventoryAvailable,
      missingCount: missing, emptyCount: empty.length, empty: empty.slice(0, 20),
      indexAgeMs: ageMs, indexFresh, itemCount: index?.item_count ?? null, proxyHealthy: proxy },
  };
}

async function checkKanarek(env: Env): Promise<ProjectResult> {
  const [healthy, ci, workerCi] = await Promise.all([
    env.KANAREK.fetch("https://kanarek/health", { signal: timeout(FETCH_TIMEOUT_MS) })
      .then(async r => r.ok && (await r.json() as { ok?: boolean }).ok === true).catch(() => false),
    badgeStatus("travnie", "Kanarek", "android-ci.yml"),
    badgeStatus("travnie", "Kanarek", "worker-ci.yml"),
  ]);
  const verdict: Verdict = !healthy ? "down" : ci !== "passing" || workerCi !== "passing" ? "degraded" : "ok";
  const headline = `worker ${healthy ? "ok" : "down"}, Android CI ${ci}, Worker CI ${workerCi}`;
  return { project: "kanarek", verdict, headline, lines: [`    ${headline}`],
    data: { healthy, ci, workerCi, deviceWidget: "not checked" } };
}

// ===========================================================================
// weather — current/forecast freshness and source coverage (service binding)
// ===========================================================================

interface WeatherCycle {
  ok?: boolean;
  completedAt?: string;
  sources?: string[];
  warningsFresh?: string[];
  message?: string;
}

interface WeatherHealth {
  ok?: boolean;
  entries?: number;
  current?: WeatherCycle;
  forecast?: WeatherCycle;
  currentAgeMs?: number | null;
}

async function checkWeather(env: Env): Promise<ProjectResult> {
  try {
    const res = await env.WEATHER.fetch("https://weather/healthz", { signal: timeout(FETCH_TIMEOUT_MS) });
    const health = (await res.json()) as WeatherHealth;
    const sources = health.current?.sources ?? [];
    const warningsFresh = health.current?.warningsFresh ?? [];
    const currentHealthy = res.ok && health.ok === true && health.current?.ok === true;
    const forecastHealthy = health.forecast?.ok === true;
    const partial = sources.length < 2 || warningsFresh.length < 2 || !forecastHealthy;
    const verdict: Verdict = !currentHealthy ? "down" : partial ? "degraded" : "ok";
    const ageMinutes = typeof health.currentAgeMs === "number"
      ? Math.round(health.currentAgeMs / 60_000)
      : null;

    const lines = [
      `    current: ${currentHealthy ? "healthy" : "DOWN"}${ageMinutes !== null ? ` (${ageMinutes} min old)` : ""}`,
      `    sources: ${sources.length ? sources.join(", ") : "none"}`,
      `    warnings fresh: ${warningsFresh.length ? warningsFresh.join(", ") : "none"}`,
      `    forecast: ${forecastHealthy ? "healthy" : "DEGRADED"}`,
      `    entries: ${health.entries ?? "?"}`,
    ];
    return {
      project: "weather",
      verdict,
      headline: `current ${currentHealthy ? "healthy" : "DOWN"}, ${sources.length} sources, forecast ${forecastHealthy ? "healthy" : "degraded"}`,
      lines,
      data: {
        healthy: currentHealthy,
        currentAgeMs: health.currentAgeMs ?? null,
        sources,
        warningsFresh,
        forecastHealthy,
        entries: health.entries ?? null,
      },
    };
  } catch (e) {
    return errorResult("weather", e);
  }
}

// ===========================================================================
// autka — backend /health + /offers count + /sources (service binding) + CI badge
// ===========================================================================

const AUTKA_OWNER = "travnie";
const AUTKA_REPO = "autka";
const AUTKA_WORKFLOW = "android-ci.yml";

async function checkAutka(env: Env): Promise<ProjectResult> {
  try {
    const [healthRes, offersRes, sourcesRes, ci] = await Promise.all([
      env.AUTKA.fetch("https://autka/health", { signal: timeout(FETCH_TIMEOUT_MS) }).catch(() => null),
      env.AUTKA.fetch("https://autka/offers?limit=1", { signal: timeout(FETCH_TIMEOUT_MS) }).catch(() => null),
      env.AUTKA.fetch("https://autka/sources", { signal: timeout(FETCH_TIMEOUT_MS) }).catch(() => null),
      badgeStatus(AUTKA_OWNER, AUTKA_REPO, AUTKA_WORKFLOW),
    ]);

    const healthy = !!healthRes && healthRes.ok;
    let offersAvailable = false;
    let offers: number | null = null;
    if (offersRes?.ok) {
      const j = (await offersRes.json()) as { count?: number };
      if (typeof j.count === "number") { offers = j.count; offersAvailable = true; }
    }
    let sourcesAvailable = false;
    let enabled: string[] = [];
    if (sourcesRes?.ok) {
      const j = (await sourcesRes.json()) as { sources?: Array<{ id: string; enabled: boolean }> };
      if (Array.isArray(j.sources)) {
        enabled = j.sources.filter((source) => source.enabled).map((source) => source.id);
        sourcesAvailable = true;
      }
    }

    const backendVerdict = autkaVerdict({ healthy, offersAvailable, sourcesAvailable, offers });
    const verdict: Verdict = backendVerdict === "ok" && ci !== "passing" ? "degraded" : backendVerdict;
    const unavailable = (response: Response | null) => response ? `HTTP ${response.status}` : "request failed";
    const lines = [
      `    backend: ${healthy ? "healthy" : "DOWN"}`,
      `    offers: ${offersAvailable ? (offers ?? "?") : `unavailable (${unavailable(offersRes)})`}`,
      `    enabled sources: ${sourcesAvailable ? (enabled.length ? enabled.join(", ") : "none") : `unavailable (${unavailable(sourcesRes)})`}`,
      `    CI: ${ci}`,
    ];
    return {
      project: "autka",
      verdict,
      headline: `backend ${healthy ? "healthy" : "DOWN"}, ${offersAvailable ? `${offers ?? "?"} offers` : "offers unavailable"}, ${sourcesAvailable ? `${enabled.length} sources` : "sources unavailable"}, CI ${ci}`,
      lines,
      data: { healthy, offers, offersAvailable, enabledSources: sourcesAvailable ? enabled : null, sourcesAvailable, ci },
    };
  } catch (e) {
    return errorResult("autka", e);
  }
}

// ===========================================================================

function errorResult(project: string, e: unknown): ProjectResult {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return { project, verdict: "error", headline: `check failed: ${msg}`, lines: [`    ${msg}`], data: { error: msg } };
}

async function runStatus(env: Env, project: Project | undefined, deep: boolean, detail: boolean): Promise<{ text: string; structured: object }> {
  const wanted: Project[] = project ? [project] : [...PROJECTS];
  const runners: Record<Project, () => Promise<ProjectResult>> = {
    tvpi: () => checkTvpi(env, deep),
    feeds: () => checkFeeds(env),
    weather: () => checkWeather(env),
    autka: () => checkAutka(env),
    kanarek: () => checkKanarek(env),
  };
  const results = await Promise.all(wanted.map(async p => {
    try { return await runners[p](); } catch (error) { return errorResult(p, error); }
  }));
  const checkedAt = new Date().toISOString();
  const summary = results.map(r => `${r.project}: ${r.verdict.toUpperCase()}`).join(" | ");
  const blocks = results.map(r => [`${r.project}: ${r.headline}`, ...(detail || deep ? r.lines : [])].join("\n"));
  const text = [`status | ${summary} (${checkedAt})`, ...blocks].join("\n");
  const structured = {
    checkedAt,
    overall: results.every(r => r.verdict === "ok") ? "ok" : "attention",
    projects: Object.fromEntries(results.map(r => [r.project, {
      verdict: r.verdict, headline: r.headline, ...(detail || deep ? r.data as object : {}),
    }])),
  };
  return { text, structured };
}

// ===========================================================================
// Tool
// ===========================================================================

const TOOLS = [
  {
    name: "status",
    title: "TRAVNY health",
    description: "Read-only health roll-up. Omit project for all services. detail adds diagnostics; deep adds TVPI redirect probes.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", enum: PROJECTS, description: "One service; omit for all." },
        deep: { type: "boolean", description: "Probe TVPI channel redirects." },
        detail: { type: "boolean", description: "Include bounded diagnostics." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
] as const;

// ===========================================================================
// JSON-RPC 2.0 over stateless Streamable HTTP
// ===========================================================================

const ok = (id: RpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0" as const, id, result });
const err = (id: RpcRequest["id"] | null, code: number, message: string, data?: object) => ({ jsonrpc: "2.0" as const, id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

function surface(env: Env) {
  return withMcpApp(withMcpSkills({
    serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
    tools: () => [...TOOLS],
    hasTool: name => name === "status",
    async callTool(name, raw) {
      if (name !== "status") throw new InvalidToolArgumentsError("name");
      const args = parseStatusArgs(raw);
      if (!args) throw new InvalidToolArgumentsError("arguments");
      const { text, structured } = await runStatus(env, args.project, args.deep, args.detail);
      return { content: [{ type: "text", text }], structuredContent: structured, isError: false };
    },
  }, "status_skill", entries, files), APP);
}

function complete(result: JsonObject, modern: boolean) {
  return modern ? { resultType: "complete", ...result } : result;
}

async function handleRpc(req: unknown, env: Env, request: Request): Promise<{ body: object | null; status: number; version: string }> {
  if (!validRpc(req)) return { body: err(null, -32600, "Invalid Request"), status: 400, version: LEGACY };
  const ctx = inspectRpc(request, req);
  const wrap = (body: object | null, status = 200) => ({ body, status, version: ctx.version });
  if (ctx.error) return wrap(err(req.id, ctx.error.code, ctx.error.message, ctx.error.data), 400);
  if (req.id === undefined) return wrap(null, 202);
  const mcp = surface(env);
  const result = (value: JsonObject) => wrap(ok(req.id, complete(value, ctx.modern)));
  switch (req.method) {
    case "server/discover":
      return result({ supportedVersions: [...SUPPORTED], capabilities: CAPABILITIES,
        _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO }, instructions: INSTRUCTIONS,
        ttlMs: 300_000, cacheScope: "private" });
    case "initialize":
      return result({ protocolVersion: ctx.version, capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    case "ping":
      return result({});
    case "tools/list":
      return result({ tools: mcp.tools(), ...(ctx.modern ? { ttlMs: 300_000, cacheScope: "private" } : {}) });
    case "tools/call": {
      const name = req.params?.name;
      if (typeof name !== "string" || !mcp.hasTool(name)) return wrap(err(req.id, -32602, "Unknown tool"), ctx.modern ? 400 : 200);
      try {
        return result(await mcp.callTool(name, req.params?.arguments));
      } catch (error) {
        if (error instanceof InvalidToolArgumentsError) return wrap(err(req.id, -32602, "Invalid tool arguments"), ctx.modern ? 400 : 200);
        return result({ content: [{ type: "text", text: "Status check failed" }], isError: true });
      }
    }
    default: {
      const skill = mcp.skills?.rpc(req.method, req.params);
      if (skill) {
        if (isObject(skill.error)) return wrap({ jsonrpc: "2.0", id: req.id, error: skill.error }, ctx.modern ? 400 : 200);
        if (!isObject(skill.result)) return wrap(err(req.id, -32603, "Internal error"), ctx.modern ? 500 : 200);
        const output = { ...skill.result };
        if (!ctx.modern) { delete output.resultType; delete output.ttlMs; delete output.cacheScope; }
        return result(output);
      }
      return wrap(err(req.id, -32601, "Method not found"), ctx.modern ? 404 : 200);
    }
  }
}

const JSON_HEADERS = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
          // Authorization is not CORS-safelisted, so a cross-origin browser
          // client only sends the bearer token if the preflight advertises it.
          // Leaving it out would make the token requirement unsatisfiable from
          // a browser: the preflight passes, the POST never leaves.
          "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method === "GET") {
      // The icon `serverInfo` advertises. It has to answer without a token:
      // a connector list fetches this URL anonymously, knowing nothing about
      // the gate. GET reaches no service binding, so serving it costs nothing.
      if (new URL(request.url).pathname === "/icon.png") {
        return new Response(ICON_BYTES, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      return new Response("status-mcp server. POST JSON-RPC to this endpoint.\n", {
        headers: { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" },
      });
    }
    if (request.method !== "POST") return new Response("Method not allowed.\n", { status: 405, headers: JSON_HEADERS });

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return new Response(JSON.stringify(err(null, -32700, "Parse error")), { status: 200, headers: JSON_HEADERS });
    }

    const versionHeader = request.headers.get("mcp-protocol-version");
    if (Array.isArray(payload)) {
      if (versionHeader === LATEST || (versionHeader && !SUPPORTED.has(versionHeader)) ||
        payload.length === 0 || payload.length > 16 ||
        payload.some(item => validRpc(item) && inspectRpc(request, item).modern)) {
        return new Response(JSON.stringify(err(null, -32600, "Invalid batch")), { status: 400, headers: JSON_HEADERS });
      }
      const responses = (await Promise.all(payload.map(p => handleRpc(p, env, request)))).map(r => r.body).filter(r => r !== null);
      return new Response(responses.length ? JSON.stringify(responses) : null, { status: responses.length ? 200 : 202, headers: { ...JSON_HEADERS, "mcp-protocol-version": versionHeader ?? LEGACY } });
    }
    const response = await handleRpc(payload, env, request);
    return new Response(response.body ? JSON.stringify(response.body) : null, {
      status: response.status, headers: { ...JSON_HEADERS, "mcp-protocol-version": response.version },
    });
  },
} satisfies ExportedHandler<Env>;
