import { serviceFetch, WEATHER_STATE_URL } from '../functions/_shared/service-fetch.js';

export async function weatherResponse(context) {
  const cors = {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": "public, s-maxage=300, stale-while-revalidate=60",
  };
  try {
    const res = await serviceFetch(context, 'WEATHER_SERVICE')(WEATHER_STATE_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!res.ok) return new Response(`{"error":"upstream_${res.status}"}`, { status: 502, headers: cors });
    return new Response(await res.text(), { status: 200, headers: cors });
  } catch {
    return new Response(`{"error":"upstream_unreachable"}`, { status: 502, headers: cors });
  }
}
