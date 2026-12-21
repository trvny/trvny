import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers";

async function player({ deferredPause = false, nativeHls = false, stationMetadata = { kind: "station" }, dock = null, unsupportedAction = "", reducedMotion = false } = {}) {
  const pauseEvents = [];
  class Element {
    constructor() { this.dataset = {}; this.attributes = {}; this.listeners = {}; this.hidden = false; this.textContent = ""; }
    addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
    dispatch(type, event) { for (const callback of this.listeners[type] ?? []) callback(event); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    replaceChildren(...children) { this.children = children; }
  }
  class Audio extends Element {
    constructor() { super(); this.paused = true; this.playCalls = 0; }
    get src() { return this.getAttribute("src"); }
    set src(value) { this.setAttribute("src", value); }
    play() { this.paused = false; this.playCalls++; this.dispatch("play"); return Promise.resolve(); }
    pause() {
      if (this.paused) return;
      this.paused = true;
      if (deferredPause) pauseEvents.push(() => this.dispatch("pause"));
      else this.dispatch("pause");
    }
    load() {}
    canPlayType() { return nativeHls ? "maybe" : ""; }
  }
  class Button extends Element {}
  class Input extends Element { constructor() { super(); this.value = "0.8"; } }
  class Image extends Element {}
  class Select extends Element {
    constructor() { super(); this.value = "travny"; }
    get options() { return Object.values(this.items); }
    get selectedIndex() { return Object.keys(this.items).indexOf(this.value); }
    set selectedIndex(index) { this.value = Object.keys(this.items)[index]; }
    get selectedOptions() { return [this.items[this.value]]; }
  }
  const audio = new Audio();
  const play = new Button();
  const status = new Element();
  const station = new Select();
  station.items = {
    travny: { textContent: "Radio Bartek", dataset: { url: "travny.mp3", kind: "direct", mark: "RB", quality: "SOURCE MP3" } },
    paradise: { textContent: "Radio Paradise", dataset: { url: "paradise.aac", kind: "direct", mark: "RP", quality: "320K AAC" } },
    trojka: { textContent: "Trójka", dataset: { url: "trojka.m3u8", kind: "hls", mark: "3", quality: "LIVE HLS" } },
    czworka: { textContent: "Czwórka", dataset: { url: "czworka.m3u8", kind: "hls", mark: "4", quality: "LIVE HLS" } },
    bbc1: { textContent: "BBC Radio 1", dataset: { url: "bbc.m3u8", kind: "hls", mark: "1", quality: "320K HLS", logo: "bbc-logo.png" } },
  };
  const elements = {
    "[data-audio]": audio, "[data-controls]": new Element(), "[data-play]": play,
    "[data-volume]": new Input(), "[data-status]": status, "[data-cover]": new Image(),
    "[data-station-logo]": new Image(), "[data-kicker]": new Element(),
    "[data-title]": new Element(), "[data-artist]": new Element(), "[data-album]": new Element(), "[data-radio-open]": new Element(), "[data-radio-art]": new Element(),
    "[data-station-picker]": new Element(), "[data-station]": station,
    "[data-station-nav]": new Element(), "[data-previous]": new Button(), "[data-next]": new Button(),
    "[data-position]": new Element(), "[data-announcement]": new Element(), "[data-swipe-area]": new Element(), ".radio-fallback [data-mark]": new Element(),
    "[data-mark-label]": new Element(), ".radio-footer [data-quality]": new Element(),
    "[data-recent]": new Element(), "[data-recent-list]": new Element(),
  };
  for (const key of ["[data-radio-open]", "[data-radio-art]"]) {
    elements[key].setAttribute("href", "https://radio.bartek.lol/");
  }
  const root = new Element();
  root.closest = () => dock?.closed ? dock : null;
  root.querySelector = (selector) => elements[selector];
  const document = { hidden: false, querySelectorAll: () => [root], createElement: () => new Element(), addEventListener() {} };
  const instances = [];
  class Hls {
    static Events = { ERROR: "error", MEDIA_ATTACHED: "attached" };
    static isSupported() { return true; }
    constructor() { instances.push(this); }
    on(event, callback) { if (event === "error") this.onError = callback; else this.onAttached = callback; }
    loadSource(url) { this.url = url; }
    attachMedia(media) { this.media = media; this.onAttached(); }
    stopLoad() { this.stopped = true; }
    startLoad() { this.stopped = false; }
    destroy() { this.destroyed = true; }
  }
  const actions = new Map();
  const mediaSession = {
    playbackState: "none",
    metadata: null,
    setActionHandler(name, handler) {
      if (name === unsupportedAction) throw new Error("Unsupported");
      actions.set(name, handler);
    },
  };
  let refreshTimer;
  let metadataRequests = 0;
  let resolveMetadata;
  const metadata = new Promise((resolve) => { resolveMetadata = resolve; });
  const script = await readFile(new URL("../site/assets/radio.js", import.meta.url), "utf8");
  runInNewContext(script, {
    document, window: { Hls, matchMedia: () => ({ matches: reducedMotion }) }, HTMLAudioElement: Audio, HTMLElement: Element, HTMLButtonElement: Button,
    HTMLInputElement: Input, HTMLImageElement: Image, HTMLSelectElement: Select, AbortSignal,
    navigator: { mediaSession },
    MediaMetadata: class { constructor(details) { Object.assign(this, details); } },
    fetch: (url) => {
      metadataRequests++;
      return url === "/api/radio-now" ? metadata : Promise.resolve({ ok: true, json: async () => stationMetadata });
    },
    setTimeout: (callback) => { refreshTimer = callback; return 1; },
    clearTimeout: () => { refreshTimer = undefined; },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const select = (value) => { station.value = value; station.dispatch("change"); };
  return { audio, play, status, station, elements, instances, select, flush, resolveMetadata, pauseEvents, actions,
    refresh: () => refreshTimer(), metadataRequests: () => metadataRequests, mediaSession };
}

test("switching stations stops the old stream and respects pause", async () => {
  const p = await player();
  assert.equal(p.audio.hidden, true);
  assert.equal(p.elements["[data-controls]"].hidden, false);
  assert.equal(p.elements["[data-station-picker]"].hidden, false);
  p.select("trojka");
  await p.flush();
  assert.equal(p.audio.playCalls, 0);
  assert.equal(p.elements["[data-title]"].textContent, "Trójka");
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.instances[0].url, "trojka.m3u8");
  assert.equal(p.instances[0].media, p.audio);
  p.audio.dispatch("playing");
  assert.equal(p.status.textContent, "Playing live");
  p.select("bbc1");
  assert.equal(p.audio.paused, true);
  p.audio.dispatch("error");
  await p.flush();
  assert.equal(p.instances[0].destroyed, true);
  assert.equal(p.instances[1].url, "bbc.m3u8");
  assert.equal(p.audio.playCalls, 2);
  p.play.dispatch("click");
  assert.equal(p.instances[1].destroyed, true);
  p.select("paradise");
  assert.equal(p.audio.playCalls, 2);
  p.play.dispatch("click");
  assert.equal(p.audio.src, "paradise.aac");
  assert.equal(p.audio.playCalls, 3);
});

test("late Paradise metadata cannot overwrite another station", async () => {
  const p = await player();
  p.select("paradise");
  p.select("trojka");
  p.resolveMetadata({ ok: true, json: async () => ({ title: "Old track", artist: "Old artist" }) });
  await p.flush();
  assert.equal(p.elements["[data-title]"].textContent, "Trójka");
  assert.equal(p.elements["[data-artist]"].textContent, "Live radio");
});

test("a pending HLS setup cannot restart after pause", async () => {
  const p = await player();
  p.select("trojka");
  p.play.dispatch("click");
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.instances.length, 0);
  assert.equal(p.audio.playCalls, 0);
  assert.equal(p.status.textContent, "Paused");
});


test("a queued pause from the old stream cannot cancel a station change", async () => {
  const p = await player({ deferredPause: true });
  p.play.dispatch("click");
  p.select("trojka");
  assert.equal(p.pauseEvents.length, 1);
  p.pauseEvents.shift()();
  await p.flush();
  assert.equal(p.instances[0].url, "trojka.m3u8");
  assert.equal(p.audio.playCalls, 2);
});


test("external pause and resume preserve the source", async () => {
  const p = await player();
  p.select("trojka");
  p.play.dispatch("click");
  await p.flush();
  p.audio.pause();
  assert.equal(p.instances[0].stopped, true);
  assert.equal(p.instances[0].destroyed, undefined);
  await p.audio.play();
  assert.equal(p.instances[0].stopped, false);
  assert.equal(p.status.textContent, "Connecting…");
});

test("discarding a teardown pause does not hide the next external pause", async () => {
  const p = await player({ deferredPause: true });
  p.play.dispatch("click");
  p.select("trojka");
  p.pauseEvents.length = 0;
  await p.flush();
  p.audio.pause();
  p.pauseEvents.shift()();
  assert.equal(p.status.textContent, "Paused");
  assert.equal(p.instances[0].stopped, true);
});


test("native HLS plays directly", async () => {
  const p = await player({ nativeHls: true });
  p.select("trojka");
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.audio.src, "trojka.m3u8");
  assert.equal(p.instances.length, 0);
});

