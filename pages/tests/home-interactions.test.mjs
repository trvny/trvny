import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import { setImmediate } from "node:timers/promises";

const home = await readFile(new URL("../astro/dist/index.html", import.meta.url), "utf8");
const rail = await readFile(new URL("../site/assets/rails.js", import.meta.url), "utf8");
const bench = await readFile(new URL("../astro/dist/lab/index.html", import.meta.url), "utf8");
const lab = await readFile(new URL("../astro/src/pages/lab/index.astro", import.meta.url), "utf8");

test("mobile rails retain direct card links and accessible slide controls", () => {
  assert.match(home, /class="feature-rail" id="featureRail"/);
  assert.match(bench, /class="benchgrid" id="benchRail"/);
  assert.equal([...home.matchAll(/class="panel (?:tv|wx)"/g)].length, 2);
  for (const [name, host] of [['stream', 'streambench'], ['code', 'codebench'], ['doc', 'docbench']]) {
    assert.ok(bench.includes(`<a class="bench ${name}" href="https://${host}.bartek.lol/"`));
  }
  assert.equal([...home.matchAll(/data-slide="[012]" aria-label=/g)].length, 2);
  assert.equal([...bench.matchAll(/data-slide="[012]" aria-label=/g)].length, 3);
  assert.match(home, /scroll-snap-type:x mandatory/);
  assert.match(home, /prefers-reduced-motion:reduce/);
  assert.match(rail, /pauseUntil=Date\.now\(\)\+delay\*2/);
});

