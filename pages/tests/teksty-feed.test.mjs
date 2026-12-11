import test from "node:test";
import assert from "node:assert/strict";

import { getLatestShitpost, getShitposts } from "../functions/_shared/shitpost.js";
import { onRequestGet, onRequestHead } from "../functions/teksty/feed.xml.js";

const origin = "https://shitpost.bartek.lol";
const mounted = "https://bartek.lol/shitpost";
const mountedUrl = (post) => mounted + new URL(post.url).pathname;
const reactorWorker = "https://shitpost-reactor.travny.workers.dev";
const legacy = "https://shitpost.trfny.com";
const first = {
  id: `${legacy}/posts/gh-12-34`,
  url: `${origin}/posts/gh-12-34`,
  summary: "First post & <payload>",
  title: "Infrastructure <and> detail",
  date_published: "2026-10-07T08:00:00Z",
  tags: ["text"],
};
const second = {
  id: `${legacy}/posts/gh-56-78`,
  url: `${origin}/posts/gh-56-78`,
  summary: "Newest post",
  title: "A current observation",
  date_published: "2026-10-09T08:00:00Z",
  tags: ["meme"],
};

function fakeFetch(items, ok = true) {
  return async () => ({
    ok,
    json: async () => ({ version: "https://jsonfeed.org/version/1.1", items }),
  });
}

function context() {
  const posts = [
    { slug: "grass-mud-horse", title: "Alpaca & crab", summary: "Slang <censored>",
      date: "2026-10", updated: "2026-10-08T12:00:00Z",
      tags: ["Chinese & internet"], lang: "en" },
  ];
  return {
    request: new Request("https://trfny.com/teksty/feed.xml"),
    env: { ASSETS: { fetch: async () => Response.json(posts) } },
  };
}

test("shitpost items are validated, de-duplicated and chronologically sorted", async () => {
  const posts = await getShitposts(fakeFetch([
    first, second, first, { ...second, url: "https://evil.test/posts/gh-56-78" },
  ]));
  assert.equal(posts.length, 2);
  assert.equal(posts[0].url, mountedUrl(second));
  assert.equal(posts[0].title, "A current observation");
  assert.deepEqual(posts[0].tags, []);
  assert.equal(posts[1].url, mountedUrl(first));
  assert.equal((await getLatestShitpost(fakeFetch([first, second]))).url, mountedUrl(second));
});

test("merged Atom feed escapes source content and keeps stable entry IDs", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch([{ ...first, language: 'ja' }, second]);
  try {
    const response = await onRequestGet(context());
    const xml = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/atom\+xml/);
    assert.match(xml, /<title>Alpaca &amp; crab<\/title>/);
    assert.match(xml, /<title>Infrastructure &lt;and&gt; detail<\/title>/);
    assert.match(xml, /<title>A current observation<\/title>/);
    assert.doesNotMatch(xml, /<category term="Komentarz"\/>/);
    assert.doesNotMatch(xml, /Shitpost Reactor|<category term="Shitpost"/u);
    assert.match(xml, /First post &amp; &lt;payload&gt;/);
    assert.match(xml, /Slang &amp;lt;censored&amp;gt;/);
    assert.match(xml, /<entry xml:lang="en">/);
    assert.match(xml, /<entry xml:lang="ja">/);
    // Atom IDs immutable across hostname migration; links move.
    assert.ok(xml.includes("<id>https://trfny.com/teksty/</id>"));
    assert.ok(xml.includes('<link rel="self" type="application/atom+xml" href="https://bartek.lol/teksty/feed.xml"/>'));
    assert.ok(xml.includes("<id>https://trfny.com/teksty/grass-mud-horse/</id>"));
    assert.ok(xml.includes('<link rel="alternate" href="https://bartek.lol/teksty/grass-mud-horse/"/>'));
    assert.ok(!xml.includes("<id>https://bartek.lol/teksty"));
    assert.match(xml, /<source><id>https:\/\/shitpost\.trfny\.com\/<\/id>/);
    assert.ok(xml.includes(`<id>${first.id}</id>`));
    assert.ok(xml.includes(`<link rel="alternate" href="${mountedUrl(first)}"/>`));
    assert.ok(xml.indexOf(mountedUrl(second)) < xml.indexOf("Alpaca &amp; crab"));
    assert.ok(xml.indexOf("Alpaca &amp; crab") < xml.indexOf(mountedUrl(first)));
    const head = await onRequestHead(context());
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally {
    globalThis.fetch = original;
  }
});

test("Reactor language metadata is validated and retained in the shared feed adapter", async () => {
  const items = await getShitposts(fakeFetch([
    { ...first, language: "de" },
    { ...second, language: "javascript:alert(1)" },
  ]));
  assert.equal(items[1].lang, "de");
  assert.equal(items[0].lang, undefined);
});

