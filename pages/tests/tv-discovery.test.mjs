import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const html = await readFile(new URL("../astro/dist/tv/index.html", import.meta.url), "utf8");
const tvScript = html.match(/<script data-astro-rerun>([\s\S]*?)<\/script>/)?.[1];

test("TV page scripts parse and use the same-origin channel catalog", () => {
  assert.ok(tvScript);
  assert.doesNotThrow(() => new Script(tvScript));
  assert.match(html, /\/tv\/api\/channels/);
  assert.doesNotMatch(html, /\/tv\/api\/status/);
  assert.match(html, /https:\/\/bartek\.lol\/tv\/playlist\.m3u/);
  assert.doesNotMatch(html, /const CHANNELS = \[/);
  assert.doesNotMatch(html, /data-copy="https:\/\/tvpi\.travny\.workers\.dev\/tvp1\.m3u8"/);
});

for (const origin of ["https://bartek.lol", "https://bartek.travny.workers.dev"]) {
  test("TV page hydrates channels on " + origin, async () => {
    const { runInNewContext } = await import("node:vm");
    const nodes = new Map();
    const getNode = id => {
      if (!nodes.has(id)) nodes.set(id, { textContent: "", innerHTML: "", className: "", isConnected: true, closest: () => ({ addEventListener() {} }) });
      return nodes.get(id);
    };
    const called = [];
    const button = { dataset: { copy: "https://bartek.lol/tv/playlist.m3u" } };
    runInNewContext(tvScript, {
      document: { getElementById: getNode, addEventListener() {}, querySelectorAll: () => [button] },
      location: { origin },
      navigator: { clipboard: { writeText: async () => {} } },
      Date, Response, AbortController,
      setTimeout: () => 1, clearTimeout() {}, setInterval() {},
      fetch: async url => {
        called.push(url);
        assert.equal(url, "/tv/api/channels");
        return Response.json({ channels: [
          { slug: "tvp1", number: "101", name: "TVP 1 HD" },
          { slug: "tvp2", number: "102", name: "TVP 2 HD" },
        ] });
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(called, ["/tv/api/channels"]);
    assert.equal(getNode("chCount").textContent, "2");
    const rows = getNode("rows").innerHTML;
    for (const slug of ["tvp1", "tvp2"]) {
      assert.ok(rows.includes(`data-copy="${origin}/tv/${slug}.m3u8"`));
    }
    const playLinks = [...rows.matchAll(/<a class="play" href="([^"]+)"[^>]*>↗<\/a>/g)].map(([, url]) => url);
    const bench = origin.endsWith(".workers.dev") ? "https://streambench.travny.workers.dev/" : "https://streambench.bartek.lol/";
    assert.deepEqual(playLinks, [bench + "#tvpi=tvp1", bench + "#tvpi=tvp2"]);
    assert.equal(button.dataset.copy, origin + "/tv/playlist.m3u");
    if (origin.endsWith(".workers.dev")) assert.equal(getNode("tvPlaylistUrl").textContent, origin + "/tv/playlist.m3u");
    assert.match(rows, /target="_blank" rel="noopener" aria-label="Open TVP 1 HD in Streambench in a new tab"/);
  });
}

test("TV discovery documents the public API and read-only WebMCP", async () => {
  const files = await Promise.all(["tv/index.md", "llms.txt", "llms-full.txt"].map(path =>
    readFile(new URL("../site/" + path, import.meta.url), "utf8")));
  for (const source of files) {
    assert.match(source, /https:\/\/bartek\.lol\/tv\/api\/channels\b/);
    assert.match(source, /https:\/\/bartek\.lol\/tv\/api\/status\b/);
    assert.match(source, /https:\/\/bartek\.lol\/tv\/playlist\.m3u\b/);
  }
  assert.ok(files[0].includes("get_travny_tv_channels"));
  assert.ok(files[2].includes("get_travny_tv_stream"));
});