test("Feedseek uses bounded item API and incremental slides with lazy images", () => {
  assert.match(home, /https:\/\/rss\.bartek\.lol\/api\/v1\/feeds\//);
  assert.match(home, /\/items\?limit=5/);
  assert.match(home, /bytes>131072/);
  assert.match(home, /Array\.from\(\{length:4\}/);
  assert.match(home, /addSlide\(await grabFeed\(f,signal\)\)/);
  assert.match(home, /img\.loading="lazy"/);
  assert.match(home, /img\.referrerPolicy="no-referrer"/);
  assert.match(home, /img\.onerror=/);
  for (const key of ["reuters","aibridge","trojka","czworka","daily_digest","nexusmods_news","beatport_top100","memy","wikipedia_pl"]) {
    assert.ok(home.includes(`file:"${key}"`), key);
  }
  assert.doesNotMatch(home, /slice\(0,7\)/);
});

function homeRuntime() {
  const script = [...home.matchAll(/<script\b([^>]*\bdata-astro-rerun(?:="")?[^>]*)>([\s\S]*?)<\/script>/g)]
    .find(match => match[2].includes("const clock") && match[2].includes("const COND"));
  assert.ok(script);
  assert.doesNotMatch(script[1], /\btype\s*=/i, "home runtime must be a classic executable script");
  return new Script(script[2]);
}

test("home inline script remains executable and parseable", () => {
  assert.doesNotThrow(homeRuntime);
  assert.doesNotMatch(home, /const CH = \[/);
  assert.match(home, /fetch\("\/tv\/api\/channels"/);
  assert.doesNotMatch(home, /\/tv\/api\/status/);
  assert.doesNotMatch(home, /id="tv(?:chips|big|count)"/);
  assert.match(home, /id="tvHomeHeading" href="\/tv\/"/);
  assert.match(home, /play.href = player \+ "#tvpi=" \+ channel/);
  assert.match(home, /row.append\(link, play\)/);
});

test("masthead shows SOME ✕ STUFF, teletext clock slot and a checking live signal", () => {
  assert.match(home, /<h1>TRAVNY<\/h1>/);
  assert.doesNotMatch(home, /h1seo|STREAMS/);
  assert.match(home, /SOME <b>✕<\/b> STUFF/);
  assert.match(home, /<time class="clk" id="clk">/);
  assert.match(home, /id="liveSignal" data-state="checking" role="status">SPRAWDZAM SYGNAŁ…</);
  // Entity summary remains in the DOM, visually hidden for SEO/GEO/AEO.
  assert.match(home, /<p class="entity" lang="en">TRAVNY is Bartek's personal hub/);
  assert.match(home, /\.entity\{position:absolute;width:1px;height:1px/);
});

for (const onAir of [true, false]) {
  test(`masthead signal follows Radio Bartek (${onAir ? "live" : "no signal"})`, async () => {
    const clock = { isConnected: true };
    const liveSignal = { isConnected: true, dataset: { state: "checking" }, textContent: "" };
    const document = {
      getElementById: (id) => ({ clk: clock, liveSignal })[id] ?? {},
      addEventListener() {},
    };
    homeRuntime().runInNewContext({
      document, AbortController, setTimeout: () => 1, clearTimeout() {},
      window: { requestIdleCallback() {} },
      fetch: (path) => path.startsWith("/api/radio-station")
        ? Promise.resolve({ ok: onAir })
        : new Promise(() => {}),
    });
    await setImmediate();
    assert.match(clock.textContent, /^[A-ZŚĄ]{3} \d{1,2} [A-ZŹ]{3} \d{2}:\d{2}:\d{2}$/u);
    assert.match(clock.dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    assert.equal(liveSignal.dataset.state, onAir ? "on" : "off");
    assert.equal(liveSignal.textContent, onAir ? "NADAJE NA ŻYWO · LIVE" : "BRAK SYGNAŁU");
  });
}

for (const fails of [false, true]) {
  test(`home cancels requests and ignores late ${fails ? "errors" : "results"}`, async () => {
    const clock = { isConnected: true };
    const liveSignal = { isConnected: true, dataset: { state: "checking" }, textContent: "" };
    const requests = new Map();
    const weather = {};
    let staleQueries = 0;
    let idle, beforeSwap;
    const document = {
      getElementById(id) {
        if (!clock.isConnected) staleQueries++;
        return { clk: clock, liveSignal }[id] ?? weather;
      },
      addEventListener(name, callback) {
        if (name === "astro:before-swap") beforeSwap = callback;
      },
    };
    homeRuntime().runInNewContext({
      document, AbortController, setTimeout: () => 1, clearTimeout() {},
      window: { requestIdleCallback(callback) { idle = callback; } },
      fetch: (path, { signal }) => new Promise(resolve => requests.set(path, { resolve, signal })),
    });
    assert.deepEqual([...requests.keys()], ["/api/radio-station?station=travny", "/weather"]);
    beforeSwap();
    for (const { signal } of requests.values()) assert.equal(signal.aborted, true);
    clock.isConnected = false;
    await idle();
    requests.get("/weather").resolve({ ok: !fails, json: async () => ({}) });
    await setImmediate();
    assert.equal(staleQueries, 0);
  });
}

test("Weather is the default mobile feature and auto-rotation resumes after interaction", () => {
  assert.ok(home.indexOf('class="panel wx"') < home.indexOf('class="panel tv"'));
  assert.match(home, /@media \(min-width:641px\)\{\.feature-rail>\.panel\.tv\{order:-1\}/);
  assert.match(home, /data-slide="0" aria-label="Pogoda" aria-pressed="true"/);
  assert.match(home, /data-slide="1" aria-label="TVP IPTV" aria-pressed="false"/);
  assert.ok(home.indexOf('id="radio"') > home.indexOf('id="featureDots"'));

  const events = {};
  const dots = Array.from({ length: 2 }, () => ({
    state: null,
    setAttribute(name, value) {
      if (name === "aria-pressed") this.state = value;
    },
    addEventListener(name, callback) { this[name] = callback; },
  }));
  const stationSelect = { matches: selector => selector.includes("select") };
  const track = {
    children: [{ offsetLeft: 0 }, { offsetLeft: 360 }],
    scrollLeft: 0, scrollWidth: 720, clientWidth: 360,
    contains(node) { return node === stationSelect || this.children.includes(node); },
    addEventListener(name, callback) { events[name] = callback; },
    scrollTo({ left }) { this.scrollLeft = left; },
  };
  const toggle = { hidden: true, textContent: "Pause", setAttribute(name, value) { this[name] = value; },
    addEventListener(name, callback) { this[name] = callback; } };
  const nav = { querySelectorAll: () => dots, querySelector: () => toggle, contains: (node) => dots.includes(node) };
  let clock = 0;
  let cycle = null;
  const context = {
    window: {},
    document: {
      hidden: false,
      addEventListener() {},
      getElementById: (id) => ({ featureRail: track, featureDots: nav })[id],
    },
    Date: { now: () => clock },
    matchMedia: (query) => ({ matches: query.includes("max-width") }),
    setInterval: (callback, delay) => {
      assert.equal(delay, 10_000);
      cycle = callback;
    },
    requestAnimationFrame: (callback) => callback(),
  };
  new Script(rail).runInNewContext(context);
  assert.equal(dots[0].state, null);
  cycle();
  assert.equal(track.scrollLeft, 360);
  assert.equal(dots[1].state, "true");
  assert.equal(toggle.hidden, false);
  toggle.click();
  cycle();
  assert.equal(track.scrollLeft, 360, "paused rail must not rotate");
  assert.equal(toggle.textContent, "Resume");
  toggle.click();
  assert.equal(toggle.textContent, "Pause");

  clock = 1_000;
  events.pointerdown();
  cycle();
  assert.equal(track.scrollLeft, 360);
  clock = 22_000;
  cycle();
  assert.equal(track.scrollLeft, 0);
  assert.equal(dots[0].state, "true");

  track.children[0].matches = selector => selector.includes(":focus-visible");
  context.document.activeElement = track.children[0];
  cycle();
  assert.equal(track.scrollLeft, 0, "focused link must stay visible");
  dots[0].matches = () => true;
  context.document.activeElement = stationSelect;
  cycle();
  assert.equal(track.scrollLeft, 0, "open station selector stays visible");
  context.document.activeElement = dots[0];
  cycle();
  assert.equal(track.scrollLeft, 0, "focused selector must stay on the selected slide");
  dots[0].matches = () => false;
  cycle();
  assert.equal(track.scrollLeft, 360, "touch-focused button does not block rotation");
  track.scrollLeft = 0;
  context.document.activeElement = null;

  clock = 50_000;
  context.document.hidden = true;
  cycle();
  assert.equal(track.scrollLeft, 0, "hidden tab must not rotate");
  context.document.hidden = false;

  context.matchMedia = (query) => ({ matches: query.includes("max-width") || query.includes("reduced-motion") });
  context.document = { ...context.document };
  delete context.document[Symbol.for("travny.rails")];
  new Script(rail).runInNewContext(context);
  cycle();
  assert.equal(track.scrollLeft, 0, "reduced motion must not rotate");

  context.matchMedia = (query) => ({ matches: query.includes("max-width") });
  let onVisibility;
  context.window.IntersectionObserver = class {
    constructor(callback) { onVisibility = callback; }
    observe() {}
  };
  context.IntersectionObserver = context.window.IntersectionObserver;
  context.document = { ...context.document };
  delete context.document[Symbol.for("travny.rails")];
  new Script(rail).runInNewContext(context);
  cycle();
  assert.equal(track.scrollLeft, 0, "offscreen rail must not rotate");
  onVisibility([{ isIntersecting: true, intersectionRatio: 0.5 }]);
  cycle();
  assert.equal(track.scrollLeft, 360, "visible rail resumes rotating");

  track.scrollLeft = 360;
  const target = { closest: () => null };
  events.touchstart({ touches: [{ clientX: 280, clientY: 50 }], target });
  events.touchend({ changedTouches: [{ clientX: 120, clientY: 55 }] });
  assert.equal(track.scrollLeft, 0, "forward swipe wraps from TV to weather");
  events.touchstart({ touches: [{ clientX: 100, clientY: 50 }], target });
  events.touchend({ changedTouches: [{ clientX: 260, clientY: 55 }] });
  assert.equal(track.scrollLeft, 360, "backward swipe wraps from weather to TV");
  track.scrollLeft = 300;
  events.touchstart({ touches: [{ clientX: 280, clientY: 50 }], target });
  events.touchend({ changedTouches: [{ clientX: 120, clientY: 55 }] });
  assert.equal(track.scrollLeft, 300, "a swipe before the end does not wrap");
  track.scrollLeft = 360;
  events.touchstart({ touches: [{ clientX: 280, clientY: 50 }], target: { closest: selector => selector.split(", ").includes("input") ? {} : null } });
  events.touchend({ changedTouches: [{ clientX: 120, clientY: 55 }] });
  assert.equal(track.scrollLeft, 360, "controls do not trigger swipe wrapping");

});

test("home hosts radio and Lab hosts the shared workbench rail", () => {
  assert.match(home, /data-radio(?:="")? aria-labelledby="radio-heading"/);
  assert.ok(!home.includes('id="benchRail"'));
  assert.match(home, /href="\/lab\/">LAB/);
  assert.match(lab, /<BenchLab\s*\/>/);
  assert.ok(!lab.includes('<RadioMini'));
});

test("Lab rail initializes and advances through all three benches", () => {
  const dots = Array.from({ length: 3 }, () => ({
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, callback) { this[name] = callback; },
  }));
  const track = {
    children: [{ offsetLeft: 0 }, { offsetLeft: 300 }, { offsetLeft: 600 }], scrollLeft: 0,
    contains: () => false, addEventListener() {},
    scrollTo({ left }) { this.scrollLeft = left; },
  };
  const toggle = { hidden: true, addEventListener() {} };
  const nav = { querySelectorAll: () => dots, querySelector: () => toggle, contains: () => false };
  let cycle;
  const context = {
    window: {}, document: { hidden: false, addEventListener() {}, getElementById: id => ({ benchRail: track, benchDots: nav })[id] },
    matchMedia: query => ({ matches: query.includes("max-width") }),
    setInterval: (fn, delay) => { assert.equal(delay, 19_000); cycle = fn; },
    requestAnimationFrame: fn => fn(), Date,
  };
  new Script(rail).runInNewContext(context);
  assert.equal(typeof cycle, "function");
  cycle(); assert.equal(track.scrollLeft, 300); assert.equal(dots[1]["aria-pressed"], "true");
  cycle(); assert.equal(track.scrollLeft, 600); assert.equal(dots[2]["aria-pressed"], "true");
  cycle(); assert.equal(track.scrollLeft, 0);
});

test("documentation links live together on Lab About, not in the home tiles", async () => {
  const about = await readFile(new URL("../astro/dist/about/index.html", import.meta.url), "utf8");
  const graph = JSON.parse(home.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])["@graph"];
  const items = graph.find(node => node["@type"] === "ItemList").itemListElement;
  assert.doesNotMatch(home, /<a\b[^>]*\bhref\s*=\s*["']https:\/\/ai\.bartek\.lol\/?["']/i);
  assert.ok(!items.some(({ item }) => item.url === "https://ai.bartek.lol/"));
  assert.match(about, /class="documentation-links"[^>]*>[\s\S]*?href="https:\/\/ai\.bartek\.lol\/"[\s\S]*?href="https:\/\/travnie\.docs7\.io\/"/);
});

test("native home shares the radio component and structured data", async () => {
  const page = await readFile(new URL("../astro/src/pages/index.astro", import.meta.url), "utf8");
  const dock = await readFile(new URL("../astro/src/components/RadioDock.astro", import.meta.url), "utf8");
  const schema = JSON.parse(await readFile(new URL("../astro/src/lib/home-schema.json", import.meta.url), "utf8"));
  assert.doesNotMatch(page, /LegacyPage|homeHtml|legacy\/home\.html/);
  assert.match(page, /<RadioPanel\s*\/>/);
  assert.match(dock, /<RadioPanel\s*\/>/);
  assert.equal([...home.matchAll(/<section id="radio"/g)].length, 1);
  assert.deepEqual(JSON.parse(home.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]), schema);
});
