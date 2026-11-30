import { serviceFetch, WEATHER_STATE_URL } from '../functions/_shared/service-fetch.js';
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

// Internal binding only. Keep one deadline across delegation and local fallback.
async function readBoundHomeData(context, signal) {
  const binding = context.env?.HUB_BACKEND;
  if (binding) {
    try {
      const request = new Request(new URL(HOME_DATA_PATH, context.request.url), { signal });
      const response = await binding.fetch(request);
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data?.channels) && Object.hasOwn(data, 'weatherState')) return data;
      } else {
        void response.body?.cancel().catch(() => {});
      }
    } catch {
      // Transport, decode or abort failure.
    }
  }
  return signal.aborted ? { channels: [], weatherState: null } : readHomeData(context);
}

export async function loadHomeData(context, timeoutMs = 5500) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ channels: [], weatherState: null });
    }, timeoutMs);
  });
  try {
    return await Promise.race([readBoundHomeData(context, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