test("fatal stream errors stop playback and allow retry", async () => {
  const p = await player();
  p.select("trojka");
  p.play.dispatch("click");
  await p.flush();
  p.instances[0].onError("error", { fatal: true });
  assert.equal(p.status.textContent, "Stream unavailable. Try again.");
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.instances.length, 2);
  p.audio.error = { code: 2 };
  p.audio.dispatch("error");
  assert.equal(p.status.textContent, "Stream unavailable. Try again.");
});


test("station logo falls back to text if the image fails", async () => {
  const p = await player();
  const logo = p.elements["[data-station-logo]"];
  const mark = p.elements[".radio-fallback [data-mark]"];
  logo.dispatch("load");
  assert.equal(logo.hidden, false);
  assert.equal(mark.hidden, true);
  logo.dispatch("error");
  assert.equal(logo.hidden, true);
  assert.equal(mark.hidden, false);
});


test("station metadata updates the track while retaining the station logo", async () => {
  const p = await player({ stationMetadata: { title: "New track", artist: "New artist", cover: "https://ichef.bbci.co.uk/images/ic/400x400/a.jpg", kind: "track" } });
  p.select("bbc1");
  await p.flush();
  assert.equal(p.elements["[data-title]"].textContent, "New track");
  assert.equal(p.elements["[data-artist]"].textContent, "New artist");
  assert.equal(p.elements["[data-cover]"].hidden, false);
  assert.equal(p.elements["[data-station-logo]"].src, "bbc-logo.png");
});

