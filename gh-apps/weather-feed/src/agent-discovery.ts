import { MCP_VERSIONS, SERVER_INFO } from "./mcp";

const BASE = "https://weather.bartek.lol";
const SERVER_CARD = {
  ...SERVER_INFO,
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "lol.bartek/weather",
  repository: { source: "github", url: "https://github.com/trvny/trvny", subfolder: "gh-apps/weather-feed" },
  remotes: [{ type: "streamable-http", url: BASE + "/mcp", supportedProtocolVersions: MCP_VERSIONS }],
};
const SKILL = [
  "---",
  "name: koscielec-weather",
  "description: Read current Kościelec/Chrzanów weather, air quality and IMGW alerts.",
  "---",
  "",
  "# Kościelec Weather",
  "",
  "- GET " + BASE + "/api/now for compact current weather, air quality and warnings; add ?format=text for plain text.",
  "- GET " + BASE + "/api/forecast for the compact daily forecast; optional ?days=3 (1 to 7).",
  "- MCP clients: connect to " + BASE + "/mcp (Streamable HTTP, no auth): get_current_weather, get_forecast.",
  "- GET " + BASE + "/state.json for the latest published ensemble, 7-day forecast (forecast.days), warnings, air quality and station reference.",
  "- GET " + BASE + "/healthz to check the freshness of the current update (503 means stale/degraded).",
  "- GET " + BASE + "/feed.atom for significant weather changes; /warnings.atom for IMGW warning changes.",
  "- In a WebMCP-capable browser, use get_current_weather or get_forecast on the site's open page.",
  "- Prefer source timestamps and staleness checks; do not invent measurements or warnings.",
  "- The website is read-only. Weather observations are maintained by scheduled Worker updates, not by agents.",
  "- Machine-readable HTTP API catalog: " + BASE + "/.well-known/api-catalog",
  "",
].join("\n");

const ARD = {
  specVersion: "0.9",
  host: {
    displayName: "Kościelec Weather",
    identifier: "weather.bartek.lol",
    documentationUrl: "https://github.com/trvny/trvny/tree/main/gh-apps/weather-feed",
  },
  entries: [
    {
      "@context": "https://agenticresourcediscovery.org/context/v1",
      identifier: "urn:air:weather.bartek.lol:mcp:weather",
      displayName: "Kościelec Weather MCP",
      type: "application/mcp-server-card+json",
      url: BASE + "/mcp/server-card",
      description: "Public read-only remote MCP: current weather and forecast.",
      capabilities: ["get_current_weather", "get_forecast"],
      representativeQueries: ["Weather in Kościelec right now", "Forecast for Chrzanów this week"],
    },
    {
      "@context": "https://agenticresourcediscovery.org/context/v1",
      identifier: "urn:air:weather.bartek.lol:api:state",
      displayName: "Kościelec live weather HTTP API",
      type: "application/linkset+json",
      url: BASE + "/.well-known/api-catalog",
      description: "Read-only multi-source weather state, air quality, IMGW alerts and health.",
      capabilities: ["weather-state", "warnings", "weather-changes"],
      representativeQueries: ["What is the weather in Kościelec, Chrzanów?", "Are there active IMGW warnings near Chrzanów?"],
    },
    {
      "@context": "https://agenticresourcediscovery.org/context/v1",
      identifier: "urn:air:weather.bartek.lol:browser:webmcp",
      displayName: "Kościelec Weather browser tool",
      type: "text/html",
      url: BASE + "/",
      description: "WebMCP weather tools on supporting browser hosts.",
      capabilities: ["get_current_weather", "get_forecast", "read_weather_state"],
      representativeQueries: ["Read Kościelec weather from the browser", "Check local air quality"],
    },
  ],
};

const API_CATALOG = {
  linkset: [{
    anchor: BASE + "/state.json",
    "service-desc": [{ href: BASE + "/openapi.json", type: "application/json" }],
    "service-doc": [{ href: BASE + "/llms-full.txt", type: "text/plain" }],
    status: [{ href: BASE + "/healthz", type: "application/json" }],
  }],
};

const FORMAT = { in: "query", name: "format", schema: { type: "string", enum: ["text"] },
  description: "text returns a few plain-text lines in Polish" };
const NUMBER = { type: ["number", "null"] };
const STRING = { type: "string" };
const object = (properties: Record<string, unknown>) => ({ type: "object", properties });
const ok = (schema: object) => ({ description: "OK; check `stale`", content: {
  "application/json": { schema }, "text/plain": { schema: STRING } } });
