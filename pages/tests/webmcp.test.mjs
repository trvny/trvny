import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

for (const origin of ["https://bartek.lol", "https://bartek.travny.workers.dev"]) {
  test(`hub exposes navigation and read-only discovery tools: ${origin}`, async () => {
  const source = await readFile(new URL("../site/assets/webmcp.js", import.meta.url), "utf8");
  const tools = new Map();
  const window = new EventTarget();
  const assigned = [];
  const link = { textContent: "Feedseek", href: "https://trvny.github.io/feedseek/" };
  const links = [link];
  window.location = { origin, assign: url => assigned.push(url) };
  const radioCalls = [];
  runInNewContext(source, {
    fetch: async (url, options) => {
      if (url === "/tv/api/channels") return Response.json({
        version: 1, playlistUrl: "https://tvpi.bartek.lol/playlist.m3u",
        channels: [{ number: "101", slug: "tvp1", name: "TVP 1 HD",
          streamUrl: "https://tvpi.bartek.lol/tvp1.m3u8" }],
      });
      if (url === "/teksty/githubowa-kraina/atlas.json") return Response.json({
        regions: [{ id: "workshop", name: "Workshop", description: "Tools", url: "https://github.com/travnie/twojstar",
          items: [{ name: "Audacity", description: "Audio restoration", url: "https://github.com/travnie/twojstar/tree/main/addons/audacity",
            translations: { pl: { name: "Wtyczki", description: "Naprawa dźwięku" } } }] }],
      });
      radioCalls.push({ url, options });
      return Response.json({
        kind: "track", title: "Current Mix", artist: "DJ", album: "Album",
        cover: "https://radio-bartek.taild44c6c.ts.net/artwork/0123456789abcdefabcd.jpg",
      });
    },
    AbortSignal, Response,
    document: {
      modelContext: { registerTool: (tool, options) => tools.set(tool.name, { tool, options }) },
      querySelectorAll: selector => selector === ".trvny-nav-link[href]" ? links : [],
    }, window, AbortController, console,
  });
  assert.equal(tools.size, 10);
  const list = tools.get("list_travny_destinations");
  assert.equal(list.tool.annotations.readOnlyHint, true);
  assert.equal(list.tool.execute({ query: "feed" }).destinations.length, 1);
  assert.equal(list.tool.execute({ query: "missing" }).destinations.length, 0);
  assert.equal(list.tool.execute({ query: 123 }).ok, false);
  assert.equal(list.tool.execute(null).ok, false);
  link.textContent = "Feedy";
  assert.equal(list.tool.execute({ query: "feedy" }).destinations[0].label, "Feedy");
  assert.equal(assigned.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(tools.get("get_travny_agent_resources").tool.execute().resources)), [
    { name: "Concise guide", url: origin + "/llms.txt" },
    { name: "Full guide", url: origin + "/llms-full.txt" },
    { name: "API catalog", url: origin + "/.well-known/api-catalog" },
    { name: "ARD manifest", url: origin + "/.well-known/ard.json" },
    { name: "TVPI catalog", url: "https://tvpi.bartek.lol/api/channels" },
    { name: "TVPI playlist", url: "https://tvpi.bartek.lol/playlist.m3u" },
    { name: "Radio Bartek guide", url: origin + "/radio/index.md" },
    { name: "Radio Bartek now playing", url: origin + "/api/radio-station?station=travny" },
    { name: "Publications", url: origin + "/teksty/feed.xml" },
    { name: "CoCzyDziennik publishing guide", url: origin + "/przeglad/llms.txt" },
    { name: "Project atlas", url: origin + "/teksty/githubowa-kraina/atlas.json" },
    { name: "Infrastructure snapshot", url: origin + "/teksty/githubowa-kraina/infrastructure.json" },
    { name: "Sitemap", url: origin + "/sitemap.xml" },
    { name: "Search page catalog", url: origin + "/pagefind/pages.json" },
  ]);
  const siteSearch = tools.get("search_travny_pages").tool;
  assert.equal(siteSearch.annotations.readOnlyHint, true);
  assert.equal((await siteSearch.execute({ query: "x" })).ok, false);
  assert.equal((await siteSearch.execute({ query: "radio", url: "https://example.com" })).ok, false);
  assert.equal((await siteSearch.execute({ query: "radio", limit: 13 })).ok, false);
  const search = tools.get("search_travny_projects").tool;
  assert.equal(search.annotations.readOnlyHint, true);
  assert.equal((await search.execute()).regions.length, 1);
  assert.equal((await search.execute({ query: "dźwięku", region: "workshop" })).regions[0].items[0].name, "Audacity");
  assert.equal((await search.execute({ query: "missing" })).regions.length, 0);
  assert.equal((await search.execute({ region: "missing" })).regions.length, 0);
  assert.equal((await search.execute({ query: 123 })).ok, false);
  assert.equal((await search.execute({ url: "https://example.com" })).ok, false);
  const tvList = tools.get("get_travny_tv_channels").tool;
  assert.equal(tvList.annotations.readOnlyHint, true);
  const tvResult = await tvList.execute();
  assert.equal(tvResult.ok, true);
  assert.equal(tvResult.channels[0].streamUrl, "https://tvpi.bartek.lol/tvp1.m3u8");
  assert.equal((await tvList.execute({ slug: "tvp1" })).ok, false);
  const tvTool = tools.get("get_travny_tv_stream").tool;
  assert.equal(tvTool.annotations.readOnlyHint, true);
  const individual = await tvTool.execute({ slug: "tvp1" });
  assert.equal(individual.name, "TVP 1 HD");
  assert.equal(individual.playlistUrl, "https://tvpi.bartek.lol/tvp1.m3u");
  assert.equal((await tvTool.execute({ slug: "missing" })).ok, false);
  assert.equal((await tvTool.execute({ slug: "../push" })).ok, false);
  const nowTool = tools.get("get_travny_radio_now").tool;
  assert.equal(nowTool.annotations.readOnlyHint, true);
  const track = await nowTool.execute();
  assert.equal(track.ok, true);
  assert.equal(track.now.title, "Current Mix");
  assert.equal(track.now.artist, "DJ");
  assert.equal(track.now.album, "Album");
  assert.equal(track.now.cover, "https://radio-bartek.taild44c6c.ts.net/artwork/0123456789abcdefabcd.jpg");
  assert.equal(track.streamUrl, origin === "https://bartek.lol" ? "https://radio.bartek.lol/radiobartek.mp3" : "https://radio-bartek.taild44c6c.ts.net/radiobartek.mp3");
  assert.equal(track.playerUrl, origin + "/#radio");
  assert.equal(track.infoUrl, origin + "/radio/");
  assert.equal(tvResult.playlistUrl, "https://tvpi.bartek.lol/playlist.m3u");
  assert.equal(radioCalls.length, 1);
  assert.equal(radioCalls[0].url, "/api/radio-station?station=travny");
  assert.equal(radioCalls[0].options.cache, "no-store");
  assert.equal((await nowTool.execute({ station: "unknown" })).ok, false);
  assert.equal(radioCalls.length, 1);
  assert.equal(tools.get("open_travny_destination").tool.execute({ destination: "unknown" }).ok, false);
  assert.equal(tools.get("open_travny_destination").tool.execute({ destination: "Feedy" }).ok, true);
  assert.equal(assigned[0], "https://trvny.github.io/feedseek/");
  links.length = 0;
  tools.clear();
  runInNewContext(source, {
    document: { querySelectorAll: () => [] },
    navigator: { modelContext: { registerTool: (tool, options) => tools.set(tool.name, { tool, options }) } },
    window: new EventTarget(), AbortController, console,
  });
  assert.equal(tools.size, 10);
  assert.equal(tools.get("list_travny_destinations").tool.execute().destinations.length, 0);
  assert.equal(tools.get("get_travny_agent_resources").tool.execute().resources.length, 14);
  const cached = new Event("pagehide");
  cached.persisted = true;
  window.dispatchEvent(cached);
  assert.equal(list.options.signal.aborted, false);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(list.options.signal.aborted, true);
});
}

