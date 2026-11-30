import { serviceFetch, WEATHER_STATE_URL } from '../functions/_shared/service-fetch.js';
import { loadPrivateJson } from '../functions/_shared/hub-backend.js';
import { tvCatalog } from './tv-api.js';

export const HOME_DATA_PATH = '/__hub/home-data';

// Returns the body already read, because the abort signal has to stay armed
// until then: a server that answers with headers immediately and then drips
// the body would otherwise hold the page render open with no bound at all.
// The timeout covers the whole exchange, not just the wait for headers.
async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 4500, parse = "text") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
    if (!response.ok) return { ok: false, body: null };
    return { ok: true, body: parse === "json" ? await response.json() : await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

async function getWeather(context) {
  try {
    const { ok, body } = await fetchWithTimeout(serviceFetch(context, 'WEATHER_SERVICE'), WEATHER_STATE_URL, {
      cf: { cacheTtl: 300, cacheEverything: true },
      headers: { accept: "application/json" },
    }, 4500, "json");
    return ok ? body : null;
  } catch {
    return null;
  }
}

// Catalog membership does not prove playback availability.
async function getChannels(context) {
  try {
    const { channels } = await tvCatalog(context);
    return channels.map(ch => ({
      ...ch, no: ch.number, tag: ch.slug.toUpperCase(), status: null,
    }));
  } catch {
    return [];
  }
}


export async function readHomeData(context) {
  const [channels, weatherState] = await Promise.all([getChannels(context), getWeather(context)]);
  return { channels, weatherState };
}

export async function homeDataResponse(context) {
  return Response.json(await readHomeData(context), { headers: { 'cache-control': 'no-store' } });
}

// Internal binding only; local readers remain available for rollback.
export function loadHomeData(context, timeoutMs = 5500) {
  return loadPrivateJson(context, {
    path: HOME_DATA_PATH,
    local: readHomeData,
    valid: data => Array.isArray(data?.channels) && Object.hasOwn(data, 'weatherState'),
    empty: { channels: [], weatherState: null },
    timeoutMs,
  });
}
