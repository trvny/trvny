import { PET_COCKPIT_HTML } from "../control-plane/cockpit.js";
import assert from "node:assert/strict";
import test from "node:test";
import { handleControlMcp, pollDelayMs, type ControlMcpOperations } from "../control-plane/mcp.js";

const TASK_ID = "11111111-1111-4111-8111-111111111111";

test("cockpit and conversational history read the same bounded canonical index", async () => {
  const limits: number[] = [];
  const tasks = [{ taskId: TASK_ID, deviceId: "test-device", status: "failed" as const, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:01:00.000Z", result: { status: "failed", summary: "Failure details", error: "executor stopped" } }];
  const operations = baseOperations({ recentTasks: (limit) => { limits.push(limit); return Promise.resolve(tasks); } });
  for (const name of ["pet_cockpit_open", "pet_recent_tasks"]) {
    const result = await rpc(operations, { jsonrpc: "2.0", id: 50, method: "tools/call", params: { name, arguments: name === "pet_recent_tasks" ? { limit: 3 } : {} } });
    assert.deepEqual((result.body?.result as { structuredContent: { tasks: unknown } }).structuredContent.tasks, tasks);
  }
  assert.deepEqual(limits, [20, 3]);
  const invalid = await rpc(operations, { jsonrpc: "2.0", id: 51, method: "tools/call", params: { name: "pet_recent_tasks", arguments: { limit: 21 } } });
  assert.ok(invalid.body?.error || (invalid.body?.result as { isError?: boolean })?.isError);
  assert.deepEqual(limits, [20, 3]);
});

test("pet_task_get waits for a finished task and passes timings through the output schema", async () => {
  let polls = 0;
  const timings = { queuedMs: 4_000, runMs: 1_500, totalMs: 5_500 };
  const operations = baseOperations({
    getTask: async () => {
      polls += 1;
      return polls < 3
        ? { status: 200, body: { taskId: TASK_ID, status: "running" } }
        : { status: 200, body: { taskId: TASK_ID, status: "completed", result: { status: "completed", summary: "done" }, timings } };
    },
  });
  await initialize(operations);
  const result = await rpc(operations, { jsonrpc: "2.0", id: 60, method: "tools/call", params: { name: "pet_task_get", arguments: { taskId: TASK_ID, waitSeconds: 5, debug: true } } });
  const call = result.body?.result as { isError?: boolean; structuredContent?: { body?: { status?: string; timings?: unknown } } };
  assert.notEqual(call.isError, true);
  assert.equal(call.structuredContent?.body?.status, "completed");
  assert.deepEqual(call.structuredContent?.body?.timings, timings);
  assert.ok(polls >= 3, "pet_task_get must keep waiting instead of answering on the first running state");
});

test("a task that finishes during the last sleep is still returned finished", async () => {
  let polls = 0;
  const operations = baseOperations({
    getTask: async () => {
      polls += 1;
      return polls < 2
        ? { status: 200, body: { taskId: TASK_ID, status: "running" } }
        : { status: 200, body: { taskId: TASK_ID, status: "completed", result: { status: "completed", summary: "done" } } };
    },
  });
  await initialize(operations);
  const result = await rpc(operations, { jsonrpc: "2.0", id: 64, method: "tools/call", params: { name: "pet_task_get", arguments: { taskId: TASK_ID, waitSeconds: 1 } } });
  const call = result.body?.result as { structuredContent?: { body?: { status?: string } } };
  assert.equal(call.structuredContent?.body?.status, "completed");
});

test("an unfinished task tells the agent to make one waiting call, not to poll", async () => {
  const operations = baseOperations({ getTask: async () => ({ status: 200, body: { taskId: TASK_ID, status: "running" } }) });
  await initialize(operations);
  const result = await rpc(operations, { jsonrpc: "2.0", id: 61, method: "tools/call", params: { name: "pet_task_get", arguments: { taskId: TASK_ID, waitSeconds: 0 } } });
  const text = ((result.body?.result as { content?: Array<{ text?: string }> }).content ?? [])[0]?.text ?? "";
  assert.match(text, /Not finished yet: call pet_task_get with this taskId/u);
});

test("direct-call facades wait long enough for one round trip; delegation keeps the short wait", async () => {
  const operations = baseOperations();
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 62, method: "tools/list", params: {} });
  const tools = (listed.body?.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { default?: number }> } }> }).tools;
  const wait = (name: string) => tools.find((tool) => tool.name === name)?.inputSchema.properties.waitSeconds?.default;
  for (const name of ["pet_direct", "pet_workspace_inspect", "pet_read_files", "pet_session_finish"]) assert.equal(wait(name), 40, name);
  assert.equal(wait("pet_task_get"), 30);
  assert.equal(wait("pet_delegate"), 20);
});

