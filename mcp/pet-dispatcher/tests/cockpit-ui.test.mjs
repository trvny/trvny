import { Script } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { JSDOM, VirtualConsole } from "jsdom";
import { PET_COCKPIT_HTML } from "../control-plane/cockpit.ts";

async function until(predicate) {
  for (let i = 0; i < 50; i++) {
    if (predicate()) return;
    await setImmediate();
  }
  assert.ok(predicate(), "Expected UI state was not reached");
}

test("Pet cockpit uses SDK controls without changing MCP authority or task identity", async (t) => {
  const dom = new JSDOM(PET_COCKPIT_HTML, {
    url: "https://widget.invalid/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const hostWindow = dom.window;
  t.after(() => hostWindow.close());
  const document = hostWindow.document;
  const byId = id => document.getElementById(id);
  const target = "trvny/trvny";
  const taskId = "task-123";
  const requests = [];
  let pendingTarget = null;
  let pendingAttachment = null;
  const reply = (message, result) => hostWindow.queueMicrotask(() => hostWindow.dispatchEvent(new hostWindow.MessageEvent("message", {
    source: hostWindow, data: { jsonrpc: "2.0", id: message.id, result },
  })));
  hostWindow.matchMedia = () => ({ matches: true, addEventListener() { /* fixed viewport */ }, removeEventListener() { /* fixed viewport */ } });
  hostWindow.postMessage = message => {
    requests.push(message);
    if (message.method === "ui/initialize") {
      reply(message, { hostContext: { theme: "dark", displayMode: "fullscreen", safeAreaInsets: { top: 56 } } });
    } else if (message.method === "tools/call" && message.params.name === "pet_cockpit_open") {
      reply(message, { structuredContent: {
        body: { stale: false, repositories: [target], workspaces: ["workspace"], deviceId: "legion", activeSessions: 1, activeProcesses: 0 },
        tasks: [{ taskId, status: "running", result: { summary: "First task" } }, { taskId: `${taskId}4`, status: "completed" }],
      } });
    } else if (message.method === "ui/update-model-context") {
      if (message.params.structuredContent.taskId) pendingAttachment = message;
      else pendingTarget = message;
    } else if (message.method === "tools/call" && message.params.name === "pet_task_get") {
      reply(message, { structuredContent: { body: { taskId: message.params.arguments.taskId, status: "completed", result: { summary: "Done" } } } });
    }
  };
  assert.equal(document.querySelectorAll("script[src], link[href], img[src], iframe[src], source[src], source[srcset]").length, 0);
  for (const style of document.querySelectorAll("style")) assert.equal(/@import\b|url\s*\(|image-set\s*\(/i.test(style.textContent), false);
  assert.equal(document.scripts.length, 2);
  for (const script of document.scripts) new Script(script.textContent).runInContext(dom.getInternalVMContext());
  await until(() => document.querySelector(".target"));
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.equal(document.documentElement.style.getPropertyValue("--host-top"), "56px");
  assert.equal(byId("status").querySelector('[data-color="success"]').textContent, "Worker online");
  assert.equal(byId("load-sessions").disabled, true);
  assert.equal(byId("cancel-task").disabled, true);

  const targets = document.querySelectorAll(".target");
  assert.equal(targets[0].dataset.variant, "outline");
  targets[0].click();
  assert.ok(pendingTarget);
  assert.equal(pendingTarget.params.structuredContent.target, target);
  assert.equal(targets[1].disabled, true);
  targets[1].click();
  assert.equal(requests.filter(message => message.method === "ui/update-model-context").length, 1);
  reply(pendingTarget, {});
  await until(() => !byId("load-sessions").disabled);
  assert.equal(targets[0].getAttribute("aria-pressed"), "true");
  assert.equal(targets[1].getAttribute("aria-pressed"), "false");

  const tasks = document.querySelectorAll("#tasks .task");
  assert.equal(document.querySelectorAll("#tasks [data-color]").length, 2);
  tasks[0].click();
  await until(() => byId("task-result").textContent.includes("Done"));
  assert.match(tasks[0].getAttribute("aria-label"), /running/);
  assert.equal(tasks[0].getAttribute("aria-pressed"), "true");
  assert.equal(tasks[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId("task-status").querySelector('[data-color="success"]').textContent, "completed");
  assert.equal(byId("cancel-task").disabled, true);
  assert.equal(byId("attach-task").disabled, false);
  byId("attach-task").click();
  assert.ok(pendingAttachment);
  assert.deepEqual(JSON.parse(JSON.stringify(pendingAttachment.params.structuredContent)), { target, taskId, status: "completed", summary: "Done" });
  assert.equal(targets[1].disabled, true);
  targets[1].click();
  assert.equal(requests.filter(message => message.method === "ui/update-model-context").length, 2);
  reply(pendingAttachment, {});
  await until(() => !targets[1].disabled);
  assert.equal(byId("attach-task").disabled, true);
  assert.match(byId("attachment-status").textContent, /Attached/);
  assert.equal(requests.find(message => message.params?.name === "pet_task_get").params.arguments.taskId, taskId);
  assert.deepEqual(requests.filter(message => message.method === "tools/call").map(message => message.params.name), ["pet_cockpit_open", "pet_task_get"]);
});