test("a broken cover reveals the station logo", async () => {
  const p = await player({ stationMetadata: { title: "Track", artist: "Artist", cover: "https://ichef.bbci.co.uk/a.jpg", kind: "track" } });
  p.select("bbc1");
  await p.flush();
  const logo = p.elements["[data-station-logo]"];
  const cover = p.elements["[data-cover]"];
  logo.dispatch("load");
  cover.dispatch("error");
  assert.equal(cover.hidden, true);
  assert.equal(logo.hidden, false);
});

test("recent metadata is labelled as recently played", async () => {
  const p = await player({ stationMetadata: { title: "Old track", artist: "Artist", cover: "", kind: "recent" } });
  p.select("bbc1");
  await p.flush();
  assert.equal(p.elements["[data-kicker]"].textContent, "RECENTLY PLAYED");
});


test("station arrows and swipes wrap without starting paused radio", async () => {
  const p = await player();
  const previous = p.elements["[data-previous]"], next = p.elements["[data-next]"];
  const area = p.elements["[data-swipe-area]"];
  assert.equal(p.elements["[data-station-nav]"].hidden, false);
  previous.dispatch("click");
  assert.equal(p.station.value, "bbc1");
  assert.equal(p.elements["[data-position]"].textContent, "5 / 5");
  assert.equal(p.elements["[data-announcement]"].textContent, "Station 5 of 5: BBC Radio 1");
  next.dispatch("click");
  assert.equal(p.station.value, "travny");
  area.dispatch("touchstart", { touches:[{ clientX:200, clientY:30 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:100, clientY:35 }] });
  assert.equal(p.station.value, "paradise");
  area.dispatch("touchstart", { touches:[{ clientX:100, clientY:30 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:200, clientY:35 }] });
  assert.equal(p.station.value, "travny");
  area.dispatch("touchstart", { touches:[{ clientX:100, clientY:30 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:120, clientY:180 }] });
  assert.equal(p.station.value, "travny", "vertical gestures do not change stations");
  await p.flush();
  assert.equal(p.audio.playCalls, 0);
});

test("swiping while playing switches the stream once", async () => {
  const p = await player();
  p.select("paradise");
  const area = p.elements["[data-swipe-area]"];
  p.play.dispatch("click");
  area.dispatch("touchstart", { touches:[{ clientX:210, clientY:20 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:90, clientY:25 }] });
  await p.flush();
  assert.equal(p.station.value, "trojka");
  assert.equal(p.audio.playCalls, 2);
  assert.equal(p.instances[0].url, "trojka.m3u8");
});


