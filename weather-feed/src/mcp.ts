// Public, stateless, read-only MCP over Streamable HTTP. Serves both the 2026-07-28
// per-request protocol and the older initialize handshake.
import { boundedText, isObject } from "../../gh-apps/core/http-response";
import {
  MODERN_MCP_VERSION, complete, discoverResult, isModernRequest, modernRequestError,
} from "../../gh-apps/core/mcp-modern";
import {
  UNAVAILABLE, currentText, currentWeather, forecastText, forecastWeather, parseDays,
} from "./api";
import { CONFIG } from "./config";
import type { Env } from "./sources";

const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18"] as const;
export const MCP_VERSIONS = [MODERN_MCP_VERSION, ...LEGACY_VERSIONS];
export const SERVER_INFO = {
  name: "koscielec-weather",
  title: "Kościelec Weather",
  version: "1.0.0",
  description: "Current weather, air quality, IMGW warnings and forecast for Kościelec/Chrzanów, Poland.",
  websiteUrl: "https://weather.bartek.lol/",
};
const INSTRUCTIONS = "Weather for one place only: Kościelec (Chrzanów), Poland. Check `stale` before presenting data as current.";
const MAX_BODY_BYTES = 16 * 1024;
const ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: "get_current_weather",
    title: "Current weather in Kościelec",
    description: "Current temperature, wind, humidity, precipitation, air quality and active IMGW warnings.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: ANNOTATIONS,
  },
  {
    name: "get_forecast",
    title: "Forecast for Kościelec",
    description: "Daily forecast: min/max temperature, condition, precipitation.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: CONFIG.visibleForecastDays, description: "Number of days, today first." },
      },
      additionalProperties: false,
    },
    annotations: ANNOTATIONS,
  },
];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id",
  "access-control-max-age": "86400",
};

type Id = string | number | null;

function json(body: unknown, status = 200, version?: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(version ? { "mcp-protocol-version": version } : {}),
    },
  });
}

const rpcError = (id: Id, code: number, message: string, status: number, data?: object): Response =>
  json({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } }, status);

const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

async function callTool(env: Env, name: string, args: unknown) {
  if (args !== undefined && !isObject(args)) return toolError("Arguments must be an object.");
  const given = args ?? {};
  const allowed = name === "get_forecast" ? ["days"] : [];
  if (Object.keys(given).some((key) => !allowed.includes(key))) return toolError("Unknown argument.");

  if (name === "get_current_weather") {
    const weather = await currentWeather(env);
    if (!weather) return toolError(UNAVAILABLE);
    return { content: [{ type: "text", text: currentText(weather) }], structuredContent: weather, isError: false };
  }
  const days = parseDays(given["days"]);
  if (days === null || given["days"] === null || typeof given["days"] === "string") {
    return toolError(`days must be a whole number from 1 to ${CONFIG.visibleForecastDays}.`);
  }
  const forecast = await forecastWeather(env, days);
  if (!forecast) return toolError(UNAVAILABLE);
  return { content: [{ type: "text", text: forecastText(forecast) }], structuredContent: forecast, isError: false };
}

export async function mcpResponse(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...CORS, allow: "POST, OPTIONS" } });

  let text: string;
  try {
    text = await boundedText(new Response(request.body), MAX_BODY_BYTES, "request_too_large");
  } catch {
    return rpcError(null, -32600, "Request too large", 413);
  }
  let rpc: unknown;
  try {
    rpc = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "Parse error", 400);
  }
  if (!isObject(rpc) || rpc["jsonrpc"] !== "2.0" || typeof rpc["method"] !== "string") {
    return rpcError(null, -32600, "Invalid Request", 400);
  }
  const { method } = rpc;
  // Notifications get no body.
  if (rpc["id"] === undefined) return new Response(null, { status: 202, headers: CORS });
  const id = rpc["id"];
  if (typeof id !== "string" && typeof id !== "number") return rpcError(null, -32600, "Invalid Request", 400);
  if (rpc["params"] !== undefined && !isObject(rpc["params"])) return rpcError(id, -32602, "Invalid params", 400);
  const params = isObject(rpc["params"]) ? rpc["params"] : {};

  const modern = isModernRequest(request, rpc, LEGACY_VERSIONS);
  if (modern) {
    const invalid = modernRequestError(request, rpc, [MODERN_MCP_VERSION], MCP_VERSIONS);
    if (invalid) return rpcError(id, invalid.code, invalid.message, invalid.status, invalid.data);
  }
  const result = (value: object) => json(
    { jsonrpc: "2.0", id, result: modern ? complete(value) : value }, 200, modern ? MODERN_MCP_VERSION : undefined,
  );
  const capabilities = { tools: {} };

  switch (method) {
    case "server/discover":
      return result(discoverResult({
        supportedVersions: MCP_VERSIONS, capabilities, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
      }));
    case "initialize": {
      const requested = LEGACY_VERSIONS.find((version) => version === params["protocolVersion"]);
      return result({
        protocolVersion: requested ?? LEGACY_VERSIONS[0], capabilities, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result({});
    case "tools/list":
      return result({ tools: TOOLS, ...(modern ? { ttlMs: 300_000, cacheScope: "public" } : {}) });
    case "tools/call": {
      const name = params["name"];
      if (typeof name !== "string" || !TOOLS.some((tool) => tool.name === name)) {
        return rpcError(id, -32602, "Unknown tool", modern ? 400 : 200);
      }
      try {
        return result(await callTool(env, name, params["arguments"]));
      } catch (error) {
        console.log(JSON.stringify({ level: "error", msg: "mcp tool failed", tool: name, error: String(error) }));
        return result(toolError("Weather data could not be read."));
      }
    }
    default:
      return rpcError(id, -32601, "Method not found", modern ? 404 : 200);
  }
}