test("waiting polls back off so a 40 s call stays far below one Durable Object read per second", () => {
  let elapsed = 0;
  let polls = 0;
  while (elapsed < 40_000) { elapsed += pollDelayMs(polls); polls += 1; }
  assert.ok(polls <= 14, `${polls} polls for a 40 s wait`);
  assert.equal(pollDelayMs(0), 1_000);
  assert.equal(pollDelayMs(99), 5_000);
});

test("MCP tool metadata stays inside its context budget", async () => {
  const operations = baseOperations();
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 63, method: "tools/list", params: {} });
  const bytes = Buffer.byteLength(JSON.stringify((listed.body?.result as { tools: unknown }).tools), "utf8");
  // Every session pays for this payload in the agent's context. Raise the ceiling only on purpose.
  assert.ok(bytes <= TOOLS_LIST_BUDGET_BYTES, `tools/list is ${bytes} bytes, budget ${TOOLS_LIST_BUDGET_BYTES}`);
});

async function listedToolNames(operations: ControlMcpOperations): Promise<string[]> {
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 64, method: "tools/list", params: {} });
  return (listed.body?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
}

test("pet_host_fs is listed only to the owner route while the device advertises host.fs.read", async () => {
  const host = { hostCapabilities: async () => ["host.fs.read"], hostFs: async () => ({ status: 202, body: { taskId: TASK_ID, status: "queued" } }) };
  assert.ok((await listedToolNames(baseOperations({ route: "owner", ...host }))).includes("pet_host_fs"));
  assert.ok(!(await listedToolNames(baseOperations({ route: "connector", ...host }))).includes("pet_host_fs"), "connector route");
  assert.ok(!(await listedToolNames(baseOperations({ ...host }))).includes("pet_host_fs"), "unknown route");
  assert.ok(!(await listedToolNames(baseOperations({ route: "owner", ...host, hostCapabilities: async () => [] }))).includes("pet_host_fs"), "host mode off");
  assert.ok(!(await listedToolNames(baseOperations({ route: "owner", ...host, hostCapabilities: async () => { throw new Error("DO down"); } }))).includes("pet_host_fs"), "meta unreadable");
  const connectorCall = await rpc(baseOperations({ route: "connector", ...host }), {
    jsonrpc: "2.0", id: 70, method: "tools/call", params: { name: "pet_host_fs", arguments: { ops: [{ op: "stat", path: "C:\\x" }] } },
  });
  const result = connectorCall.body?.result as { isError?: boolean } | undefined;
  assert.ok(connectorCall.body?.error || result?.isError, "an unlisted tool cannot be called");
});

test("pet_host_fs forwards bounded ops, and pet_direct cannot carry a host call", async () => {
  const seen: unknown[] = [];
  const operations = baseOperations({
    route: "owner", hostCapabilities: async () => ["host.fs.read"],
    hostFs: async (call) => { seen.push(call); return { status: 202, body: { taskId: TASK_ID, status: "queued" } }; },
  });
  await initialize(operations);
  await rpc(operations, { jsonrpc: "2.0", id: 71, method: "tools/call", params: { name: "pet_host_fs", arguments: { ops: [{ op: "list", path: "C:\\work" }, { op: "read", path: "C:\\work\\a.txt", maxBytes: 100 }], waitSeconds: 0 } } });
  assert.deepEqual(seen, [{ ops: [{ op: "list", path: "C:\\work" }, { op: "read", path: "C:\\work\\a.txt", maxBytes: 100 }] }]);
  const tooMany = await rpc(operations, { jsonrpc: "2.0", id: 72, method: "tools/call", params: { name: "pet_host_fs", arguments: { ops: Array.from({ length: 17 }, () => ({ op: "stat", path: "C:\\a" })) } } });
  assert.ok(tooMany.body?.error || (tooMany.body?.result as { isError?: boolean })?.isError, "more than 16 ops is refused");
  let directCalls = 0;
  const viaDirect = baseOperations({ route: "owner", direct: async () => { directCalls += 1; return { status: 202, body: { taskId: TASK_ID, status: "queued" } }; } });
  await initialize(viaDirect);
  const refused = await rpc(viaDirect, { jsonrpc: "2.0", id: 73, method: "tools/call", params: { name: "pet_direct", arguments: { target: "trvny", tool: "host.fs", args: { ops: [] } } } });
  assert.ok(refused.body?.error || (refused.body?.result as { isError?: boolean })?.isError);
  assert.equal(directCalls, 0, "host.fs is not a pet_direct tool");
});

