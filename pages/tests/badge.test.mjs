import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { iconMarkup, matchModel, renderBadge } from "../functions/_shared/badge.js";
import { ECO, MARKS, paletteColour } from "../functions/_shared/eco.js";
import { catalogue, onRequestGet, resolve } from "../functions/badge/[[path]].js";

const ICON = '<svg fill="currentColor" fill-rule="evenodd" viewBox="0 0 24 24"><title>X</title><path d="M0 0h24v24H0z"></path></svg>';
const OCTICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="M1 1h22v22H1z"></path></svg>';
const WEBP = "UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAcQ/Y/+ByKi/wEA";

function context(path, query = "") {
  return { request: new Request(`https://bartek.lol/badge/${path}${query}`), params: { path: path.split("/") } };
}

// url -> body; unknown urls 404.
function router(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const [match, body] of routes) {
      if (url.includes(match)) {
        if (body instanceof Error) throw body;
        return new Response(body, { status: 200 });
      }
    }
    return new Response("nope", { status: 404 });
  };
  return { impl, calls };
}

const q = (s = "") => new URLSearchParams(s);

test("model ids map like upstream ModelIcon (first match wins)", () => {
  assert.equal(matchModel("deepseek/deepseek-chat").icon, "deepseek");
  assert.equal(matchModel("anthropic/claude-sonnet-4.5").icon, "claude");
  assert.equal(matchModel("openai/gpt-5-mini").icon, "openai");
  assert.equal(matchModel("glm-4.6").icon, "zai");
  assert.equal(matchModel("glm-4.5v").icon, "glmv");
  assert.equal(matchModel("google/gemini-2.5-flash").icon, "gemini");
  assert.equal(matchModel("moonshotai/kimi-k2").icon, "moonshot");
  assert.equal(matchModel("qwen/qwen3-coder").icon, "qwen");
  assert.equal(matchModel("totally-unknown-model"), null);
});

test("resolve: brand, eco, model, octicon, counter, status, mark, unknown", () => {
  assert.equal(resolve(["cloudflare.svg"], q()).spec.label, "Cloudflare");
  assert.equal(resolve(["kanarek.svg"], q()).spec.src, "inline");
  const model = resolve(["model", "deepseek", "deepseek-chat.svg"], q()).spec;
  assert.equal(model.label, "deepseek-chat");
  assert.equal(model.c1, "#4d6bfe");
  const oct = resolve(["o", "git-merge-queue.svg"], q("label=queue&color=green&value=3")).spec;
  assert.deepEqual([oct.icon, oct.label, oct.c1, oct.value], ["git-merge-queue", "queue", "#2da44e", "3"]);
  assert.equal(resolve(["feedseek", "feeds.svg"], q()).kind, "counter");
  assert.equal(resolve(["status", "kanarek.svg"], q()).kind, "status");
  assert.equal(resolve(["mark", "twojstar.svg"], q("size=9999")).size, 512);
  assert.equal(resolve(["mcp.svg"], q("label=MCP server")).spec.label, "MCP server");
  assert.equal(resolve(["nope.svg"], q()), null);
  assert.equal(resolve(["model"], q()), null);
  assert.equal(resolve(["o", "../etc.svg"], q()), null);
  assert.equal(resolve(["status", "evil.svg"], q()), null);
});

test("palette accepts names and hex only", () => {
  assert.deepEqual(paletteColour("gold"), ["#e0b84c", "#a8801f"]);
  assert.equal(paletteColour("#ff0000")[0], "#ff0000");
  assert.equal(paletteColour("ff0000")[1], "#8c0000");
  assert.equal(paletteColour("red;stroke:x"), null);
  assert.equal(paletteColour("url(#x)"), null);
});

test("label and value are escaped and capped", () => {
  const spec = resolve(["mcp.svg"], q("label=" + encodeURIComponent('<b>"x"&' + "y".repeat(80)) + "&value=%3Ci%3E")).spec;
  assert.equal(spec.label.length, 40);
  const svg = renderBadge({ ...spec, icon: null });
  assert.ok(svg.includes("&lt;b&gt;&quot;x&quot;&amp;"));
  assert.ok(svg.includes(">&lt;i&gt;</text>"));
  assert.ok(!svg.includes("<b>") && !svg.includes("<i>"));
});