test("atlas search finds advertised multi-word queries against the real catalog", async () => {
  const source = await readFile(new URL("../site/assets/webmcp.js", import.meta.url), "utf8");
  const atlas = JSON.parse(await readFile(new URL("../site/teksty/githubowa-kraina/atlas.json", import.meta.url), "utf8"));
  const tools = new Map();
  runInNewContext(source, {
    fetch: async url => {
      assert.equal(url, "/teksty/githubowa-kraina/atlas.json");
      return Response.json(atlas);
    },
    document: {
      modelContext: { registerTool: tool => tools.set(tool.name, tool) },
      querySelectorAll: () => [],
    },
    window: new EventTarget(), AbortController, AbortSignal, console,
  });
  const search = tools.get("search_travny_projects");
  const names = async query => {
    const result = await search.execute({ query, region: "workshop" });
    assert.equal(result.ok, true);
    return Array.from(result.regions.flatMap(region => region.items.map(item => item.name)));
  };
  assert.deepEqual(await names("SpaceMolt tools"), ["SpaceMolt / SMX"]);
  assert.deepEqual(await names("desktop pets"), ["GPTomek pet", "Loopling pet"]);
  assert.deepEqual(await names("  TOOLS   spacemolt  "), ["SpaceMolt / SMX"]);
  assert.deepEqual(await names("SpaceMolt missing"), []);
});