test("Reactor rollout accepts both origins without changing old entry IDs", async () => {
  const old = { ...first, url: first.id };
  let requested;
  const posts = await getShitposts(async (url) => {
    requested = url;
    return fakeFetch([old, { ...first, date_modified: "2026-10-10T15:00:00Z" }])();
  });
  assert.equal(requested, `${reactorWorker}/feed.json`);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, first.id);
  assert.equal(posts[0].url, mountedUrl(first));
  assert.equal(posts[0].updated, "2026-10-10T15:00:00.000Z");
  const fallback = await getShitposts(fakeFetch([{ ...old, id: undefined }]));
  assert.equal(fallback[0].id, first.id);
  assert.equal(fallback[0].url, mountedUrl(first));
});

test("Hub permalinks deduplicate with legacy entries and keep stored feed IDs", async () => {
  const canonicalItem = { ...first, url: mountedUrl(first) };
  const posts = await getShitposts(fakeFetch([canonicalItem, first,
    { ...second, url: "https://bartek.lol/posts/gh-56-78" },
  ]));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, first.id);
  assert.equal(posts[0].url, canonicalItem.url);
});

test("Reactor origin compatibility does not admit credentials or lookalike hosts", async () => {
  const posts = await getShitposts(fakeFetch([
    { ...first, url: "https://user:password@shitpost.trfny.com/posts/gh-12-34" },
    { ...first, url: "https://shitpost.trfny.com.evil.test/posts/gh-12-34" },
    { ...first, url: "https://shitpost-reactor.travny.workers.dev.evil.test/posts/gh-12-34" },
  ]));
  assert.deepEqual(posts, []);
});

test("articles remain available if Shitpost Reactor is unavailable", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch([], false);
  try {
    const response = await onRequestGet(context());
    const xml = await response.text();
    assert.equal(response.status, 200);
    assert.match(xml, /Alpaca &amp; crab/);
    assert.doesNotMatch(xml, /<source><id>https:\/\/shitpost/);
  } finally {
    globalThis.fetch = original;
  }
});

test("Reactor failures emit bounded signals without source data or error text", async (context) => {
  const warnings = [];
  context.mock.method(console, "warn", (...args) => warnings.push(args));
  for (const fetchImpl of [
    async () => ({ ok: false, status: 503 }),
    async () => ({ ok: true, json: async () => ({ unexpected: "private payload" }) }),
    async () => { throw new Error("private transport details"); },
    async () => ({ ok: true, json: async () => { throw new Error("private JSON payload"); } }),
  ]) {
    assert.deepEqual(await getShitposts(fetchImpl), []);
  }
  assert.deepEqual(warnings, [
    ["shitpost_feed_unavailable", { reason: "http", status: 503 }],
    ["shitpost_feed_unavailable", { reason: "invalid_feed" }],
    ["shitpost_feed_unavailable", { reason: "request_or_json" }],
    ["shitpost_feed_unavailable", { reason: "request_or_json" }],
  ]);
});

test("newer duplicate updates win and tracking URL variants collapse", async () => {
  const stale = {
    ...first,
    url: first.url + "?utm_source=test#fragment",
    date_modified: "2026-10-07T08:00:00Z",
    summary: "Stale copy",
  };
  const edited = {
    ...first,
    date_modified: "2026-10-10T15:00:00Z",
    summary: "Edited copy",
  };
  const posts = await getShitposts(fakeFetch([stale, edited]));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, mountedUrl(first));
  assert.equal(posts[0].caption, "Edited copy");
  assert.equal(posts[0].published, "2026-10-07T08:00:00.000Z");
  assert.equal(posts[0].updated, "2026-10-10T15:00:00.000Z");
});

test("Atom strips XML control characters and retains original publication dates", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch([{
    ...first,
    summary: "Invalid \u0001 XML",
    date_modified: "2026-10-10T15:00:00Z",
    tags: ["\u0002 x"],
  }]);
  try {
    const response = await onRequestGet(context());
    const xml = await response.text();
    assert.equal(response.status, 200);
    assert.doesNotMatch(xml, /[\u0001\u0002]/u);
    assert.match(xml, /<published>2026-10-07T08:00:00.000Z<\/published>/);
    assert.match(xml, /<updated>2026-10-10T15:00:00.000Z<\/updated>/);
  } finally {
    globalThis.fetch = original;
  }
});

test("undated Reactor entries use a stable Atom updated fallback, not a fake publish date", async () => {
  const original = globalThis.fetch;
  const undated = { ...first };
  delete undated.date_published;
  globalThis.fetch = fakeFetch([undated]);
  try {
    const response = await onRequestGet(context());
    const xml = await response.text();
    assert.equal(response.status, 200);
    assert.match(xml, /First post &amp; &lt;payload&gt;/);
    assert.match(xml, /<updated>1970-01-01T00:00:00.000Z<\/updated>/);
    assert.doesNotMatch(xml, /<published>1970-01-01/u);
  } finally {
    globalThis.fetch = original;
  }
});

