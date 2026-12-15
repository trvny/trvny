import { JSDOM } from "jsdom";
import { exerciseDashboard } from "../../../gh-apps/core/test-mcp-app.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import entry from "../src/entry.ts";

const token = "test-token";
const uri = "skill://trvny-service-health/SKILL.md";
const modern = "2026-07-28";
const env = { STATUS_MCP_TOKEN: token };
const ctx = { waitUntil() { /* No cache writes in discovery tests. */ } };
async function rpc(method, params = {}, { version = modern, auth = token, headers = {}, id = 1, query = "" } = {}) {
  const request = new Request(`https://status.example/mcp${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${auth}`,
      "mcp-protocol-version": version,
      ...(version === modern && method !== "initialize" ? {
        "mcp-method": method,
        ...(params.uri || params.name ? { "mcp-name": params.uri || params.name } : {}),
      } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method,
      params: version === modern && method !== "initialize"
        ? { _meta: { "io.modelcontextprotocol/protocolVersion": version }, ...params } : params }),
  });
  const response = await entry.fetch(request, env, ctx);
  return { status: response.status, body: await response.json() };
}

test("protected native manifest matches canonical Morning Check", async () => {
  assert.equal((await rpc("initialize", {protocolVersion:"2099-01-01"}, {version:"2025-11-25"})).body.result.protocolVersion, "2025-11-25");
  const discover = (await rpc("server/discover")).body.result;
  assert.equal(discover.resultType, "complete");
  assert.deepEqual(discover.capabilities.extensions["io.modelcontextprotocol/skills"], {});
  const list = (await rpc("skills/list")).body.result;
  assert.equal(list.cacheScope, "private");
  assert.equal(list.skills.length, 1);
  const bytes = await readFile(new URL("../plugin/skills/trvny-service-health/SKILL.md", import.meta.url));
  const skill = list.skills[0];
  assert.equal(skill.uri, uri);
  assert.deepEqual(skill.resources, [{ uri, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length }]);
  assert.deepEqual((await rpc("skills/get", { uri })).body.result.skill, skill);
  const resource = (await rpc("resources/read", { uri })).body.result.contents[0];
  assert.deepEqual(Buffer.from(resource.text), bytes);
  const old = "2025-11-25";
  assert.deepEqual((await rpc("skills/list", {}, {version: old})).body.result, {skills:[skill]});
  assert.deepEqual((await rpc("skills/get", {uri}, {version: old})).body.result, {skill});
  assert.deepEqual((await rpc("resources/read", {uri}, {version: old})).body.result, {contents:[resource]});
  const fallback = (await rpc("tools/call", {name:"status_skill", arguments:{uri}}, {version:old})).body.result;
  assert.deepEqual(fallback.content, [{type:"text", text: resource.text}]);
});

test("authentication and malformed RPC fail closed", async () => {
  for (const method of ["server/discover", "skills/list", "skills/get", "resources/read", "tools/call"]) {
    assert.equal((await rpc(method, {uri, name:"status"}, {auth:"wrong"})).status, 401);
  }
  assert.equal((await rpc("resources/read", {uri:"file:///etc/passwd"})).body.error.code,-32602);
  assert.equal((await rpc("skills/list", {cursor:"bad"})).body.error.code,-32602);
  assert.equal((await rpc("tools/call", {name:"status", arguments:{extra:true}})).body.error.code,-32602);
  assert.equal((await rpc("tools/call", {name:"status"}, {headers:{"mcp-method":"ping"}})).body.error.code,-32020);
  assert.equal((await rpc("resources/read", {uri}, {headers:{"mcp-name":"other"}})).body.error.code,-32020);
  assert.equal((await rpc("unsupported/method")).status,404);
  for (const id of [null, 1.5]) assert.equal((await rpc("ping", {}, {id})).body.error.code,-32600);
  const batch = await entry.fetch(new Request("https://status.example/mcp", {
    method:"POST", headers:{authorization:`Bearer ${token}`, "mcp-protocol-version":"2025-06-18"},
    body: JSON.stringify([{jsonrpc:"2.0",id:1,method:"ping"}]),
  }), env,ctx);
  assert.equal(batch.headers.get("mcp-protocol-version"), "2025-06-18");
  assert.deepEqual(await batch.json(), [{jsonrpc:"2.0",id:1,result:{}}]);
});

test("legacy batches reject native requests before dispatch", async () => {
  const request = new Request("https://status.example/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: modern } },
    ]),
  });
  const result = await entry.fetch(request, env, ctx);
  assert.equal(result.status, 400);
  assert.equal((await result.json()).error.code, -32600);
  assert.equal((await rpc("initialize", { protocolVersion: modern })).body.result.protocolVersion, modern);
});