test("XML-invalid label characters are stripped", () => {
  assert.equal(resolve(["mcp.svg"], q("label=test%00ba\u001Fdge%EF%BF%BF")).spec.label, "testbadge");
  const svg = renderBadge({ label: "a\u0000b\uD800c", c1: "#000", c2: "#000" });
  assert.ok(svg.includes(">abc</text>"));
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(svg));
  assert.equal(resolve(["mcp.svg"], q("label=%00%01")).spec.label, "MCP");
});

test("icon markup namespaces ids and rejects active content", () => {
  const out = iconMarkup('<svg viewBox="0 0 24 24"><path fill="url(#a)" d="M0 0"/><defs><linearGradient id="a"></linearGradient></defs></svg>', "b", "#111");
  assert.ok(out.includes('id="b-a"') && out.includes("url(#b-a)"));
  assert.equal(iconMarkup("<svg><script>alert(1)</script></svg>", "b", "#111"), null);
  assert.equal(iconMarkup('<svg><path onload="x()"/></svg>', "b", "#111"), null);
  assert.equal(iconMarkup('<svg><image href="https://evil/x.png"/></svg>', "b", "#111"), null);
  assert.equal(iconMarkup("<svg><style>*{}</style></svg>", "b", "#111"), null);
  assert.equal(iconMarkup("<svg><image href='https://evil/x.png'/></svg>", "b", "#111"), null);
  assert.equal(iconMarkup("<svg><image xlink:href=https://evil/x.png /></svg>", "b", "#111"), null);
  assert.equal(iconMarkup('<svg><path fill="url(https://evil/#g)" d="M0 0"/></svg>', "b", "#111"), null);
  const single = iconMarkup("<svg><defs><path id='a' d='M0 0'/></defs><use href='#a'/><rect fill='url(#a)'/></svg>", "b", "#111");
  assert.ok(single.includes("id='b-a'") && single.includes("href='#b-a'") && single.includes("url(#b-a)"));
  assert.ok(iconMarkup(ICON, "b", "#0a7559").includes('fill="#0a7559"'));
  assert.ok(iconMarkup(OCTICON, "b", "#e8590c", { fill: true }).includes('fill="#e8590c"'));
});

test("inline marks and eco rows are well-formed", () => {
  for (const [slug, row] of Object.entries(ECO)) {
    assert.match(row.c1, /^#[0-9a-f]{6}$/, slug);
    if (row.src === "inline") assert.ok(MARKS[row.icon], slug);
  }
  for (const body of Object.values(MARKS)) assert.ok(!/<script|\son\w+=|href=/i.test(body));
});

test("brand badge loads lobe icon from pinned CDN", async () => {
  const { impl, calls } = router([["icons-static-svg", ICON]]);
  const res = await onRequestGet(context("gpt.svg"), impl);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.match(res.headers.get("cache-control"), /s-maxage=86400/);
  assert.match(calls[0], /@lobehub\/icons-static-svg@[\d.]+\/icons\/openai\.svg$/);
  const svg = await res.text();
  assert.ok(svg.includes(">GPT</text>") && svg.includes('fill="#0a7559"'));
});

test("octicon badge fetches pinned octicons and fills them", async () => {
  const { impl, calls } = router([["@primer/octicons", OCTICON]]);
  const res = await onRequestGet(context("o/rocket.svg", "?label=launch&color=purple&value=v2"), impl);
  assert.match(calls[0], /@primer\/octicons@[\d.]+\/build\/svg\/rocket-24\.svg$/);
  const svg = await res.text();
  assert.ok(svg.includes('fill="#8250df"') && svg.includes(">launch</text>") && svg.includes(">v2</text>"));
});

test("selfh.st badges embed pinned WebP and carry credit", async () => {
  const calls = [];
  const fetchIcon = async (url, init) => {
    calls.push(url);
    assert.equal(init.redirect, "manual");
    return new Response(Buffer.from(WEBP, "base64"), { headers: { "content-type": "image/webp" } });
  };
  const res = await onRequestGet(context("selfhst/freshrss.svg", "?color=green&value=RSS"), fetchIcon);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /img-src data:/);
  assert.match(calls[0], /^https:\/\/raw\.githubusercontent\.com\/selfhst\/icons\/[a-f0-9]{40}\/sizes\/webp-160\/freshrss\.webp$/);
  const svg = await res.text();
  assert.ok(svg.includes(`href="data:image/webp;base64,${WEBP}"`));
  assert.ok(svg.includes("CC BY 4.0") && svg.includes(">FreshRSS</text>") && svg.includes(">RSS</text>"));
  assert.ok(catalogue().badges.some(row => row.slug === "selfhst-freshrss" && row.path === "/badge/selfhst/freshrss.svg"));
  assert.equal(resolve(["selfhst", "vaultwarden.svg"], q()).spec.icon, "vaultwarden");
  assert.equal(resolve(["selfhst", "../foo.svg"], q()), null);
});

