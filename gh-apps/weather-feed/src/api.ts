// Compact read-only views for programs and agents: one or two KV reads, small payloads.
import { CONFIG } from "./config";
import { CONDITION_PL } from "./ensemble";
import type { Env } from "./sources";
import { K, load, loadForecast } from "./store";
import type { CurrentState } from "./types";
import { warningEndTimeMs as warsawTimeMs, warningIsExpired } from "./warnings";

export const UNAVAILABLE = "Weather data is not available yet.";

const toIso = (value: string | null): string | null => {
  const ms = warsawTimeMs(value);
  return ms === null ? null : new Date(ms).toISOString();
};

export async function currentWeather(env: Env, now = Date.now()) {
  const state = await load<CurrentState>(env, K.current);
  if (!state) return null;
  const { ensemble, airQuality } = state;
  return {
    place: CONFIG.place,
    observedAt: ensemble.observedAt,
    stale: !(now - Date.parse(ensemble.observedAt) <= CONFIG.currentStaleAfterMs),
    condition: ensemble.condition,
    conditionPl: CONDITION_PL[ensemble.condition],
    tempC: ensemble.tempC.median,
    feelsC: ensemble.feelsC.median,
    humidityPct: ensemble.humidity.median,
    pressureHpa: ensemble.pressureHpa.median,
    windMs: ensemble.windMs.median,
    precipMm: ensemble.precipMm.median,
    sources: ensemble.sources.length,
    airQuality: airQuality && {
      observedAt: airQuality.observedAt,
      stale: !(now - Date.parse(airQuality.observedAt) <= CONFIG.currentStaleAfterMs),
      europeanAqi: airQuality.europeanAqi,
      pm25: airQuality.pm25,
      pm10: airQuality.pm10,
      topPollen: airQuality.topPollen?.species ?? null,
    },
    // Full IMGW text stays in /state.json.
    warnings: state.warnings.filter((warning) => !warningIsExpired(warning, now)).map((warning) => ({
      category: warning.category,
      event: warning.event,
      level: warning.level,
      from: toIso(warning.from),
      to: toIso(warning.to),
    })),
  };
}

/** Whole days from 1 to the visible forecast length; absent means all of them. */
export function parseDays(value: unknown): number | null {
  if (value === undefined || value === null) return CONFIG.visibleForecastDays;
  const days = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= CONFIG.visibleForecastDays
    ? days
    : null;
}

export async function forecastWeather(env: Env, days: number, now = Date.now()) {
  const forecast = await loadForecast(env);
  if (forecast.days.length === 0) return null;
  return {
    place: CONFIG.place,
    updatedAt: forecast.updatedAt,
    stale: !(forecast.updatedAt && now - Date.parse(forecast.updatedAt) <= CONFIG.forecastStaleAfterMs),
    days: forecast.days.slice(0, days).map((day) => ({
      date: day.date,
      condition: day.condition,
      conditionPl: CONDITION_PL[day.condition],
      tMinC: day.tMinC.median,
      tMaxC: day.tMaxC.median,
      precipMm: day.precipMm.median,
      precipProbPct: day.precipProb.median,
    })),
  };
}

const localTime = (iso: string): string => new Intl.DateTimeFormat("sv-SE", {
  timeZone: CONFIG.tz, dateStyle: "short", timeStyle: "short",
}).format(new Date(iso));

const value = (number: number | null, unit: string): string => number === null ? "brak danych" : `${number}${unit}`;

export function currentText(
  weather: NonNullable<Awaited<ReturnType<typeof currentWeather>>>,
  now = Date.now(),
): string {
  const warnings = weather.warnings.map((warning) => {
    const level = warning.level === null ? "" : ` st. ${warning.level}`;
    // A warning issued ahead of time must not read as already in force.
    const since = warning.from && Date.parse(warning.from) > now ? ` od ${localTime(warning.from)}` : "";
    const until = warning.to ? ` do ${localTime(warning.to)}` : "";
    return `${warning.event}${level}${since}${until}`;
  });
  const aqi = weather.airQuality?.europeanAqi;
  return [
    `${weather.place}: ${value(weather.tempC, "°C")} (odczuwalna ${value(weather.feelsC, "°C")}), ${weather.conditionPl}.`,
    `Wiatr ${value(weather.windMs, " m/s")}, wilgotność ${value(weather.humidityPct, "%")}, opad ${value(weather.precipMm, " mm")}.`,
    ...(aqi === null || aqi === undefined ? []
      : [`AQI (EU) ${aqi}${weather.airQuality?.stale ? " (NIEAKTUALNE)" : ""}.`]),
    `Ostrzeżenia IMGW: ${warnings.length ? warnings.join("; ") : "brak w danych"}.`,
    `Stan z ${localTime(weather.observedAt)}${weather.stale ? " (NIEAKTUALNE)" : ""}.`,
  ].join("\n");
}

export function forecastText(forecast: NonNullable<Awaited<ReturnType<typeof forecastWeather>>>): string {
  return [
    `${forecast.place}, prognoza${forecast.stale ? " (NIEAKTUALNA)" : ""}:`,
    ...forecast.days.map((day) => `${day.date}: ${value(day.tMinC, "°C")} do ${value(day.tMaxC, "°C")}, `
      + `${day.conditionPl}, opady ${value(day.precipProbPct, "%")} / ${value(day.precipMm, " mm")}`),
  ].join("\n");
}

export async function strongEtag(body: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return '"' + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("") + '"';
}

/** If-None-Match comparison; quoted entity-tags may contain commas and '*' (RFC 9110). */
export function etagMatches(header: string, etag: string): boolean {
  return header.trim() === "*" ||
    (header.match(/(?:W\/)?"[^"]*"/g) ?? []).some((tag) => tag.replace(/^W\//, "") === etag);
}

function reply(body: string, type: string, status: number, extra: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": `${type}; charset=utf-8`,
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "etag",
      ...extra,
    },
  });
}

const failure = (status: number, error: string, extra: Record<string, string> = {}): Response =>
  reply(JSON.stringify({ error }), "application/json", status, { "cache-control": "no-store", ...extra });

const PREFLIGHT = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "If-None-Match",
  "access-control-max-age": "86400",
};

export async function apiResponse(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PREFLIGHT });
  const response = await route(request, env);
  return request.method === "HEAD" ? new Response(null, response) : response;
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/now" && url.pathname !== "/api/forecast") return failure(404, "not found");
  if (request.method !== "GET" && request.method !== "HEAD") {
    return failure(405, "method not allowed", { allow: "GET, HEAD" });
  }
  const asText = url.searchParams.get("format") === "text";
  let body: string;
  if (url.pathname === "/api/now") {
    const weather = await currentWeather(env);
    if (!weather) return failure(503, UNAVAILABLE);
    body = asText ? currentText(weather) + "\n" : JSON.stringify(weather);
  } else {
    const days = parseDays(url.searchParams.get("days"));
    if (days === null) return failure(400, `days must be a whole number from 1 to ${CONFIG.visibleForecastDays}`);
    const forecast = await forecastWeather(env, days);
    if (!forecast) return failure(503, UNAVAILABLE);
    body = asText ? forecastText(forecast) + "\n" : JSON.stringify(forecast);
  }
  const etag = await strongEtag(body);
  const headers = { "cache-control": "public, max-age=300", etag };
  if (etagMatches(request.headers.get("if-none-match") ?? "", etag)) {
    return new Response(null, { status: 304, headers: { ...headers, "access-control-allow-origin": "*" } });
  }
  return reply(body, asText ? "text/plain" : "application/json", 200, headers);
}