test("host mode adds a bounded amount to the tool list", async () => {
  const off = Buffer.byteLength(JSON.stringify(await listedToolNames(baseOperations({ route: "owner" }))), "utf8");
  const operations = baseOperations({ route: "owner", hostCapabilities: async () => ["host.fs.read"], hostFs: async () => ({ status: 202, body: {} }) });
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 65, method: "tools/list", params: {} });
  const bytes = Buffer.byteLength(JSON.stringify((listed.body?.result as { tools: unknown }).tools), "utf8");
  assert.ok(bytes <= TOOLS_LIST_BUDGET_BYTES + 2_500, `host mode on: ${bytes} bytes (+2.5 KB over the budget at most)`);
  assert.ok(off > 0);
});

const TOOLS_LIST_BUDGET_BYTES = 26_000; // 13.10.2026: 37.8 KB before the lean output schemas, 24.9 KB after (outputSchema 13.2 KB, inputSchema 7.0 KB, descriptions 1.7 KB)

function request(body: unknown): Request {
  return new Request("https://pet.example/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function rpc(operations: ControlMcpOperations, body: unknown) {
  const response = await handleControlMcp(request(body), operations);
  const text = await response.text();
  return { response, body: text ? JSON.parse(text) as Record<string, unknown> : undefined };
}

function baseOperations(overrides: Partial<ControlMcpOperations> = {}): ControlMcpOperations {
  return {
    recentTasks: () => Promise.resolve([]),
    meta: async () => ({ status: 200, body: {
      deviceId: "test-device", transport: "cloudflare-queues-http-pull", protocol: 1, updatedAt: "2026-09-15T23:00:00.000Z",
      repositories: ["trvny"], workspaces: ["dc"], directTools: ["fs.read"], localTools: [],
      activeSessions: 1, activeProcesses: 0, stale: false,
      sandbox: { supported: true, processGuard: "windows-job-object", networkDefault: "deny", isolationTier: "appcontainer-dacl" },
    } }),
    delegate: async () => ({ status: 202, body: { taskId: TASK_ID, status: "queued" } }),
    direct: async () => ({ status: 202, body: { taskId: TASK_ID, status: "queued" } }),
    getTask: async () => ({ status: 200, body: { taskId: TASK_ID, status: "running" } }),
    cancelTask: async () => ({ status: 200, body: { taskId: TASK_ID, status: "cancel_requested" } }),
    ...overrides,
  };
}

async function initialize(operations: ControlMcpOperations): Promise<void> {
  const result = await rpc(operations, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pet-test", version: "1" } },
  });
  assert.equal(result.response.status, 200);
  const info = (result.body?.result as { serverInfo?: { name?: string; title?: string; description?: string; icons?: Array<{ src?: string }> } })?.serverInfo;
  assert.equal(info?.name, "pet-dispatcher-control");
  assert.equal(info?.title, "Pet Dispatcher");
  assert.match(info?.description ?? "", /remote bridge/u);
  assert.equal(info?.icons?.[0]?.src, "https://pet-dispatcher-control.travny.workers.dev/icon.png");
}

test("remote MCP exposes the control-plane task surface", async () => {
  const operations = baseOperations();
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  assert.equal(listed.response.status, 200);
  const listedTools = ((listed.body?.result as { tools?: Array<{ name: string; outputSchema?: unknown }> })?.tools ?? []);
  assert.deepEqual(listedTools.map(({ name }) => name).sort(), [
    "pet_cockpit_open", "pet_delegate", "pet_direct", "pet_meta", "pet_read_files", "pet_recent_tasks", "pet_session_finish", "pet_task_cancel", "pet_task_get", "pet_workspace_inspect",
  ]);
  assert.ok(listedTools.every((tool) => tool.outputSchema));
  const meta = await rpc(operations, {
    jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pet_meta", arguments: {} },
  });
  const result = meta.body?.result as { structuredContent?: { body?: { deviceId?: string; repositories?: string[]; workspaces?: string[]; activeSessions?: number; sandbox?: { processGuard?: string } } } };
  assert.equal(result.structuredContent?.body?.deviceId, "test-device");
  assert.deepEqual(result.structuredContent?.body?.repositories, ["trvny"]);
  assert.deepEqual(result.structuredContent?.body?.workspaces, ["dc"]);
  assert.equal(result.structuredContent?.body?.activeSessions, 1);
  assert.equal(result.structuredContent?.body?.sandbox?.processGuard, "windows-job-object");
});

