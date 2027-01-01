import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index";
import type { Env } from "../src/sources";
import { WEBMCP_SCRIPT } from "../src/webmcp";

const BASE = "https://weather.bartek.lol";
const MODERN = "2026-07-28";
const stat = (median: number | null) => ({ median, min: median, max: median, n: median === null ? 0 : 5 });
const warsawDate = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" })
  .format(Date.now() + offset * 86_400_000);

const currentState = (observedAt = new Date().toISOString()) => ({
  ensemble: {
    observedAt, tempC: stat(3.7), feelsC: stat(0.6), humidity: stat(91), pressureHpa: stat(1004), windMs: stat(3.6),
    precipMm: stat(0), uv: stat(0), condition: "clouds", sources: ["openmeteo", "openweather"],
  },
  warnings: [
    { id: "hydro:1", category: "hydro", event: "Wezbranie", level: 2, probability: 90,
      from: "2026-07-01 10:00:00", to: "2099-07-01 12:00:00", content: "długi opis" },
    { id: "meteo:1", category: "meteo", event: "Burze", level: 1, probability: 70,
      from: "2020-07-01 10:00:00", to: "2020-07-01 12:00:00", content: "stare" },
  ],
  airQuality: { observedAt, europeanAqi: 26, pm25: 8.1, pm10: 9.6, pollen: [], topPollen: null },
  imgwStation: null,
});

const forecastState = (updatedAt = new Date().toISOString()) => ({
  updatedAt,
  days: Array.from({ length: 8 }, (_, i) => ({
    date: warsawDate(i), tMaxC: stat(10 + i), tMinC: stat(i), precipMm: stat(1), precipProb: stat(40),
    uvMax: stat(null), condition: "rain", sources: ["openmeteo"],
  })),
});

function env(values: Record<string, unknown> = { "state:current": currentState(), "state:forecast": forecastState() }) {
  const reads: string[] = [];
  return {
    reads,
    env: { WEATHER_KV: { get: async (key: string) => { reads.push(key); return values[key] ?? null; } } } as unknown as Env,
  };
}

const get = (path: string, target: Env, init?: RequestInit) => worker.fetch(new Request(BASE + path, init), target);

test("/api/now is compact, reads one key and drops expired warnings", async () => {
  const store = env();
  const response = await get("/api/now", store.env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.text();
  assert.ok(body.length < 700);
  const data = JSON.parse(body);
  assert.equal(data.stale, false);
  assert.equal(data.tempC, 3.7);
  assert.deepEqual(data.warnings, [{
    category: "hydro", event: "Wezbranie", level: 2, from: "2026-07-01T08:00:00.000Z", to: "2099-07-01T10:00:00.000Z",
  }]);
  assert.deepEqual(store.reads, ["state:current"]);
  const again = await get("/api/now", env({ "state:current": currentState(data.observedAt) }).env,
    { headers: { "if-none-match": response.headers.get("etag") ?? "" } });
  assert.equal(again.status, 304);
});

test("/api marks old data stale and handles bad input", async () => {
  const old = env({ "state:current": currentState("2020-01-01T00:00:00.000Z"),
    "state:forecast": forecastState("2020-01-01T00:00:00.000Z") }).env;
  assert.equal(((await (await get("/api/now", old)).json()) as { stale: boolean }).stale, true);
  assert.match(await (await get("/api/now?format=text", old)).text(), /NIEAKTUALNE/);
  assert.equal(((await (await get("/api/forecast", old)).json()) as { stale: boolean }).stale, true);
  for (const days of ["0", "8", "1.5", "x", ""]) {
    assert.equal((await get(`/api/forecast?days=${days}`, old)).status, 400, days);
  }
  assert.equal((await get("/api/now", env({}).env)).status, 503);
  assert.equal((await get("/api/forecast", env({}).env)).status, 503);
  assert.equal((await get("/api/other", old)).status, 404);
  assert.equal((await get("/api/now", old, { method: "POST" })).status, 405);
  assert.equal(await (await get("/api/now", old, { method: "HEAD" })).text(), "");
});

test("text marks warnings that have not started yet", async () => {
  const state = currentState();
  state.warnings = [{ id: "meteo:2", category: "meteo", event: "Mróz", level: 1, probability: 80,
    from: "2098-01-01 10:00:00", to: "2098-01-02 10:00:00", content: "" }];
  const text = await (await get("/api/now?format=text", env({ "state:current": state }).env)).text();
  assert.match(text, /Mróz st\. 1 od 2098-01-01 10:00 do 2098-01-02 10:00/);
});

test("/api/forecast returns the requested days as JSON or text", async () => {
  const data = await (await get("/api/forecast?days=2", env().env)).json() as { days: { date: string; tMaxC: number }[] };
  assert.deepEqual(data.days.map((d) => [d.date, d.tMaxC]), [[warsawDate(0), 10], [warsawDate(1), 11]]);
  const text = await get("/api/forecast?days=1&format=text", env().env);
  assert.match(text.headers.get("content-type") ?? "", /^text\/plain/);
  assert.match(await text.text(), /deszcz, opady 40% \/ 1 mm/);
});

const rpc = (body: object, headers: Record<string, string> = {}, target = env().env) => get("/mcp", target, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
  body: JSON.stringify(body),
});
const call = (method: string, params?: object) => ({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });
type Reply = {
  result?: {
    protocolVersion?: string; resultType?: string; ttlMs?: number; isError?: boolean; supportedVersions?: string[];
    tools?: { name: string }[]; content?: { text: string }[]; structuredContent?: { tempC?: number; days?: unknown[] };
  };
  error?: { code: number };
};
const reply = async (response: Response) => await response.json() as Reply;

