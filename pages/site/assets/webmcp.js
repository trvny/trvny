"use strict";

(() => {
  const context = document.modelContext ?? globalThis.navigator?.modelContext;
  if (!context?.registerTool) return;

  const freeHub = window.location?.origin === "https://bartek.travny.workers.dev";
  const hubOrigin = freeHub ? "https://bartek.travny.workers.dev" : "https://bartek.lol";

  function currentDestinations() {
    const links = [...document.querySelectorAll(".trvny-nav-link[href]")].slice(0, 32);
    const seen = new Set();
    return links.flatMap((link) => {
      const label = (link.firstChild?.textContent || link.textContent || "").trim();
      if (!label || seen.has(label)) return [];
      seen.add(label);
      return [{ label, url: link.href }];
    });
  }

  const ownerKey = Symbol.for("travny.hub.webmcp.lifecycle");
  const previous = globalThis[ownerKey];
  if (previous && typeof previous.abort === "function") previous.abort();

  const lifecycle = new AbortController();
  globalThis[ownerKey] = lifecycle;
  const cleanup = () => {
    lifecycle.abort();
    if (globalThis[ownerKey] === lifecycle) delete globalThis[ownerKey];
  };
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) cleanup();
  }, { signal: lifecycle.signal });

  const tool = {
    name: "open_travny_destination",
    title: "Open a TRAVNY destination",
    description: "Start browser navigation to one destination exposed by the current TRAVNY site menu.",
    inputSchema: {
      type: "object",
      properties: {
        destination: {
          type: "string",
          description: "Exact current menu label from list_travny_destinations.",
        },
      },
      required: ["destination"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, untrustedContentHint: false },
    execute(input = {}) {
      const destinations = currentDestinations();
      const names = destinations.map(({ label }) => label);
      const destination = input && typeof input === "object" ? input.destination : undefined;
      if (typeof destination !== "string") {
        return { ok: false, error: "destination must be a string.", availableDestinations: names };
      }
      const target = destinations.find(({ label }) => label === destination);
      if (!target) {
        return { ok: false, error: "Unknown destination.", availableDestinations: names };
      }
      window.location.assign(target.url);
      return { ok: true, navigationStarted: true, destination: target.label, url: target.url };
    },
  };


  const readDestinations = {
    name: "list_travny_destinations",
    title: "List TRAVNY destinations",
    description: "Find public projects and services in the current TRAVNY menu without navigating.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: 100 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: false },
    execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        return { ok: false, error: "input must be an object." };
      }
      const { query = "" } = input;
      if (typeof query !== "string" || query.length > 100) {
        return { ok: false, error: "query must be a string of at most 100 characters." };
      }
      const needle = query.trim().toLowerCase();
      return { ok: true, destinations: currentDestinations().filter(({ label, url }) =>
        (label + " " + url).toLowerCase().includes(needle)) };
    },
  };

  const infrastructurePath = "/teksty/githubowa-kraina/infrastructure.json";
  const catalogue = {
    name: "get_travny_agent_resources",
    title: "Get TRAVNY agent resources",
    description: "Discover hub guides, API catalog, ARD manifest, publications, sitemap and structured project atlas.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, untrustedContentHint: false },
    execute() {
      const base = hubOrigin;
      return { resources: [
        { name: "Concise guide", url: base + "/llms.txt" },
        { name: "Full guide", url: base + "/llms-full.txt" },
        { name: "API catalog", url: base + "/.well-known/api-catalog" },
        { name: "ARD manifest", url: base + "/.well-known/ard.json" },
        { name: "TVPI catalog", url: "https://tvpi.bartek.lol/api/channels" },
        { name: "TVPI playlist", url: "https://tvpi.bartek.lol/playlist.m3u" },
        { name: "Radio Bartek guide", url: base + "/radio/index.md" },
        { name: "Radio Bartek now playing", url: base + "/api/radio-station?station=travny" },
        { name: "Publications", url: base + "/teksty/feed.xml" },
        { name: "CoCzyDziennik publishing guide", url: base + "/przeglad/llms.txt" },
        { name: "Project atlas", url: base + "/teksty/githubowa-kraina/atlas.json" },
        { name: "Infrastructure snapshot", url: base + infrastructurePath },
        { name: "Sitemap", url: base + "/sitemap.xml" },
        { name: "Search page catalog", url: base + "/pagefind/pages.json" },
      ] };
    },
  };

  const radioNow = {
    name: "get_travny_radio_now",
    title: "Get Radio Bartek now playing",
    description: "Read live track metadata and listening links from the fixed Radio Bartek hub API.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) {
        return { ok: false, error: "No input parameters supported." };
      }
      try {
        const response = await fetch("/api/radio-station?station=travny", {
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error("metadata unavailable");
        const current = await response.json();
        if (current.kind !== "track" || typeof current.title !== "string" || !current.title) {
          throw new Error("invalid metadata");
        }
        function str(value) {
          return typeof value === "string" ? value.slice(0, 200) : "";
        }
        const cover = str(current.cover);
        return {
          ok: true,
          station: "Radio Bartek",
          now: {
            title: str(current.title),
            artist: str(current.artist),
            album: str(current.album),
            cover: /^https:\/\/radio-bartek\.taild44c6c\.ts\.net\/artwork\/[a-f0-9]{20}\.(?:jpg|png)$/.test(cover) ? cover : "",
          },
          streamUrl: freeHub ? "https://radio-bartek.taild44c6c.ts.net/radiobartek.mp3" : "https://radio.bartek.lol/radiobartek.mp3",
          playerUrl: hubOrigin + "/#radio",
          infoUrl: hubOrigin + "/radio/",
        };
      } catch {
        return { ok: false, error: "Radio metadata temporarily unavailable." };
      }
    },
  };

  async function tvRead() {
    const response = await fetch("/tv/api/channels", {
      cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("TVPI catalog unavailable");
    const data = await response.json();
    if (!Array.isArray(data.channels)) throw new Error("Invalid TVPI catalog");
    const channels = data.channels.filter(ch => typeof ch.slug === "string"
      && /^[a-z0-9-]{1,32}$/.test(ch.slug)).map(ch => ({
        number: String(ch.number).slice(0, 3),
        slug: ch.slug,
        name: typeof ch.name === "string" ? ch.name.slice(0, 100) : ch.slug,
        streamUrl: "https://tvpi.bartek.lol/" + ch.slug + ".m3u8",
      }));
    return { channels, playlistUrl: "https://tvpi.bartek.lol/playlist.m3u" };
  }

  const tvList = {
    name: "get_travny_tv_channels",
    title: "List TRAVNY TV channels",
    description: "Read the public TVPI channel catalog and canonical TVPI stream links.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) {
        return { ok: false, error: "No parameters supported." };
      }
      try {
        return { ok: true, ...(await tvRead()) };
      } catch {
        return { ok: false, error: "TVPI metadata temporarily unavailable." };
      }
    },
  };

  const tvStream = {
    name: "get_travny_tv_stream",
    title: "Get stable TRAVNY TV stream",
    description: "Get one channel's stable playlist and HLS link. Does not control playback.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string", description: "Exact channel slug, e.g. tvp1." } },
      required: ["slug"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).length !== 1 || typeof input.slug !== "string"
        || !/^[a-z0-9-]{1,32}$/.test(input.slug)) {
        return { ok: false, error: "Valid channel slug required." };
      }
      try {
        const { channels } = await tvRead();
        const channel = channels.find(ch => ch.slug === input.slug);
        return channel
          ? { ok: true, ...channel, playlistUrl: 'https://tvpi.bartek.lol/' + channel.slug + '.m3u' }
          : { ok: false, error: "Unknown channel." };
      } catch {
        return { ok: false, error: "TVPI metadata temporarily unavailable." };
      }
    },
  };

  const infrastructure = {
    name: "get_travny_infrastructure_connections",
    title: "Read TRAVNY infrastructure connections",
    description: "Look up one node and its direct, typed connections in the public infrastructure snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", maxLength: 64, pattern: "^[a-z0-9-]+$", description: "Node ID from infrastructure.json, for example pages or w-weather." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).length !== 1 || typeof input.id !== "string"
        || !/^[a-z0-9-]{1,64}$/.test(input.id)) {
        return { ok: false, error: "Valid infrastructure node ID required." };
      }
      try {
        const response = await fetch(infrastructurePath, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error("Infrastructure unavailable");
        const { snapshot, nodes, edges } = await response.json();
        const nodeById = new Map(nodes.map(node => [node.id, node]));
        const node = nodeById.get(input.id);
        if (!node) return { ok: false, error: "Unknown infrastructure node." };
        const summary = ({ id, label, kind, sub, url }) => ({ id, label, kind, role: sub, ...(url ? { url } : {}) });
        const connections = edges.filter(([from, to]) => from === node.id || to === node.id)
          .map(([from, to, kind]) => ({
            kind,
            direction: from === node.id ? "outgoing" : "incoming",
            node: summary(nodeById.get(from === node.id ? to : from)),
          }));
        return {
          ok: true, snapshot, node: summary(node), connections,
          mapUrl: hubOrigin + "/teksty/githubowa-kraina/universe#" + node.id,
        };
      } catch {
        return { ok: false, error: "Infrastructure snapshot temporarily unavailable." };
      }
    },
  };

  const projectSearch = {
    name: "search_travny_projects",
    title: "Search GitHubowa Kraina",
    description: "Search public project regions and workshop places by name, description or URL, including translated names. Empty query lists the atlas.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 100 },
        region: { type: "string", maxLength: 64, description: "Optional exact region ID, e.g. workshop." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(key => key !== "query" && key !== "region")) {
        return { ok: false, error: "Invalid parameters." };
      }
      const { query = "", region = "" } = input;
      if (typeof query !== "string" || query.length > 100
        || typeof region !== "string" || region.length > 64) {
        return { ok: false, error: "Invalid query or region." };
      }
      try {
        const response = await fetch("/teksty/githubowa-kraina/atlas.json", {
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error("Atlas unavailable");
        const data = await response.json();
        if (!Array.isArray(data.regions)) throw new Error("Invalid atlas");
        const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const matches = entry => {
          const haystack = [entry.id, entry.name, entry.description, entry.url,
            ...Object.values(entry.translations || {}).flatMap(t => [t.name, t.description])]
            .join(" ").toLowerCase();
          return terms.every(term => haystack.includes(term));
        };
        const summary = ({ name, description, url }) => ({ name, description, url });
        const regions = data.regions.filter(r => !region || r.id === region).flatMap(r => {
          const regionMatches = matches(r);
          const items = (regionMatches ? r.items : r.items.filter(matches)).map(summary);
          return regionMatches || items.length ? [{ id: r.id, ...summary(r), items }] : [];
        });
        return { ok: true, regions };
      } catch {
        return { ok: false, error: "Project atlas temporarily unavailable." };
      }
    },
  };

  const siteSearch = {
    name: "search_travny_pages",
    title: "Search TRAVNY pages",
    description: "Full-text search of public hub HTML, including articles, daily editions and documentation. Returns canonical URLs and plain excerpts. Excludes noindex pages.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 100 },
        limit: { type: "integer", minimum: 1, maximum: 12 },
      },
      required: ["query"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    async execute(input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(key => key !== "query" && key !== "limit")
        || typeof input.query !== "string" || input.query.trim().length < 2 || input.query.length > 100
        || (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 12))) {
        return { ok: false, error: "Valid query and optional limit (1–12) required." };
      }
      try {
        const { searchHub } = await import("/assets/site-search.mjs?v=2");
        return { ok: true, results: await searchHub(input.query, input.limit) };
      } catch {
        return { ok: false, error: "Page search temporarily unavailable." };
      }
    },
  };

  const prepareDigest = {
    name: "prepare_coczydziennik_submission",
    title: "Prepare CoCzyDziennik issue",
    description: "Fill the inbox form with a v1 or v2 digest envelope. Does not validate magazine contents, publish or request credentials.",
    inputSchema: { type: "object", properties: { envelope: { type: "string", maxLength: 131072 } }, required: ["envelope"], additionalProperties: false },
    annotations: { readOnlyHint: false },
    execute(input = {}) {
      const envelope = input?.envelope;
      const encoder = new TextEncoder();
      const parts = typeof envelope === "string" && /^coczydziennik-v([12])\r?\n([^\r\n]+)\r?\n---(?:\r?\n([\s\S]*))?$/u.exec(envelope);
      if (!parts || encoder.encode(envelope).length > 131072 || encoder.encode(parts[3] ?? "").length > 102400) {
        return { ok: false, error: "Invalid digest envelope." };
      }
      try {
        const meta = JSON.parse(parts[2]);
        const date = typeof meta?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(meta.date)
          ? new Date(meta.date + "T00:00:00Z") : null;
        const rich = parts[1] === "2";
        const allowed = rich ? ["date", "title", "description", "magazine"] : ["date", "title", "description"];
        const hasSections = rich && Array.isArray(meta?.magazine?.sections) && meta.magazine.sections.length > 0;
        if (!(parts[3] ?? "").trim() && !hasSections) return { ok: false, error: "Invalid digest envelope." };
        if (!meta || Object.keys(meta).length !== allowed.length || Object.keys(meta).some(key => !allowed.includes(key))
          || (rich && (!meta.magazine || typeof meta.magazine !== "object" || Array.isArray(meta.magazine))) || !date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== meta.date
          || !["title", "description"].every((key, index) => typeof meta[key] === "string" && meta[key].trim()
            && [...meta[key]].length <= [160, 500][index]
            && ![...meta[key]].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) {
          return { ok: false, error: "Invalid digest metadata." };
        }
      } catch {
        return { ok: false, error: "Invalid digest metadata." };
      }
      const field = document.getElementById?.("digest-envelope");
      if (!field) return { ok: false, error: "Open /przeglad/inbox/ first." };
      field.value = envelope;
      return { ok: true, status: "Prepared. Server validates on submission; review and submit manually." };
    },
  };
  const definitions = [tool, readDestinations, catalogue, radioNow, tvList, tvStream, projectSearch, infrastructure, siteSearch, prepareDigest];
  for (const definition of definitions) {
    try {
      Promise.resolve(context.registerTool(definition, { signal: lifecycle.signal }))
        .catch((error) => console.warn("TRAVNY WebMCP registration failed", error));
    } catch (error) {
      console.warn("TRAVNY WebMCP registration failed", error);
    }
  }
})();