const CURRENT = object({
  place: STRING, observedAt: { type: "string", format: "date-time" }, stale: { type: "boolean" },
  condition: STRING, conditionPl: STRING, tempC: NUMBER, feelsC: NUMBER, humidityPct: NUMBER, pressureHpa: NUMBER,
  windMs: NUMBER, precipMm: NUMBER, sources: { type: "integer" }, airQuality: { type: ["object", "null"] },
  warnings: { type: "array", items: object({ category: STRING, event: STRING, level: NUMBER,
    from: { type: ["string", "null"] }, to: { type: ["string", "null"] } }) },
});
const FORECAST = object({
  place: STRING, updatedAt: { type: ["string", "null"] }, stale: { type: "boolean" },
  days: { type: "array", items: object({ date: { type: "string", format: "date" }, condition: STRING,
    conditionPl: STRING, tMinC: NUMBER, tMaxC: NUMBER, precipMm: NUMBER, precipProbPct: NUMBER }) },
});

const OPENAPI = {
  openapi: "3.1.0",
  info: { title: "Kościelec Weather public API", version: "1.0.0",
    description: "Public read-only local weather, warning and change feeds. Check /healthz before trusting freshness." },
  servers: [{ url: BASE }],
  paths: {
    "/api/now": { get: { operationId: "getCurrentWeather", summary: "Compact current weather, air quality and warnings",
      parameters: [FORMAT],
      responses: { 200: ok(CURRENT), 304: { description: "Not modified (ETag)" }, 503: { description: "No data yet" } } } },
    "/api/forecast": { get: { operationId: "getForecast", summary: "Compact daily forecast, today first",
      parameters: [{ in: "query", name: "days", schema: { type: "integer", minimum: 1, maximum: 7 } }, FORMAT],
      responses: { 200: ok(FORECAST), 304: { description: "Not modified (ETag)" }, 400: { description: "Invalid days" },
        503: { description: "No data yet" } } } },
    "/state.json": { get: { operationId: "getWeatherState",
      responses: { 200: { description: "Latest stored state (may be stale; check /healthz)",
        content: { "application/json": { schema: { type: "object" } } } } } } },
    "/healthz": { get: { operationId: "getWeatherHealth",
      responses: { 200: { description: "Current cycle fresh", content: { "application/json": { schema: { type: "object" } } } },
        503: { description: "Current cycle stale or unavailable",
          content: { "application/json": { schema: { type: "object" } } } } } } },
    "/feed.atom": { get: { operationId: "getWeatherChanges", responses: {
      200: { description: "Meaningful weather and alert changes as Atom",
        content: { "application/atom+xml": { schema: { type: "string" } } } },
      304: { description: "Not modified (ETag or Last-Modified conditional request)" },
    } } },
    "/warnings.atom": { get: { operationId: "getImgwWarningChanges", responses: {
      200: { description: "IMGW warning changes as Atom",
        content: { "application/atom+xml": { schema: { type: "string" } } } },
      304: { description: "Not modified (ETag or Last-Modified conditional request)" },
    } } },
  },
};

async function skillIndex(): Promise<object> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SKILL));
  const digest = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  return {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [{
      name: "koscielec-weather", type: "skill-md",
      description: "Read current Kościelec/Chrzanów weather, alerts and weather changes.",
      url: "/.well-known/agent-skills/koscielec-weather/SKILL.md",
      digest: "sha256:" + digest,
    }],
  };
}

export const AGENT_DISCOVERY_LINK = '</.well-known/ard.json>; rel="ard"; type="application/ard+json", '
  + '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"';

export async function weatherAgentDiscovery(request: Request): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  const types: Record<string, string> = {
    "/.well-known/ard.json": "application/ard+json",
    "/.well-known/ai-catalog.json": "application/ai-catalog+json",
    "/.well-known/api-catalog": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    "/openapi.json": "application/json",
    "/mcp/server-card": "application/mcp-server-card+json",
    "/.well-known/mcp/server-card.json": "application/mcp-server-card+json",
    "/.well-known/agent-skills/index.json": "application/json",
    "/.well-known/agent-skills/koscielec-weather/SKILL.md": "text/markdown",
  };
  const type = types[path];
  if (!type) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const body = path === "/.well-known/agent-skills/koscielec-weather/SKILL.md" ? SKILL
    : JSON.stringify(path === "/.well-known/ard.json" || path === "/.well-known/ai-catalog.json" ? ARD
      : path.endsWith("server-card") || path.endsWith("server-card.json") ? SERVER_CARD
      : path === "/.well-known/api-catalog" ? API_CATALOG
        : path === "/.well-known/agent-skills/index.json" ? await skillIndex() : OPENAPI, null, 2) + "\n";
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "content-type": type + "; charset=utf-8",
      "cache-control": "no-cache",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      ...(path.endsWith("/api-catalog") ? { link: '</.well-known/api-catalog>; rel="api-catalog"' } : {}),
    },
  });
}
