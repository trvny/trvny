// Source: https://github.com/selfhst/icons (CC BY 4.0).
import type { BadgeSpec, IconParts } from "./types.ts";

const REVISION = "0932d7275c8f0b12a8f07fcf699b0fa6a99ab251";
const BASES = [
  `https://raw.githubusercontent.com/selfhst/icons/${REVISION}/sizes/webp-160`,
  `https://cdn.jsdelivr.net/gh/selfhst/icons@${REVISION}/sizes/webp-160`,
];
const MAX_BYTES = 64 * 1024;
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const SELFHOSTED: Record<string, [string, string]> = {
  caddy: ["Caddy", "https://caddyserver.com/"],
  docker: ["Docker", "https://www.docker.com/"],
  freshrss: ["FreshRSS", "https://freshrss.org/"],
  "home-assistant": ["Home Assistant", "https://www.home-assistant.io/"],
  immich: ["Immich", "https://immich.app/"],
  jellyfin: ["Jellyfin", "https://jellyfin.org/"],
  miniflux: ["Miniflux", "https://miniflux.app/"],
  navidrome: ["Navidrome", "https://www.navidrome.org/"],
  nginx: ["NGINX", "https://nginx.org/"],
  syncthing: ["Syncthing", "https://syncthing.net/"],
  tailscale: ["Tailscale", "https://tailscale.com/"],
  "uptime-kuma": ["Uptime Kuma", "https://github.com/louislam/uptime-kuma"],
};

export function selfhstSpec(slug: string): BadgeSpec | null {
  if (!SLUG.test(slug)) return null;
  const label = Object.hasOwn(SELFHOSTED, slug) ? SELFHOSTED[slug][0] : slug;
  return { src: "selfhst", icon: slug, label, c1: "#375274", c2: "#21344d" };
}

export function selfhstCredit(slug: string): string {
  return `Icon by selfh.st/icons, composed into a badge. Source: https://github.com/selfhst/icons/blob/${REVISION}/sizes/webp-160/${slug}.webp. CC BY 4.0: https://creativecommons.org/licenses/by/4.0/`;
}

export async function selfhstParts(fetchImpl: typeof fetch, slug: string, signal: AbortSignal): Promise<IconParts | null> {
  for (const base of BASES) {
    try {
      // Check the response ourselves for Workers without fetch_redirect_error.
      const res = await fetchImpl(`${base}/${slug}.webp`, { signal, redirect: "manual" });
      if (!res.ok || !res.body) continue;
      const parts = await readWebp(res.body);
      if (parts) return parts;
    } catch {
      if (signal.aborted) break;
    }
  }
  return null;
}

async function readWebp(stream: ReadableStream): Promise<IconParts | null> {
  // Embed image bytes only. The upstream response never supplies SVG markup or attributes.
  const reader = stream.getReader();
  const data = new Uint8Array(MAX_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      data.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  const signature = new TextDecoder().decode(data.subarray(0, 12));
  if (length < 20 || !signature.startsWith("RIFF") || !signature.endsWith("WEBP") ||
      new DataView(data.buffer).getUint32(4, true) !== length - 8) return null;
  let bytes = "";
  for (let offset = 0; offset < length; offset += 8192) {
    bytes += String.fromCharCode(...data.subarray(offset, Math.min(offset + 8192, length)));
  }
  return {
    keep: "",
    body: `<image width="24" height="24" href="data:image/webp;base64,${btoa(bytes)}"/>`,
    viewBox: "0 0 24 24",
  };
}