test("remote MCP delegates through the existing assistant guard shape", async () => {
  let delegated: unknown;
  let key: string | undefined;
  const operations = baseOperations({
    delegate: async (task, idempotencyKey) => {
      delegated = task; key = idempotencyKey;
      return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
    },
  });
  const result = await rpc(operations, {
    jsonrpc: "2.0", id: 4, method: "tools/call", params: {
      name: "pet_delegate",
      arguments: { repo: "trvny", goal: "inspect status", profile: "inspect", idempotencyKey: "delegate-once", waitSeconds: 0 },
    },
  });
  assert.equal(result.response.status, 200);
  assert.match(key ?? "", /^mcp:delegate:[0-9a-f]{64}$/u);
  assert.equal(key?.includes("delegate-once"), false);
  assert.deepEqual(delegated, {
    repo: "trvny", baseRef: "main", goal: "inspect status", executor: "openrouter",
    profile: "inspect", capabilities: [], network: { mode: "none" }, timeoutMinutes: 20,
  });
});

test("remote MCP can delegate concrete work to the paid DeepSeek executor", async () => {
  let delegated: unknown;
  const operations = baseOperations({
    delegate: async (task) => {
      delegated = task;
      return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
    },
  });
  const result = await rpc(operations, {
    jsonrpc: "2.0", id: 41, method: "tools/call", params: {
      name: "pet_delegate",
      arguments: {
        repo: "trvny",
        goal: "implement and validate the requested change",
        executor: "deepseek",
        profile: "code",
        waitSeconds: 0,
      },
    },
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(delegated, {
    repo: "trvny",
    baseRef: "main",
    goal: "implement and validate the requested change",
    executor: "deepseek",
    profile: "code",
    capabilities: [],
    network: { mode: "none" },
    timeoutMinutes: 20,
  });
});

test("remote MCP exposes compact target/tool/args direct calls", async () => {
  const operations = baseOperations();
  await initialize(operations);
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} });
  const tool = ((listed.body?.result as { tools?: Array<{ name: string; inputSchema?: Record<string, unknown> }> })?.tools ?? [])
    .find((item) => item.name === "pet_direct");
  const schemaText = JSON.stringify(tool?.inputSchema ?? {});
  assert.ok(schemaText.length < 5_000, `pet_direct schema is too large: ${schemaText.length}`);
  assert.doesNotMatch(schemaText, /"call"|oneOf|anyOf/u);

  let direct: unknown;
  const result = await rpc(baseOperations({ direct: async (value) => {
    direct = value;
    return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
  } }), {
    jsonrpc: "2.0", id: 6, method: "tools/call", params: {
      name: "pet_direct", arguments: { target: "trvny", tool: "fs.read", args: { path: "README.md" }, waitSeconds: 0 },
    },
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(direct, { repo: "trvny", baseRef: "main", call: { tool: "fs.read", path: "README.md" } });
});

test("remote MCP accepts cached legacy pet_direct arguments", async () => {
  let direct: unknown;
  const result = await rpc(baseOperations({ direct: async (value) => {
    direct = value;
    return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
  } }), {
    jsonrpc: "2.0", id: 61, method: "tools/call", params: {
      name: "pet_direct",
      arguments: { repo: "trvny", baseRef: "main", call: { tool: "fs.read", path: "README.md" }, waitSeconds: 0 },
    },
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(direct, { repo: "trvny", baseRef: "main", call: { tool: "fs.read", path: "README.md" } });
});

test("remote MCP auto-opens state-changing tools unless disabled", async () => {
  let direct: unknown;
  const result = await rpc(baseOperations({ direct: async (value) => {
    direct = value;
    return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
  } }), {
    jsonrpc: "2.0", id: 7, method: "tools/call", params: {
      name: "pet_direct",
      arguments: { target: "trvny", tool: "fs.write", args: { path: "note.txt", content: "hello\n" }, waitSeconds: 0 },
    },
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(direct, {
    repo: "trvny", baseRef: "main",
    call: { tool: "fs.write", path: "note.txt", content: "hello\n", autoSession: true },
  });
});

test("remote MCP waits briefly for a terminal task result", async () => {
  let polls = 0;
  const operations = baseOperations({ getTask: async () => {
    polls += 1;
    return { status: 200, body: { taskId: TASK_ID, status: "completed", result: { status: "completed", summary: "done" } } };
  } });
  const result = await rpc(operations, {
    jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "pet_delegate", arguments: { repo: "trvny", goal: "inspect", waitSeconds: 1 } },
  });
  assert.equal(result.response.status, 200);
  assert.equal(polls, 1);
  const call = result.body?.result as { structuredContent?: { body?: { status?: string } } };
  assert.equal(call.structuredContent?.body?.status, "completed");
});

test("completed MCP tasks keep payload only in structured content", async () => {
  const marker = "payload-only-in-structured-content";
  const operations = baseOperations({ getTask: async () => ({
    status: 200,
    body: {
      taskId: TASK_ID, status: "completed", deviceId: "test-device",
      createdAt: "2026-09-15T23:00:00.000Z", updatedAt: "2026-09-15T23:00:01.000Z", heartbeatAt: "2026-09-15T23:00:01.000Z",
      cancelRequested: false,
      result: { status: "completed", summary: "done", data: { marker } },
    },
  }) });
  const compact = await rpc(operations, {
    jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "pet_task_get", arguments: { taskId: TASK_ID } },
  });
  const result = compact.body?.result as {
    content?: Array<{ text?: string }>;
    structuredContent?: { body?: Record<string, unknown> };
  };
  assert.equal(result.structuredContent?.body?.status, "completed");
  assert.equal("createdAt" in (result.structuredContent?.body ?? {}), false);
  assert.equal("heartbeatAt" in (result.structuredContent?.body ?? {}), false);
  assert.equal(result.content?.[0]?.text, "done");
  assert.equal(JSON.stringify(result.content).includes(marker), false);
  assert.equal(JSON.stringify(result.structuredContent).includes(marker), true);

  const debug = await rpc(operations, {
    jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "pet_task_get", arguments: { taskId: TASK_ID, debug: true } },
  });
  const debugBody = (debug.body?.result as { structuredContent?: { body?: Record<string, unknown> } })?.structuredContent?.body;
  assert.equal(debugBody?.createdAt, "2026-09-15T23:00:00.000Z");
});


test("focused MCP facades preserve the direct task contract and metadata", async () => {
  const directCalls: unknown[] = [];
  const operations = baseOperations({ direct: async (value) => {
    directCalls.push(value);
    return { status: 202, body: { taskId: TASK_ID, status: "queued" } };
  } });
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 20, method: "tools/list", params: {} });
  const tools = ((listed.body?.result as {
    tools?: Array<{ name: string; description?: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>;
  })?.tools ?? []);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const name of ["pet_workspace_inspect", "pet_read_files", "pet_session_finish"]) {
    assert.match(byName.get(name)?.description ?? "", /^Use this when/u);
  }
  assert.equal(byName.get("pet_workspace_inspect")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("pet_read_files")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("pet_session_finish")?.annotations?.readOnlyHint, false);
  assert.equal(byName.get("pet_session_finish")?.annotations?.destructiveHint, false);

  await rpc(operations, {
    jsonrpc: "2.0", id: 21, method: "tools/call", params: {
      name: "pet_workspace_inspect",
      arguments: { target: "trvny", query: "Pet Dispatcher", waitSeconds: 0 },
    },
  });
  await rpc(operations, {
    jsonrpc: "2.0", id: 22, method: "tools/call", params: {
      name: "pet_read_files",
      arguments: { target: "trvny", paths: ["README.md", "AGENTS.md"], waitSeconds: 0 },
    },
  });
  await rpc(operations, {
    jsonrpc: "2.0", id: 23, method: "tools/call", params: {
      name: "pet_session_finish",
      arguments: { target: "trvny", sessionId: TASK_ID, message: "finish work", waitSeconds: 0 },
    },
  });

  assert.deepEqual(directCalls, [
    {
      repo: "trvny", baseRef: "main",
      call: {
        tool: "workspace.inspect", path: ".", query: "Pet Dispatcher", include: ["tree", "git"],
        depth: 2, maxEntries: 120, maxDepth: 6, maxFileBytes: 131_072, maxFiles: 250,
        maxMatches: 25, maxSearchBytes: 16_384, maxTreeBytes: 16_384, maxCommits: 3, maxGitPaths: 10,
      },
    },
    {
      repo: "trvny", baseRef: "main",
      call: { tool: "fs.readMany", paths: ["README.md", "AGENTS.md"] },
    },
    {
      repo: "trvny", baseRef: "main",
      call: { tool: "session.finish", sessionId: TASK_ID, message: "finish work" },
    },
  ]);
});