test("morning sweep returns all services; details and protocol cache stay isolated", async () => {
  const originalFetch = globalThis.fetch;
  const cacheDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const cached = new Map();
  const response = value => Response.json(value);
  let workerCalls = 0;
  const bound = handler => ({ fetch: input => {
    workerCalls += 1;
    return Promise.resolve(handler(new URL(input).pathname));
  } });
  const healthyEnv = {
    ...env,
    TVPI: bound(path => path.endsWith(".m3u8")
      ? new Response("#EXTM3U", {headers: {"X-Source":"relay"}})
      : new Response("#EXTM3U")),
    WEATHER: bound(() => response({ok:true, current:{ok:true,sources:["a","b"],warningsFresh:["a","b"]}, forecast:{ok:true},currentAgeMs:1000,entries:4})),
    AUTKA: bound(path => path === "/offers" ? response({count:12}) :
      path === "/sources" ? response({sources:[{id:"source",enabled:true}]}) : response({ok:true})),
    KANAREK: bound(() => response({ok:true})),
    FEEDSEEK: bound(() => response({status:"ok"})),
  };
  globalThis.fetch = input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/badge.svg")) return Promise.resolve(new Response("<svg><title>CI - passing</title></svg>"));
    if (url.pathname.endsWith("/model-feeds.json")) return Promise.resolve(response({feed_count:2,feeds:[{key:"one",entry_count:2},{key:"quiet",entry_count:0}]}));
    if (url.pathname.endsWith("/feedseek-search-index.json")) return Promise.resolve(response({generated_at:new Date().toISOString(),item_count:2,items:[]}));
    throw new Error(`Unexpected probe: ${url}`);
  };
  Object.defineProperty(globalThis, "caches", {configurable:true,value:{default:{
    match(key) { return Promise.resolve(cached.get(key.url)?.clone()); },
    put(key,value) { cached.set(key.url,value.clone()); return Promise.resolve(); },
  }}});
  const run = async (args, version = modern, methodHeader = "tools/call", targetEnv = healthyEnv) => {
    const req = new Request("https://status.example/mcp", {
      method:"POST",
      headers:{authorization:`Bearer ${token}`,"content-type":"application/json","mcp-protocol-version":version,
        "mcp-method":methodHeader,"mcp-name":"status"},
      body:JSON.stringify({jsonrpc:"2.0",id:2,method:"tools/call",params:{
        ...(version === modern ? {_meta:{"io.modelcontextprotocol/protocolVersion":version}} : {}),
        name:"status",arguments:args,
      }}),
    });
    const res = await entry.fetch(req,targetEnv,ctx);
    return res.json();
  };
  try {
    const summary = (await run({})).result;
    assert.equal(summary.structuredContent.overall,"ok");
    assert.deepEqual(Object.keys(summary.structuredContent.projects),["tvpi","feeds","weather","autka","kanarek"]);
    assert.deepEqual(Object.keys(summary.structuredContent.projects.feeds),["verdict","headline"]);
    const firstCalls = workerCalls;
    assert.deepEqual((await run({})).result,summary);
    assert.equal(workerCalls,firstCalls);
    assert.equal((await run({},modern,"ping")).error.code,-32020);
    assert.equal(workerCalls,firstCalls);
    const detail = (await run({detail:true})).result;
    assert.equal(detail.structuredContent.projects.feeds.itemCount,2);
    assert.equal(detail.structuredContent.projects.feeds.emptyCount,1);
    assert.equal(detail.structuredContent.projects.feeds.verdict,"ok");
    assert.equal(detail.structuredContent.projects.kanarek.deviceWidget,"not checked");
    assert.ok(workerCalls>firstCalls);
    assert.match(summary.structuredContent.projects.tvpi.headline, /relay 9\/9 ok; CI passing/);
    const signals = new Set();
    const spying = {...healthyEnv, TVPI: {fetch: (input, init) => {
      if (new URL(input).pathname.endsWith(".m3u8")) signals.add(init?.signal);
      return healthyEnv.TVPI.fetch(input);
    }}};
    await run({project:"tvpi",detail:true}, modern, "tools/call", spying);
    assert.equal(signals.size, 1, "all nine master probes share one deadline");
    assert.ok([...signals][0] instanceof AbortSignal);
    const hung = [];
    const started = [];
    const stalled = {...healthyEnv, TVPI: {fetch: input => {
      const path = new URL(input).pathname;
      if (!path.endsWith(".m3u8")) return healthyEnv.TVPI.fetch(input);
      started.push(path);
      if (started.length <= 4) return new Promise(resolve => hung.push(() => resolve(new Response("", {status:503}))));
      return Promise.resolve(new Response("#EXTM3U", {headers:{"X-Source":"relay"}}));
    }}};
    const sweep = run({project:"tvpi",detail:true,deep:true}, modern, "tools/call", stalled);
    for (let i = 0; i < 200 && started.length < 9; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(started.length, 9, "probes behind hung ones must start while those hang");
    hung.forEach(release => release());
    const partial = (await sweep).result.structuredContent.projects.tvpi;
    assert.match(partial.headline, /relay 5\/9 ok \(down: tvp1, tvp2, tvpinfo, tvpsport\)/);
    const oneDown = {...healthyEnv, TVPI: bound(path => path === "/tvpsport.m3u8"
      ? new Response("Relay unavailable.\n", {status:503})
      : path.endsWith(".m3u8") ? new Response("#EXTM3U", {headers:{"X-Source":"relay"}}) : new Response("#EXTM3U"))};
    const degraded = (await run({project:"tvpi"}, modern, "tools/call", oneDown)).result.structuredContent.projects.tvpi;
    assert.equal(degraded.verdict, "degraded");
    assert.match(degraded.headline, /relay 8\/9 ok \(down: tvpsport\)/);
    const legacy = (await run({},"2025-11-25")).result;
    assert.ok(!Object.hasOwn(legacy,"resultType"));
    assert.equal(legacy.structuredContent.overall,"ok");
  } finally {
    globalThis.fetch = originalFetch;
    if (cacheDescriptor) Object.defineProperty(globalThis,"caches",cacheDescriptor);
    else Reflect.deleteProperty(globalThis,"caches");
  }
});

