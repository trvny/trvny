import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";

const source = await readFile(new URL("../site/assets/teletext.js", import.meta.url), "utf8");

function mount({ cards = [], drawerOpen = false } = {}) {
  const events = {}, keys = {}, visited = [];
  let focused = false;
  const input = {
    defaultValue: "100", value: "100",
    addEventListener(name, callback) { events[name] = callback; },
    focus() { focused = true; events.focus(); }, blur() { events.blur(); },
  };
  const status = { textContent: "" };
  const document = {
    body: { append() {} },
    querySelector: selector => selector === "[data-teletext]" ? input
      : selector === "[data-teletext-status]" ? status : drawerOpen ? {} : null,
    querySelectorAll: () => cards.map(([page, href]) => ({
      textContent: page, closest: () => ({ getAttribute: () => href }),
    })),
    createElement: () => ({ click() { visited.push(this.href); }, remove() {} }),
    addEventListener(name, callback) { keys[name] = callback; },
  };
  new Script(source).runInNewContext({ document, AbortController });
  const press = (key, extra = {}) => keys.keydown({ key, target: { closest: () => null }, ...extra });
  const type = value => { input.value = value; events.input(); };
  return { input, status, visited, press, type, focused: () => focused };
}

test("three digits open the page and restore the number", () => {
  const page = mount({ cards: [["P601", "/teksty/x/"]] });
  page.type("20");
  assert.deepEqual(page.visited, []);
  page.type("200");
  page.type("601");
  assert.deepEqual(page.visited, ["https://weather.bartek.lol/", "/teksty/x/"]);
  assert.equal(page.input.value, "100");
});

test("unknown page reports instead of navigating", () => {
  const page = mount();
  page.type("777");
  assert.deepEqual(page.visited, []);
  assert.equal(page.status.textContent, "P777: BRAK STRONY");
  assert.equal(page.input.value, "", "ready for the next number");
  page.input.blur();
  assert.equal(page.status.textContent, "");
  assert.equal(page.input.value, "100");
});

test("focus empties the field so maxlength never blocks typing", () => {
  const page = mount();
  page.input.focus();
  assert.equal(page.input.value, "");
});

test("a digit anywhere focuses the field, except in shortcuts, inputs and the menu", () => {
  for (const [options, extra, expected] of [
    [{}, {}, true],
    [{}, { ctrlKey: true }, false],
    [{}, { target: { closest: () => ({}) } }, false],
    [{ drawerOpen: true }, {}, false],
  ]) {
    const page = mount(options);
    page.press("2", extra);
    assert.equal(page.focused(), expected);
  }
  const page = mount();
  page.press("a");
  assert.equal(page.focused(), false);
});