test("/mcp serves the legacy handshake and both tools", async () => {
  const init = await reply(await rpc(call("initialize", { protocolVersion: "2025-06-18" })));
  assert.equal(init.result?.protocolVersion, "2025-06-18");
  assert.equal((await reply(await rpc(call("initialize", { protocolVersion: "1999-01-01" })))).result?.protocolVersion, "2025-11-25");
  assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

  const listed = await reply(await rpc(call("tools/list")));
  assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), ["get_current_weather", "get_forecast"]);
  assert.equal(listed.result?.ttlMs, undefined);

  const now = await reply(await rpc(call("tools/call", { name: "get_current_weather" })));
  assert.equal(now.result?.structuredContent?.tempC, 3.7);
  assert.match(now.result?.content?.[0]?.text ?? "", /Wezbranie/);
  const forecast = await reply(await rpc(call("tools/call", { name: "get_forecast", arguments: { days: 3 } })));
  assert.equal(forecast.result?.structuredContent?.days?.length, 3);
});

test("/mcp serves the modern per-request protocol", async () => {
  const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } };
  const headers = (method: string, name?: string) => ({
    "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}),
  });
  const discover = await reply(await rpc(call("server/discover", meta), headers("server/discover")));
  assert.equal(discover.result?.resultType, "complete");
  assert.ok(discover.result?.supportedVersions?.includes(MODERN));
  const now = await reply(await rpc(call("tools/call", { ...meta, name: "get_current_weather" }),
    headers("tools/call", "get_current_weather")));
  assert.equal(now.result?.resultType, "complete");
  const mismatch = await rpc(call("tools/list", meta), headers("tools/call"));
  assert.equal(mismatch.status, 400);
  assert.equal((await reply(mismatch)).error?.code, -32020);
});

test("/mcp rejects bad requests without failing", async () => {
  for (const [args, name] of [[{ days: 9 }, "get_forecast"], [{ days: "2" }, "get_forecast"], [{ days: null }, "get_forecast"], [{ city: "x" }, "get_current_weather"]] as const) {
    assert.equal((await reply(await rpc(call("tools/call", { name, arguments: args })))).result?.isError, true);
  }
  assert.equal((await reply(await rpc(call("tools/call", { name: "nope" })))).error?.code, -32602);
  assert.equal((await reply(await rpc(call("resources/list")))).error?.code, -32601);
  assert.equal((await rpc([call("ping")])).status, 400);
  assert.equal((await rpc(call("ping", { pad: "x".repeat(20_000) }))).status, 413);
  assert.equal((await get("/mcp", env().env, { method: "POST", body: "{" })).status, 400);
  assert.equal((await get("/mcp", env().env)).status, 405);
  assert.equal((await get("/mcp", env().env, { method: "OPTIONS" })).status, 204);
  const empty = await reply(await rpc(call("tools/call", { name: "get_forecast" }), {}, env({}).env));
  assert.equal(empty.result?.isError, true);
});

test("discovery advertises the remote MCP server and compact routes", async () => {
  const none = {} as Env;
  const card = await (await get("/mcp/server-card", none)).json() as { remotes: { url: string }[] };
  assert.equal(card.remotes[0]?.url, BASE + "/mcp");
  const api = await (await get("/openapi.json", none)).json() as { paths: Record<string, unknown> };
  assert.ok(api.paths["/api/now"] && api.paths["/api/forecast"]);
  for (const path of ["/llms.txt", "/llms-full.txt", "/index.md", "/.well-known/ard.json"]) {
    assert.match(await (await get(path, none)).text(), /\/mcp|\/api\/now/, path);
  }
  assert.match(await (await get("/webmcp.js", none)).text(), /get_current_weather[\s\S]*get_forecast/);
});

test("/api and /mcp edge cases: stale air quality, preflight, HEAD errors, params, store failure", async () => {
  const old = currentState();
  old.airQuality.observedAt = "2020-01-01T00:00:00.000Z";
  const now = await (await get("/api/now", env({ "state:current": old }).env)).json() as
    { stale: boolean; airQuality: { stale: boolean } };
  assert.deepEqual([now.stale, now.airQuality.stale], [false, true]);
  const preflight = await get("/api/now", env().env, { method: "OPTIONS" });
  assert.equal(preflight.headers.get("access-control-allow-headers"), "If-None-Match");
  assert.equal((await get("/api/now", env().env)).headers.get("access-control-expose-headers"), "etag");
  const head = await get("/api/now", env({}).env, { method: "HEAD" });
  assert.deepEqual([head.status, await head.text()], [503, ""]);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping", params: "x" })).status, 400);
  const broken = { WEATHER_KV: { get: async () => { throw new Error("kv down"); } } } as unknown as Env;
  const failed = await reply(await rpc(call("tools/call", { name: "get_current_weather" }), {}, broken));
  assert.equal(failed.result?.isError, true);
});

test("WebMCP rejects arguments outside the tool's schema", async () => {
  type Tool = { name: string; execute: (input: object) => Promise<{ ok: boolean }> };
  const tools: Tool[] = [];
  const page = {
    document: { modelContext: { registerTool: (tool: Tool) => tools.push(tool) } },
    window: { addEventListener: () => undefined },
    fetch: () => Promise.resolve(Response.json({})),
  };
  new Function(...Object.keys(page), WEBMCP_SCRIPT)(...Object.values(page));
  const forecast = tools.find((tool) => tool.name === "get_forecast");
  assert.ok(forecast);
  assert.equal((await forecast.execute({ days: 3 })).ok, true);
  for (const input of [{ days: "3" }, { days: null }, { days: 1.5 }, { days: 0 }, { days: 8 }, { constructor: 1 }, { toString: 1 }]) {
    assert.equal((await forecast.execute(input)).ok, false, JSON.stringify(input));
  }
});