test("selfh.st supports pinned CDN fallback and validates bytes independent of MIME", async () => {
  const calls = [];
  const res = await onRequestGet(context("selfhst/miniflux.svg"), async url => {
    calls.push(url);
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      return Response.redirect("https://example.net/unexpected.webp");
    }
    return new Response(Buffer.from(WEBP, "base64"), { headers: { "content-type": "application/octet-stream" } });
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /^https:\/\/cdn\.jsdelivr\.net\/gh\/selfhst\/icons@[a-f0-9]{40}\/sizes\/webp-160\/miniflux\.webp$/);
  assert.match(await res.text(), /data:image\/webp;base64,/);
});

test("selfh.st badge degrades on invalid or oversized upstream image", async () => {
  for (const body of [Buffer.from("<svg/>"), new Uint8Array(64 * 1024 + 1)]) {
    const res = await onRequestGet(context("selfhst/unknown.svg"), async () =>
      new Response(body, { headers: { "content-type": "image/webp" } }));
    assert.match(res.headers.get("cache-control"), /s-maxage=300/);
    assert.doesNotMatch(res.headers.get("content-security-policy"), /img-src data:/);
    assert.doesNotMatch(await res.text(), /<image\b/);
  }
});

test("16px-only octicons fall back and keep their viewBox", async () => {
  const small = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><path d="M1 1h14v14H1z"></path></svg>';
  const { impl, calls } = router([["git-pull-request-agent-16", small]]);
  const svg = await (await onRequestGet(context("o/git-pull-request-agent.svg"), impl)).text();
  assert.equal(calls.length, 2);
  assert.ok(svg.includes('viewBox="0 0 16 16"') && svg.includes("M1 1h14v14H1z"));
});

test("unusable 24px octicon still falls back to 16px", async () => {
  const small = '<svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"></path></svg>';
  const { impl } = router([["rocket-24", "<svg><script>x</script></svg>"], ["rocket-16", small]]);
  assert.ok((await (await onRequestGet(context("o/rocket.svg"), impl)).text()).includes("M2 2h12v12H2z"));
});

test("light colours get dark text and a visible icon ink", async () => {
  const { impl } = router([["@primer/octicons", OCTICON]]);
  const svg = await (await onRequestGet(context("o/star.svg", "?color=ffffff&label=hi"), impl)).text();
  assert.ok(svg.includes('fill="#1f2328" font-family') && !svg.includes('fill="#ffffff" fill-rule'));
  const dark = await (await onRequestGet(context("o/star.svg", "?color=navy&label=hi"), impl)).text();
  assert.ok(dark.includes('fill="#fff" font-family'));
});

test("inline mark needs no fetch; /mark renders bare square svg", async () => {
  const { impl, calls } = router([]);
  const badge = await (await onRequestGet(context("twojstar.svg"), impl)).text();
  assert.ok(badge.includes("#d4a83a") && badge.includes(">twojstar</text>"));
  const res = await onRequestGet(context("mark/papiesz.svg", "?size=128"), impl);
  const mark = await res.text();
  assert.equal(res.status, 200);
  assert.match(mark, /^<svg [^>]*width="128" height="128" viewBox="0 0 24 24"/);
  assert.equal(calls.length, 0);
});

test("counters read live sources and degrade to n/a", async () => {
  const page = '<b id="shown">3</b> / 3 feeds' + '<li data-search="a"></li>'.repeat(3);
  const { impl } = router([["@primer/octicons", OCTICON], ["feedseek", page]]);
  const res = await onRequestGet(context("feedseek/feeds.svg"), impl);
  assert.ok((await res.text()).includes(">3 feeds</text>"));
  assert.match(res.headers.get("cache-control"), /s-maxage=3600/);

  const tv = router([["tvpi", "#EXTM3U\n#EXTINF:-1,A\nu\n#EXTINF:-1,B\nu\n"]]);
  assert.ok((await (await onRequestGet(context("tvpi/channels.svg"), tv.impl)).text()).includes(">2 channels</text>"));

  const zero = router([["feedseek", "<b>0</b> / 0 feeds"]]);
  assert.ok((await (await onRequestGet(context("feedseek/feeds.svg"), zero.impl)).text()).includes(">0 feeds</text>"));

  const down = router([["tvpi", new Error("boom")]]);
  const bad = await onRequestGet(context("tvpi/channels.svg"), down.impl);
  assert.ok((await bad.text()).includes(">n/a</text>"));
  assert.match(bad.headers.get("cache-control"), /s-maxage=300/);
});

