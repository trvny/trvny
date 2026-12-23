import { forwardHubRequest, hubHead } from '../_shared/hub-backend.ts';
import type { HubContext } from '../_shared/types.ts';

const UPSTREAM = "https://api.radioparadise.com/api/now_playing?chan=0";
const MAX_BYTES = 32768;
const BOTEK_ORIGIN = "https://tg-assistant.travny.workers.dev";

export async function readJson(response: Response, maxBytes = MAX_BYTES): Promise<unknown> {
  if (!response.body) throw new Error("empty response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("response too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

function coverUrl(value: unknown): string {
  try {
    // String() keeps the URL constructor's own ToString coercion.
    const url = new URL(String(value));
    return url.protocol === "https:" && url.hostname === "img.radioparadise.com" &&
      !url.username && !url.password && !url.port && url.pathname.startsWith("/covers/") ? url.href : "";
  } catch { return ""; }
}

export function onRequestGet(context?: HubContext): Promise<Response> {
  // Tests call this with no context; radioNow never reads it, so the local
  // path is taken directly (forwardHubRequest would only probe env bindings).
  return context ? forwardHubRequest(context, radioNow) : radioNow();
}

export async function radioNow(): Promise<Response> {
  try {
    const upstream = await fetch(UPSTREAM, {
      signal: AbortSignal.timeout(6000),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 20, "400-599": 0 } },
    });
    if (!upstream.ok) throw new Error("upstream unavailable");
    // View cast over the upstream JSON; a non-object still throws on property
    // access exactly as before and lands in the catch below.
    const data = (await readJson(upstream)) as Record<string, unknown>;
    const title = text(data.title);
    const artist = text(data.artist);
    if (!title || !artist) throw new Error("missing track");
    return Response.json({ title, artist, album: text(data.album), cover: coverUrl(data.cover_med || data.cover) }, {
      headers: { "access-control-allow-origin": BOTEK_ORIGIN, "cache-control": "public, max-age=0, s-maxage=20" },
    });
  } catch {
    return Response.json({ error: "metadata_unavailable" }, { status: 502, headers: { "access-control-allow-origin": BOTEK_ORIGIN, "cache-control": "no-store" } });
  }
}

export function onRequestHead(context: HubContext): Promise<Response> {
  return hubHead(context, onRequestGet);
}