test("multiline fallback headlines are omitted from previews", async () => {
  const items = await getShitposts(fakeFetch([{
    ...first, title: undefined, summary: "First line\nSecond line\nThird line",
  }]));
  assert.equal(items[0].title, "First line");
  assert.equal(items[0].excerpt, "Second line\nThird line");
});

test("Atom reads Reactor through the configured binding", async t => {
  const ctx = context();
  const calls = [];
  ctx.env.REACTOR_SERVICE = { fetch: async url => {
    calls.push(url);
    return Response.json({ items: [first] });
  } };
  const publicFetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected public fetch"); });
  const response = await onRequestGet(ctx);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /First post &amp; &lt;payload&gt;/);
  assert.deepEqual(calls, [reactorWorker + "/feed.json"]);
  assert.equal(publicFetch.mock.callCount(), 0);
});

test("private Reactor views preserve publication versus update ordering and Atom bytes", async t => {
  const { default: worker } = await import("../worker/index.js");
  const { loadReactorPosts } = await import("../worker/reactor-data.js");
  const edited = { ...first, date_modified: "2026-10-12T08:00:00Z" };
  const calls = [];
  const upstream = { REACTOR_SERVICE: { fetch: url => {
    assert.equal(url, reactorWorker + "/feed.json");
    return Response.json({ items: [edited, second, edited] });
  } } };
  const publicFetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected public fetch"); });
  const ctx = context();
  ctx.env.HUB_BACKEND = { fetch: request => {
    calls.push(new URL(request.url).pathname + new URL(request.url).search);
    return worker.fetch(request, upstream);
  } };
  assert.equal((await loadReactorPosts(ctx, "home"))[0].id, second.id);
  assert.equal((await loadReactorPosts(ctx, "latest"))[0].id, first.id);
  const delegated = await (await onRequestGet(ctx)).text();
  const local = context();
  Object.assign(local.env, upstream);
  assert.equal(delegated, await (await onRequestGet(local)).text());
  assert.deepEqual(calls, ["/__hub/reactor?view=home", "/__hub/reactor?view=latest", "/__hub/reactor?view=feed"]);
  assert.equal(publicFetch.mock.callCount(), 0);
});

test("Reactor delegates privately, bounds stalls and falls back on invalid responses", async () => {
  const { default: worker } = await import("../worker/index.js");
  const { loadReactorPosts } = await import("../worker/reactor-data.js");
  const ctx = context();
  ctx.env.REACTOR_SERVICE = { fetch: () => Response.json({ items: [first] }) };
  for (const fetch of [
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 503 }),
    () => Response.json({ items: [] }),
    () => Promise.reject(new Error("offline")),
  ]) {
    ctx.env.HUB_BACKEND = { fetch };
    assert.equal((await loadReactorPosts(ctx))[0].id, first.id);
  }
  ctx.env.HUB_BACKEND = { fetch: () => new Promise(() => {}) };
  assert.deepEqual(await loadReactorPosts(ctx, "feed", 20), []);
  const url = "https://bartek.lol/__hub/reactor";
  assert.equal((await worker.fetch(new Request(url + "?view=unknown"), ctx.env)).status, 400);
  assert.equal((await worker.fetch(new Request(url + "?view=feed", { method: "POST" }), ctx.env)).status, 405);
  const { onRequest } = await import("../functions/_middleware.js");
  const response = await onRequest({
    request: new Request(url + "?view=feed"),
    env: ctx.env,
    next: () => new Response(null, { status: 404 }),
  });
  assert.equal(response.status, 404);
});

test("Reactor distinguishes upstream failure from legitimate empty feed", async () => {
  const { default: worker } = await import("../worker/index.js");
  const { loadReactorPosts } = await import("../worker/reactor-data.js");
  const ctx = context();
  let localCalls = 0;
  ctx.env.REACTOR_SERVICE = { fetch() {
    localCalls++;
    return Response.json({ items: [first] });
  } };
  const failed = { REACTOR_SERVICE: { fetch: () => new Response(null, { status: 503 }) } };
  ctx.env.HUB_BACKEND = { fetch: request => worker.fetch(request, failed) };
  assert.equal((await loadReactorPosts(ctx))[0].id, first.id);
  assert.equal(localCalls, 1);
  const empty = { REACTOR_SERVICE: { fetch: () => Response.json({ items: [] }) } };
  ctx.env.HUB_BACKEND = { fetch: request => worker.fetch(request, empty) };
  assert.deepEqual(await loadReactorPosts(ctx), []);
  assert.equal(localCalls, 1);
});