test("Radio Bartek is the default MP3 station with live cover and metadata", async () => {
  const p = await player({ stationMetadata: {
    title:"Current title",artist:"Current artist",album:"Test album",
    cover:"https://radio-bartek.taild44c6c.ts.net/artwork/0123456789abcdefabcd.jpg",kind:"track",
  }});
  await p.flush();
  assert.equal(p.station.value,"travny");
  assert.equal(p.elements["[data-title]"].textContent,"Current title");
  assert.equal(p.elements["[data-artist]"].textContent,"Current artist");
  assert.equal(p.elements["[data-album]"].textContent,"Test album");
  assert.equal(p.elements["[data-cover]"].hidden,false);
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.audio.src,"travny.mp3");
  assert.equal(p.instances.length,0);
});


test("full-player link is available for TRAVNY only and never interrupts playback", async () => {
  const p = await player();
  const open = p.elements["[data-radio-open]"];
  assert.equal(p.station.value, "travny");
  assert.equal(open.hidden, false);
  p.play.dispatch("click");
  await p.flush();
  assert.equal(p.audio.paused, false);
  open.dispatch("click");
  assert.equal(p.audio.paused, false);
  assert.equal(p.audio.playCalls, 1);
  p.select("bbc1");
  await p.flush();
  assert.equal(open.hidden, true);
  p.select("travny");
  await p.flush();
  assert.equal(open.hidden, false);
  assert.equal(p.audio.src, "travny.mp3");
  assert.equal(p.audio.playCalls, 3);
});

test("Media Session resumes metadata polling after a paused, closed dock goes idle", async () => {
  const dock = { closed: false };
  const p = await player({ dock });
  await p.flush();
  p.play.dispatch("click");
  p.actions.get("pause")();
  dock.closed = true;
  p.refresh();
  assert.equal(p.metadataRequests(), 1);
  p.actions.get("play")();
  await p.flush();
  assert.equal(p.audio.paused, false);
  assert.equal(p.metadataRequests(), 2);
  p.refresh();
  assert.equal(p.metadataRequests(), 3);
});

test("Media Session tolerates unavailable actions and mirrors actual playback and station", async () => {
  const p = await player({ unsupportedAction: "play" });
  p.play.dispatch("click");
  assert.equal(p.actions.has("pause"), true);
  assert.equal(p.mediaSession.playbackState, "none");
  p.audio.dispatch("playing");
  assert.equal(p.mediaSession.playbackState, "playing");
  p.actions.get("pause")();
  assert.equal(p.mediaSession.playbackState, "paused");
  p.select("paradise");
  assert.equal(p.mediaSession.metadata.title, "Radio Paradise");
});

test("recent tracks stay bounded, deduplicated and station-specific", async () => {
  const metadata = { title: "Track 1", artist: "Artist", kind: "track" };
  const p = await player({ stationMetadata: metadata });
  const recent = p.elements["[data-recent]"];
  const list = p.elements["[data-recent-list]"];
  await p.flush();
  assert.equal(recent.hidden, true);
  for (const number of [2, 3, 4, 5, 6, 7, 8, 8]) {
    metadata.title = "Track " + number;
    p.refresh();
    await p.flush();
  }
  assert.equal(recent.hidden, false);
  assert.deepEqual(list.children.map(row => row.textContent), [7, 6, 5, 4, 3].map(i => "Artist — Track " + i));
  p.select("bbc1");
  await p.flush();
  assert.equal(recent.hidden, true);
  p.select("travny");
  assert.equal(list.children.length, 5);
});

test("cover fades in only when motion is allowed", async () => {
  for (const reducedMotion of [true, false]) {
    const p = await player({ reducedMotion });
    const cover = p.elements["[data-cover]"];
    let animations = 0;
    cover.animate = () => { animations++; };
    cover.dispatch("load");
    assert.equal(animations, reducedMotion ? 0 : 1);
  }
});

test("cover links to Radio Bartek only; a swipe cancels link activation", async () => {
  const p = await player();
  const art = p.elements["[data-radio-art]"];
  const area = p.elements["[data-swipe-area]"];
  assert.equal(art.getAttribute("href"), "https://radio.bartek.lol/");
  let prevented = false;
  area.dispatch("touchstart", { touches:[{ clientX:200, clientY:30 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:100, clientY:35 }], cancelable:true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(art.getAttribute("href"), null);
  p.select("travny");
  assert.equal(art.getAttribute("href"), "https://radio.bartek.lol/");
  prevented = false;
  area.dispatch("touchstart", { touches:[{ clientX:100, clientY:30 }] });
  area.dispatch("touchend", { changedTouches:[{ clientX:103, clientY:31 }], cancelable:true, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  await p.flush();
});
