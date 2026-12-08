import assert from "node:assert/strict";
import { Script } from "node:vm";
import { setImmediate } from "node:timers/promises";

/** Execute the actual served UI with an in-process MCP host. */
export async function exerciseDashboard(JSDOM, html, { scope, tool, result, attachment }) {
  const dom = new JSDOM(html, { url: "https://widget.invalid/", runScripts: "outside-only" });
  try {
    const host = dom.window;
    const document = host.document;
    const byId = id => document.getElementById(id);
    const messages = [];
    const reply = (message, value) => host.queueMicrotask(() => host.dispatchEvent(new host.MessageEvent("message", {
      source: host, data: { jsonrpc: "2.0", id: message.id, result: value },
    })));
    host.postMessage = message => {
      messages.push(message);
      if (message.method === "ui/initialize") reply(message, { hostContext: { theme: "dark", displayMode: "fullscreen", safeAreaInsets: { top: 56 } } });
      else if (message.method === "tools/call") reply(message, { structuredContent: result });
      else if (message.method === "ui/update-model-context") reply(message, {});
    };
    for (const script of document.scripts) new Script(script.textContent).runInContext(dom.getInternalVMContext());
    await setImmediate();
    assert.equal(byId("load").disabled, false);
    assert.equal(messages.filter(message => message.method === "tools/call").length, 0);
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(document.documentElement.style.getPropertyValue("--host-top"), "56px");
    byId("scope").value = scope;
    byId("form").dispatchEvent(new host.Event("submit", { cancelable: true }));
    await setImmediate();
    assert.equal(messages.find(message => message.method === "tools/call").params.name, tool);
    assert.ok(byId("cards").childNodes.length);
    assert.equal(byId("attach").disabled, false);
    byId("attach").click();
    await setImmediate();
    const update = messages.find(message => message.method === "ui/update-model-context");
    assert.match(update.params.content[0].text, attachment);
    assert.equal(byId("attach").disabled, true);
    byId("attach").click();
    assert.equal(messages.filter(message => message.method === "ui/update-model-context").length, 1);
    byId("scope").dispatchEvent(new host.Event("input"));
    assert.equal(byId("details").hidden, true);
  } finally { dom.window.close(); }
}