test("infrastructure connections use the public map snapshot and fixed URL", async () => {
  const source = await readFile(new URL("../site/assets/webmcp.js", import.meta.url), "utf8");
  const graph = JSON.parse(await readFile(new URL("../site/teksty/githubowa-kraina/infrastructure.json", import.meta.url), "utf8"));
  const tools = new Map();
  const requests = [];
  runInNewContext(source, {
    fetch: async url => { requests.push(url); return Response.json(graph); },
    document: { modelContext: { registerTool: tool => tools.set(tool.name, tool) } },
    window: new EventTarget(), AbortController, AbortSignal, console,
  });
  const tool = tools.get("get_travny_infrastructure_connections");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal((await tool.execute({ id: "https://example.com" })).ok, false);
  assert.equal((await tool.execute({ id: "pages", url: "https://example.com" })).ok, false);
  assert.equal(requests.length, 0);
  const info = await tool.execute({ id: "pages" });
  assert.equal(info.ok, true);
  assert.equal(info.node.id, "pages");
  assert.equal(info.snapshot, graph.snapshot);
  assert.equal(info.mapUrl, "https://bartek.lol/teksty/githubowa-kraina/universe#pages");
  assert.ok(info.connections.some(({ kind, direction, node }) => kind === "source" && direction === "incoming" && node.id === "repo-hub"));
  assert.ok(info.connections.some(({ direction }) => direction === "outgoing"));
  assert.deepEqual(requests, ["/teksty/githubowa-kraina/infrastructure.json"]);
  assert.equal((await tool.execute({ id: "unknown-node" })).error, "Unknown infrastructure node.");
});

test("digest preparation accepts CRLF and fills only the form", async () => {
  const source = await readFile(new URL("../site/assets/webmcp.js", import.meta.url), "utf8");
  const tools = new Map();
  let field = null;
  runInNewContext(source, {
    document: { modelContext: { registerTool: tool => tools.set(tool.name, tool) },
      getElementById: () => field, querySelectorAll: () => [] },
    window: new EventTarget(), AbortController, TextEncoder, console,
  });
  const tool = tools.get("prepare_coczydziennik_submission");
  const envelope = 'coczydziennik-v1\r\n{"date":"2026-12-06","title":"News","description":"Summary"}\r\n---\r\n## News';
  assert.equal(tool.execute({ envelope }).ok, false);
  field = { value: '' };
  assert.equal(tool.execute({ envelope }).ok, true);
  assert.equal(field.value, envelope);
  const rich = envelope.replace('coczydziennik-v1','coczydziennik-v2').replace('"description":"Summary"','"description":"Summary","magazine":{"sections":[{"kind":"news","title":"Latest"}]}');
  assert.equal(tool.execute({ envelope: rich }).ok, true);
  assert.equal(field.value, rich);
  const magazineOnly = rich.replace(/\r\n## News$/, "");
  assert.equal(tool.execute({ envelope: magazineOnly }).ok, true);
  assert.equal(field.value, magazineOnly);
  assert.equal(tool.execute({ envelope: magazineOnly.replace('[{"kind":"news","title":"Latest"}]', '[]') }).ok, false);
  assert.equal(tool.execute({ envelope: envelope.replace(/\r\n## News$/, "") }).ok, false);
  assert.equal(tool.execute({ envelope: rich.replace('-v2','-v1') }).ok, false);
  assert.equal(tool.execute({ envelope: 'bad' }).ok, false);
  assert.equal(tool.execute({ envelope: envelope.replace('2026-12-06', '2026-02-31') }).ok, false);
  assert.equal(tool.execute({ envelope: envelope.replace('Summary', 'Bad\\u0000title') }).ok, false);
  assert.equal(tool.execute({ envelope: envelope + 'ą'.repeat(70000) }).ok, false);
});
