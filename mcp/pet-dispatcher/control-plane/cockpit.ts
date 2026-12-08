import { UI_CSS, UI_JS } from "../.cache/cockpit-ui.js";

export const PET_COCKPIT_URI = "ui://pet-dispatcher/cockpit/v1";

export const PET_COCKPIT_HTML = String.raw`
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
${UI_CSS}
</style>
<style>
  :root { color-scheme: light dark; font-family: var(--font-sans, system-ui), sans-serif; --gutter: 18px; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  [hidden] { display: none !important; }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: transparent; color: var(--color-text, CanvasText);
    padding: var(--gutter);
    padding-top: calc(var(--gutter) + max(env(safe-area-inset-top, 0px), var(--host-top, 0px), var(--host-toolbar, 0px)));
    padding-right: calc(var(--gutter) + max(env(safe-area-inset-right, 0px), var(--host-right, 0px)));
    padding-bottom: calc(var(--gutter) + max(env(safe-area-inset-bottom, 0px), var(--host-bottom, 0px)));
    padding-left: calc(var(--gutter) + max(env(safe-area-inset-left, 0px), var(--host-left, 0px)));
  }
  main { max-width: 900px; margin: 0 auto; display: grid; gap: 14px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
  .muted { color: var(--color-text-secondary, CanvasText); font-size: 13px; overflow-wrap: anywhere; }
  .card { min-width: 0; border: 1px solid var(--color-border-primary-outline, GrayText); border-radius: 14px; padding: 14px; background: var(--color-background-primary-surface, Canvas); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%, 140px),1fr)); gap: 10px; }
  .stat { min-height: 80px; }
  .label { font-size: 12px; opacity: .65; margin-bottom: 6px; }
  .value { font-size: 18px; font-weight: 650; overflow-wrap: anywhere; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  button:not([data-variant]) { min-height: 44px; font: inherit; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); background: ButtonFace; color: ButtonText; border-radius: 10px; padding: 8px 11px; cursor: pointer; }
  button:not([data-variant]):hover:enabled { filter: brightness(.96); }
  .target { max-width: 100%; min-width: 0; min-height: 44px; height: auto; font-size: 13px; white-space: normal; overflow-wrap: anywhere; }
  .target span { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .target[aria-pressed="true"] { outline: 2px solid var(--color-ring, Highlight); outline-offset: 1px; }
  .status { display: inline-flex; gap: 7px; align-items: center; font-weight: 650; }
  .error { color: #c43b3b; white-space: pre-wrap; }
  code { font-size: .92em; }
  input { font: inherit; color: CanvasText; background: Canvas; padding: 9px; border: 1px solid GrayText; border-radius: 8px; max-width: 100%; }
  h2 { font-size: 16px; margin: 0 0 12px; }
  .task { display: block; width: 100%; text-align: left; margin: 6px 0; overflow-wrap: anywhere; }
  .task[aria-pressed="true"] { outline: 2px solid var(--color-ring, Highlight); }
  .task-row { display: grid; grid-template-columns: auto minmax(0,1fr); align-items: center; gap: 8px; }
  .task-id, .task-summary { display: block; overflow-wrap: anywhere; }
  #task-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  #tasks .task { min-width: 0; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; max-height: 320px; overflow: auto; }
  .split { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 14px; }
  button:disabled { opacity: .5; cursor: default; }
  @media(max-width:600px) {
    :root { --gutter: 12px; }
    :root[data-display-mode="fullscreen"] { --host-toolbar: 48px; }
    .split { grid-template-columns: 1fr; }
    header { flex-wrap: wrap; }
  }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>Pet Dispatcher</h1>
      <div class="muted">Confined work on the paired machine</div>
    </div>
    <button id="refresh" type="button" disabled>Refresh</button>
  </header>

  <section class="card">
    <div id="status" class="status" role="status">Loading...</div>
    <div id="updated" class="muted"></div>
  </section>

  <section class="grid">
    <div class="card stat"><div class="label">Device</div><div class="value" id="device">-</div></div>
    <div class="card stat"><div class="label">Active sessions</div><div class="value" id="sessions">-</div></div>
    <div class="card stat"><div class="label">Active processes</div><div class="value" id="processes">-</div></div>
    <div class="card stat"><div class="label">Isolation</div><div class="value" id="isolation">-</div></div>
  </section>

  <section class="card">
    <div class="label">Targets</div>
    <div id="targets" class="row"><span class="muted">No targets loaded.</span></div>
    <div id="selection" class="muted" style="margin-top:8px"></div>
  </section>

  <section class="card">
    <div class="label">Sandbox</div>
    <div class="muted" id="sandbox">-</div>
  </section>

  <section class="split">
    <div class="card"><h2>Recent tasks</h2><div id="tasks" class="muted">Loading tasks...</div></div>
    <div class="card"><h2>Task result</h2><div id="task-status" class="muted" role="status">Select a task.</div><pre id="task-result"></pre>
      <div class="row"><button id="attach-task" type="button" disabled>Attach task to chat</button><button id="cancel-task" type="button" disabled>Request cancellation</button></div>
      <p id="attachment-status" class="muted" role="status"></p>
    </div>
  </section>
  <section class="card"><h2>Sessions</h2>
    <div class="row"><button id="load-sessions" type="button" disabled>Load selected target sessions</button><span id="session-status" class="muted">Select a target.</span></div>
    <div id="session-list"></div>
    <form id="finish-form" hidden><p id="finish-info" class="muted"></p>
      <label>Commit message <input id="finish-message" required maxlength="500" placeholder="Describe the finished work"></label>
      <p class="muted">Finish stages changes, commits or exports them when applicable, and closes this session.</p>
      <button id="finish-session" type="submit">Finish selected session</button>
    </form>
  </section>
  <div id="error" class="error" role="alert"></div>
</main>
<script>${UI_JS}</script>
<script>
(function () {
  var pending = new Map();
  var nextId = 1;
  var selectedTarget = null;
  var initialized = false;
  var hasSnapshot = false;
  var stale = true;
  var selectedTask = null;
  var selectedTaskSnapshot = null;
  var lastAttachment = null;
  var selectedSession = null;
  var sessionGeneration = 0;
  var taskGeneration = 0;
  var actionBusy = false;
  var interactiveReady = false;
  var sessionsLoading = false;
  var currentTargets = null;
  var recentTasks = [];
  var hostContext = {};

  function request(method, params, timeoutMs) {
    var id = nextId++;
    var timeout = typeof timeoutMs === "number" ? timeoutMs : 10000;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error(method + " timed out"));
      }, timeout);
      pending.set(id, {
        resolve: function (value) { clearTimeout(timer); resolve(value); },
        reject: function (error) { clearTimeout(timer); reject(error); }
      });
      window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params }, "*");
    });
  }

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params }, "*");
  }

  function text(id, value) {
    document.getElementById(id).textContent = value == null ? "-" : String(value);
  }

  function metaBody(result) {
    return result && result.structuredContent && result.structuredContent.body
      ? result.structuredContent.body
      : null;
  }

  function resultErrorText(result) {
    if (!result || !Array.isArray(result.content)) return "Pet Dispatcher tool failed.";
    var lines = result.content
      .filter(function (item) { return item && item.type === "text" && typeof item.text === "string"; })
      .map(function (item) { return item.text; });
    return lines.length ? lines.join("\n") : "Pet Dispatcher tool failed.";
  }

  function handleToolResult(result) {
    if (result && result.isError === true) {
      text("error", "Snapshot not updated. " + resultErrorText(result));
      return false;
    }
    var body = metaBody(result);
    if (!body) {
      text("error", "Snapshot not updated. Pet Dispatcher returned no status data.");
      return false;
    }
    render(result);
    hasSnapshot = true;
    text("error", "");
    return true;
  }

  function renderTargets() {
    window.petUI.targets(document.getElementById("targets"), currentTargets, selectedTarget, !interactiveReady, selectTarget);
  }

  function applyHostContext(change) {
    Object.assign(hostContext, change || {});
    var legacy = window.openai || {};
    var root = document.documentElement;
    var insets = hostContext.safeAreaInsets || (legacy.safeArea && legacy.safeArea.insets) || {};
    ["top", "right", "bottom", "left"].forEach(function (edge) {
      root.style.setProperty("--host-" + edge, (Number.isFinite(insets[edge]) ? Math.max(0, insets[edge]) : 0) + "px");
    });
    var theme = hostContext.theme || legacy.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
    root.dataset.displayMode = hostContext.displayMode || legacy.displayMode || "unknown";
  }

  function setInteractive(value) {
    interactiveReady = value;
    document.getElementById("refresh").disabled = !value;
    renderTargets();
    syncSessionControls();
  }

  function attachmentPayload() {
    if (!selectedTaskSnapshot) return null;
    return { ...(selectedTarget ? { target: selectedTarget } : {}), ...selectedTaskSnapshot };
  }

  function syncAttachment() {
    var payload = attachmentPayload();
    document.getElementById("attach-task").disabled = !interactiveReady || actionBusy || !payload || JSON.stringify(payload) === lastAttachment;
  }

  function syncSessionControls() {
    syncAttachment();
    document.getElementById("load-sessions").disabled = !interactiveReady || !selectedTarget || stale || actionBusy || sessionsLoading;
    document.getElementById("finish-session").disabled = !interactiveReady || stale || actionBusy || !selectedSession || selectedSession.finishable !== true;
  }

  function render(result) {
    var body = metaBody(result);
    if (!body) return;
    stale = body.stale;
    syncSessionControls();
    if (stale) text("session-status", "Worker offline or stale; session inventory is unavailable.");
    if (result.structuredContent && Array.isArray(result.structuredContent.tasks)) renderTasks(result.structuredContent.tasks);
    window.petUI.status(document.getElementById("status"), body.stale ? "Worker metadata is stale" : "Worker online", body.stale ? "warning" : "success");
    text("updated", body.updatedAt ? "Last update: " + body.updatedAt : "No heartbeat timestamp");
    text("device", body.deviceId);
    text("sessions", body.activeSessions);
    text("processes", body.activeProcesses);
    text("isolation", body.sandbox && body.sandbox.isolationTier ? body.sandbox.isolationTier : "unknown");
    text("sandbox", body.sandbox
      ? "process guard: " + body.sandbox.processGuard + " | network: " + body.sandbox.networkDefault
      : "unknown");

    currentTargets = Array.from(new Set([]
      .concat(Array.isArray(body.repositories) ? body.repositories : [])
      .concat(Array.isArray(body.workspaces) ? body.workspaces : [])));
    renderTargets();
  }

  async function selectTarget(target) {
    if (!initialized || !interactiveReady || target === selectedTarget) return;
    setInteractive(false);
    text("selection", "Syncing target: " + target + "...");
    try {
      await request("ui/update-model-context", {
        content: [{ type: "text", text: "Selected Pet Dispatcher target: " + target + "." }],
        structuredContent: { target: target }
      });
      selectedTarget = target;
      lastAttachment = null;
      text("attachment-status", "");
      sessionGeneration++;
      selectedSession = null;
      document.getElementById("session-list").textContent = "";
      document.getElementById("finish-form").hidden = true;
      syncSessionControls();
      text("session-status", stale ? "Worker offline or stale; session inventory is unavailable." : "Load sessions for " + target + ".");
      text("selection", "Selected target: " + target);
      renderTargets();
    } catch (error) {
      text("selection", selectedTarget ? "Selected target: " + selectedTarget : "No target selected.");
      text("error", "Target selection was not changed: " + String(error));
    } finally {
      setInteractive(true);
    }
  }

  async function refresh() {
    if (!initialized) return;
    var button = document.getElementById("refresh");
    button.disabled = true;
    try {
      // pet_meta remains the focused conversational status tool.
      var result = await request("tools/call", { name: "pet_cockpit_open", arguments: {} });
      handleToolResult(result);
      if (selectedTask) await showTask(selectedTask);
    } catch (error) {
      text("error", "Snapshot not updated. Refresh failed: " + String(error));
    } finally {
      button.disabled = false;
    }
  }

  async function call(name, args) {
    var result = await request("tools/call", { name: name, arguments: args }, 60000);
    if (!result || (result.isError && !(result.structuredContent && result.structuredContent.body && result.structuredContent.body.taskId))) throw new Error(resultErrorText(result));
    var structured = result.structuredContent;
    if (!structured) throw new Error("No structured result returned.");
    if (typeof structured.httpStatus === "number" && (structured.httpStatus < 200 || structured.httpStatus >= 300) && !(structured.body && structured.body.taskId)) throw new Error("Tool returned HTTP " + structured.httpStatus);
    return structured.body || structured;
  }

  function renderTasks(tasks) {
    recentTasks = tasks;
    window.petUI.tasks(document.getElementById("tasks"), tasks, selectedTask, function (taskId) {
      showTask(taskId).catch(report);
    });
  }

  function taskState(status, label) {
    window.petUI.taskState(document.getElementById("task-status"), status, label);
  }

  function report(error) { text("error", String(error)); }

  async function showTask(taskId) {
    var generation = ++taskGeneration;
    selectedTask = taskId;
    selectedTaskSnapshot = null;
    syncAttachment();
    text("attachment-status", "");
    renderTasks(recentTasks);
    document.getElementById("cancel-task").disabled = true;
    taskState(null, "Loading " + taskId + "...");
    text("task-result", "");
    var task;
    try {
      task = await call("pet_task_get", { taskId: taskId, debug: true });
    } catch (error) {
      if (generation !== taskGeneration) return;
      taskState(null, "Failed to load " + taskId + ".");
      report(error);
      return;
    }
    if (generation !== taskGeneration) return;
    selectedTaskSnapshot = { taskId: taskId, status: task.status };
    syncAttachment();
    taskState(task.status, taskId);
    text("task-result", task.result ? JSON.stringify(task.result, null, 2) : "No result yet. Refresh to check progress.");
    document.getElementById("cancel-task").disabled = actionBusy || !["queued", "leased", "running"].includes(task.status);
  }

  async function resolveQueued(task, generation) {
    // Poll only the already accepted task. Never replay a session operation.
    for (var attempt = 0; attempt < 15 && ["queued", "leased", "running"].includes(task.status); attempt++) {
      await new Promise(function (resolve) { setTimeout(resolve, 2000); });
      if (generation !== sessionGeneration) return null;
      task = await call("pet_task_get", { taskId: task.taskId, debug: true });
    }
    return task;
  }

  async function loadSessions() {
    if (!interactiveReady || !selectedTarget || stale || actionBusy || sessionsLoading) return;
    sessionsLoading = true;
    var generation = ++sessionGeneration;
    selectedSession = null;
    document.getElementById("finish-form").hidden = true;
    document.getElementById("session-list").textContent = "";
    syncSessionControls();
    text("session-status", "Loading sessions...");
    try {
      var task = await call("pet_direct", { target: selectedTarget, tool: "session.list", args: {}, waitSeconds: 0, debug: true });
      task = await resolveQueued(task, generation);
      if (!task || generation !== sessionGeneration) return;
      if (task.status !== "completed" || !task.result || !task.result.data || !Array.isArray(task.result.data.sessions)) {
        throw new Error("Session inventory unavailable. Task " + task.taskId + ": " + task.status + ". Check Recent tasks.");
      }
      var sessions = task.result.data.sessions.filter(function (session) { return session.alias === selectedTarget || session.repo === selectedTarget; });
      text("session-status", sessions.length + " session(s) for " + selectedTarget + (sessions.length > 100 ? " · showing first 100" : ""));
      sessions.slice(0, 100).forEach(function (session) {
        var button = document.createElement("button");
        button.className = "task"; button.type = "button";
        button.textContent = session.id + " · " + (session.writable ? "writable" : "read only") + " · expires " + session.expiresAt + (session.finishable === true ? "" : " · finish unavailable");
        button.disabled = session.finishable !== true;
        button.onclick = function () {
          if (!interactiveReady || stale || actionBusy || session.finishable !== true) return;
          selectedSession = session;
          text("finish-info", "Selected session: " + session.id);
          document.getElementById("finish-form").hidden = false;
          document.getElementById("finish-message").value = "";
          syncSessionControls();
        };
        document.getElementById("session-list").appendChild(button);
      });
    } catch (error) { report(error); text("session-status", "Session inventory not updated."); }
    finally { sessionsLoading = false; syncSessionControls(); }
  }

  document.getElementById("load-sessions").onclick = loadSessions;
  document.getElementById("attach-task").onclick = async function () {
    var payload = attachmentPayload();
    var key = payload && JSON.stringify(payload);
    if (!interactiveReady || actionBusy || !payload || key === lastAttachment) return;
    setInteractive(false);
    var generation = taskGeneration;
    text("attachment-status", "Attaching...");
    try {
      await request("ui/update-model-context", {
        content: [
          ...(payload.target ? [{ type: "text", text: "Selected Pet Dispatcher target: " + payload.target + "." }] : []),
          { type: "text", text: "Selected Pet task: " + payload.taskId + " (status at last load: " + payload.status + "). The selected workspace is separate from task identity.",
            _meta: { "openai/title": "Pet task", "openai/group": { title: "Pet Dispatcher" } } }
        ],
        structuredContent: payload
      });
      lastAttachment = key;
      if (generation === taskGeneration) text("attachment-status", "Attached to chat.");
    } catch (error) {
      if (error && error.message === "ui/update-model-context timed out") {
        if (generation === taskGeneration) text("attachment-status", "Attachment status unknown. Check chat before retrying.");
      } else if (generation === taskGeneration) text("attachment-status", "Attachment failed: " + String(error));
    } finally { setInteractive(true); }
  };
  document.getElementById("cancel-task").onclick = async function () {
    if (!selectedTask || actionBusy) return;
    actionBusy = true; this.disabled = true; syncAttachment();
    var taskId = selectedTask;
    var cancellationError = null;
    try { await call("pet_task_cancel", { taskId: taskId }); if (selectedTask === taskId) await showTask(taskId); }
    catch (error) { cancellationError = error; }
    finally { actionBusy = false; await refresh(); if (cancellationError) report(cancellationError); }
  };
  document.getElementById("finish-form").onsubmit = async function (event) {
    event.preventDefault();
    var message = document.getElementById("finish-message").value.trim();
    if (!interactiveReady || !selectedSession || selectedSession.finishable !== true || !message || stale || actionBusy) return;
    actionBusy = true;
    document.getElementById("finish-session").disabled = true;
    document.getElementById("load-sessions").disabled = true;
    setInteractive(false);
    var generation = ++sessionGeneration;
    var actionNotice = null;
    try {
      var task;
      try {
        task = await call("pet_session_finish", { target: selectedTarget, sessionId: selectedSession.id, message: message, idempotencyKey: crypto.randomUUID(), waitSeconds: 0, debug: true });
      } catch (error) {
        // An uncertain transport response must not enable an automatic retry.
        selectedSession = null;
        document.getElementById("finish-form").hidden = true;
        actionNotice = "Finish response unavailable: " + error + ". Refresh tasks and sessions before deciding on another action.";
        return;
      }
      text("session-status", "Finish task: " + task.taskId + " · " + task.status + ". Check Recent tasks for the result.");
      selectedSession = null;
      document.getElementById("finish-form").hidden = true;
      document.getElementById("session-list").textContent = "";
      try {
        await showTask(task.taskId);
        await resolveQueued(task, generation);
      } catch (error) {
        actionNotice = "Finish submitted as task " + task.taskId + ", but progress is unavailable: " + error + ". Refresh tasks and sessions.";
      }
    } finally { actionBusy = false; setInteractive(true); await refresh(); if (actionNotice) report(actionNotice); }
  };

  async function initialize() {
    try {
      if (!window.petUI) throw new Error("UI bundle unavailable");
      setInteractive(false);
      applyHostContext();
      var init = await request("ui/initialize", {
        protocolVersion: "2026-01-26",
        appInfo: { name: "Pet Dispatcher Cockpit", version: "1.0.0" },
        appCapabilities: {}
      });
      applyHostContext(init && init.hostContext);
      notify("ui/notifications/initialized", {});
      initialized = true;
      setInteractive(true);
      if (!hasSnapshot) await refresh();
    } catch (error) {
      if (window.petUI) window.petUI.status(document.getElementById("status"), "Cockpit bridge unavailable", "warning");
      else text("status", "Cockpit UI unavailable");
      text("error", "Initialization failed: " + String(error));
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    if (message.id !== undefined && pending.has(message.id)) {
      var waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(message.error);
      else waiter.resolve(message.result);
      return;
    }
    if (message.method === "ui/notifications/host-context-changed") {
      applyHostContext(message.params);
    } else if (message.method === "ui/notifications/tool-result" && window.petUI) {
      handleToolResult(message.params);
    }
  }, { passive: true });

  window.addEventListener("openai:set_globals", function () { applyHostContext(); });
  document.getElementById("refresh").onclick = refresh;
  initialize();
}());
</script>
</body>
</html>
`.trim();