test("dashboard is authenticated, app-only and does not probe on launch", async () => {
  const list = (await rpc("tools/list")).body.result.tools;
  const app = list.find(tool => tool.name === "status_dashboard_open");
  assert.deepEqual(app._meta.ui.visibility, ["app"]);
  assert.deepEqual(app._meta["openai/ui"].entrypoints, [{type:"global"}, {type:"thread"}]);
  const uri = app._meta.ui.resourceUri;
  const resource = (await rpc("resources/read", {uri})).body.result.contents[0];
  await exerciseDashboard(JSDOM, resource.text, { scope: "feeds", tool: "status", result: { checkedAt: "2026-12-08", overall: "ok", projects: { feeds: { verdict: "ok", headline: "Feedseek healthy" } } }, attachment: /"feeds":\{"verdict":"ok"\}/ });
  assert.deepEqual(resource._meta.ui.csp.connectDomains, []);
  assert.ok((await rpc("resources/list")).body.result.resources.some(item => item.uri === uri));
  assert.equal((await rpc("resources/read", {uri}, {auth:"wrong"})).status, 401);
  const originalFetch = globalThis.fetch;
  let probes = 0;
  try {
    globalThis.fetch = () => { probes++; return Promise.reject(new Error("Unexpected probe")); };
    assert.deepEqual((await rpc("tools/call", {name:app.name, arguments:{}})).body.result.structuredContent, {});
    assert.equal(probes, 0);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal((await rpc("tools/call", {name:app.name, arguments:{extra:true}})).body.error.code, -32602);
});

test("public discovery never reflects credentials or grants access to the sweep", async () => {
  const get = (path, method = "GET") => entry.fetch(new Request("https://status.example" + path, { method }), env, ctx);
  const catalog = await (await get("/.well-known/ai-catalog.json")).json();
  const path = new URL(catalog.entries[0].url).pathname;
  const response = await get(path + "?token=private");
  assert.match(response.headers.get("content-type"), /^application\/mcp-server-card\+json/);
  const card = await response.json();
  assert.ok(!JSON.stringify(card).includes("private"));
  assert.deepEqual(card, await (await get("/.well-known/mcp/server-card.json")).json());
  assert.equal(card.remotes[0].headers[0].isSecret, true);
  assert.deepEqual(card.remotes[0].supportedProtocolVersions, (await rpc("server/discover")).body.result.supportedVersions);
  assert.equal((await get(new URL(card.icons[0].src).pathname)).headers.get("content-type"), "image/png");
  const api = await (await get("/openapi.json")).json();
  assert.ok(card.description.length <= 100);
  const post = api.paths["/mcp"].post;
  assert.deepEqual(post.security, [{ bearerAuth: [] }]);
  assert.equal(post.requestBody.content["application/json"].schema.oneOf[1].maxItems, 16);
  assert.equal(post.responses[200].content["application/json"].schema.oneOf[1].type, "array");
  assert.equal((await get(path, "HEAD")).body, null);
  assert.equal((await get("/mcp", "POST")).status, 401);
  assert.equal((await get("/mcp")).status, 405);
  assert.equal((await get("/sitemap.xml")).status, 404);
});

test("?skills=0 hides the Skills extension; resources, app and skill tool stay", async () => {
  const query = "?skills=0";
  const discover = (await rpc("server/discover", {}, { query })).body.result;
  assert.ok(!("extensions" in discover.capabilities));
  assert.deepEqual(discover.capabilities.resources, {});
  const init = (await rpc("initialize", { protocolVersion: "2025-11-25" }, { version: "2025-11-25", query })).body.result;
  assert.ok(!("extensions" in init.capabilities));
  assert.equal((await rpc("skills/list", {}, { query })).body.error.code, -32601);
  assert.equal((await rpc("skills/get", { uri }, { query })).body.error.code, -32601);
  assert.ok((await rpc("resources/read", { uri }, { query })).body.result.contents.length);
  const tools = (await rpc("tools/list", {}, { query })).body.result.tools.map(tool => tool.name);
  assert.ok(tools.includes("status_skill"));
  const on = (await rpc("server/discover", {}, { query: "?skills=1" })).body.result;
  assert.deepEqual(on.capabilities.extensions, { "io.modelcontextprotocol/skills": {} });
});