test("cockpit exposes a versioned app-only MCP App with global and thread entrypoints", async () => {
  const operations = baseOperations();
  const listed = await rpc(operations, { jsonrpc: "2.0", id: 30, method: "tools/list", params: {} });
  const cockpit = ((listed.body?.result as {
    tools?: Array<{ name: string; _meta?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }>;
  })?.tools ?? []).find((tool) => tool.name === "pet_cockpit_open");
  assert.ok(cockpit);
  assert.equal(cockpit.annotations?.readOnlyHint, true);
  const meta = cockpit._meta as {
    ui?: { resourceUri?: string; visibility?: string[] };
    "openai/ui"?: { entrypoints?: Array<{ type?: string }> };
  } | undefined;
  assert.equal(meta?.ui?.resourceUri, "ui://pet-dispatcher/cockpit/v1");
  assert.deepEqual(meta?.ui?.visibility, ["app"]);
  assert.deepEqual(meta?.["openai/ui"]?.entrypoints?.map(({ type }) => type), ["global", "thread"]);

  const resources = await rpc(operations, { jsonrpc: "2.0", id: 31, method: "resources/list", params: {} });
  const resource = ((resources.body?.result as {
    resources?: Array<{ uri?: string; title?: string; mimeType?: string }>;
  })?.resources ?? []).find(({ uri }) => uri === "ui://pet-dispatcher/cockpit/v1");
  assert.equal(resource?.title, "Pet Dispatcher Cockpit");
  assert.equal(resource?.mimeType, "text/html;profile=mcp-app");

  const read = await rpc(operations, {
    jsonrpc: "2.0", id: 32, method: "resources/read",
    params: { uri: "ui://pet-dispatcher/cockpit/v1" },
  });
  const html = ((read.body?.result as {
    contents?: Array<{ text?: string; mimeType?: string; _meta?: Record<string, unknown> }>;
  })?.contents ?? [])[0];
  assert.equal(html?.mimeType, "text/html;profile=mcp-app");
  assert.match(html?.text ?? "", /tools\/call/u);
  assert.match(html?.text ?? "", /pet_meta/u);
  assert.match(html?.text ?? "", /ui\/update-model-context/u);
  assert.match(html?.text ?? "", /ui\/initialize/u);
  assert.match(html?.text ?? "", /ui\/notifications\/initialized/u);
  assert.match(html?.text ?? "", /result\.isError/u);
  assert.match(html?.text ?? "", /setTimeout/u);
  assert.equal(html?.text, PET_COCKPIT_HTML); // Same HTML executed by cockpit-ui.test.mjs.

  const metaTool = ((listed.body?.result as {
    tools?: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }>;
  })?.tools ?? []).find((tool) => tool.name === "pet_meta");
  assert.deepEqual(metaTool?._meta?.ui?.visibility, ["model", "app"]);
  for (const name of ["pet_task_get", "pet_task_cancel", "pet_direct", "pet_session_finish"]) {
    const tool = ((listed.body?.result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools).find((item) => item.name === name);
    assert.deepEqual(tool?._meta?.ui?.visibility, ["model", "app"]);
  }

  const opened = await rpc(operations, {
    jsonrpc: "2.0", id: 33, method: "tools/call",
    params: { name: "pet_cockpit_open", arguments: {} },
  });
  assert.deepEqual(opened.body?.result, {
    content: [{ type: "text", text: "Pet Dispatcher request completed." }],
    structuredContent: {
      tasks: [],
      httpStatus: 200,
      body: {
        deviceId: "test-device",
        transport: "cloudflare-queues-http-pull",
        protocol: 1,
        updatedAt: "2026-09-15T23:00:00.000Z",
        repositories: ["trvny"],
        workspaces: ["dc"],
        directTools: ["fs.read"],
        localTools: [],
        activeSessions: 1,
        activeProcesses: 0,
        stale: false,
        sandbox: {
          supported: true,
          processGuard: "windows-job-object",
          networkDefault: "deny",
          isolationTier: "appcontainer-dacl",
        },
      },
    },
    isError: false,
  });
});