test("status badge shows up/down", async () => {
  const up = await (await onRequestGet(context("status/kanarek.svg"), router([["kanarek", '{"ok":true}']]).impl)).text();
  assert.ok(up.includes(">up</text>") && up.includes("#1a7f37"));
  const down = await (await onRequestGet(context("status/kanarek.svg"), router([["kanarek", '{"ok":false}']]).impl)).text();
  assert.ok(down.includes(">down</text>"));
  const broken = await (await onRequestGet(context("status/kanarek.svg"), router([["kanarek", "<html>"]]).impl)).text();
  assert.ok(broken.includes(">down</text>"));

  // Probe bypasses the 300s subrequest cache; ?color= applies to the label part.
  const seen = [];
  const spy = async (url, init) => {
    seen.push(init?.cf);
    return new Response('{"ok":true}');
  };
  const blue = await (await onRequestGet(context("status/kanarek.svg", "?color=blue"), spy)).text();
  assert.ok(seen.some((cf) => cf?.cacheTtl === 0));
  assert.ok(blue.includes('stop-color="#2f81f7"') && blue.includes(">up</text>"));
});

test("index.json lists every group; unknown is 404", async () => {
  const res = await onRequestGet(context("index.json"), router([]).impl);
  const data = await res.json();
  assert.deepEqual(data, catalogue());
  const groups = new Set(data.badges.map((b) => b.group));
  for (const g of ["Brand", "Apps", "Workshop", "Bots", "Reviewers", "Live", "AI & infra"]) assert.ok(groups.has(g), g);
  assert.equal((await onRequestGet(context("whatever.svg"), router([]).impl)).status, 404);
});


test("requested brand badges and Bench palettes resolve", () => {
  const slugs = ["brave","ai-studio","google-cloud","meta","nvidia","microsoft","nous-research","tencent","vercel","deep-mind","alibaba","antigravity","gemini-cli","grok-bot","kilo-code","meta-ai","venice","gemma","workers-ai","ollama","groq","devin","gemini","copilot"];
  const entries = catalogue().badges;
  for (const slug of slugs) {
    assert.equal(entries.filter(row => row.slug === slug).length, 1, slug);
    assert.equal(resolve([slug + ".svg"], new URLSearchParams()).spec.src, "lobe", slug);
  }
  const accents = {"benches":"#343b43","codebench":"#da2b1f","docbench":"#c7352b","streambench":"#55e6a5"};
  for (const [slug, color] of Object.entries(accents)) {
    assert.equal(resolve([slug + ".svg"], new URLSearchParams()).spec.c1, color, slug);
  }
});


test("additional model brands and Mistral marks", () => {
  for (const slug of ["nano-banana", "xiaomi-mi-mo", "hunyuan", "poolside", "muse", "minimax", "ling", "liquid", "dots-studio"]) {
    assert.equal(resolve([slug+".svg"], new URLSearchParams()).spec.src, "lobe");
  }
  for (const slug of ["mistral-7b", "codestral", "devstral", "magistral", "mistral-small", "mistral-medium", "mistral-large-4"]) {
    const spec = resolve([slug+".svg"], new URLSearchParams()).spec;
    assert.equal(spec.group, "Mistral models");
    assert.match(MARKS[spec.icon], /<svg width="24"/);
  }
});


test("Mistral model badges include original artwork without network fetches", async () => {
  const { impl, calls } = router([]);
  for (const slug of ["mistral-7b","codestral","devstral","magistral","mistral-small","mistral-medium","mistral-large-4"]) {
    const response = await onRequestGet(context(slug + ".svg"), impl);
    assert.equal(response.status, 200, slug);
    assert.match(await response.text(), /<svg width="24" height="24" viewBox="0 0 (?:160 160|152 134)"/, slug);
  }
  assert.equal(calls.length, 0);
});


test("bright brand gradients keep optional value text readable", () => {
  for (const slug of ["nvidia", "streambench", "kilo-code", "nano-banana"]) {
    const spec = resolve([slug+".svg"], q("value=live")).spec;
    assert.match(renderBadge({...spec, icon: null}), /fill="#1f2328"[^>]*>live<\/text>/, slug);
  }
});
