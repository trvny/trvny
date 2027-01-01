// KV keys and the readers shared by the Worker routes, HTTP API and MCP.
import { CONFIG } from "./config";
import type { Env } from "./sources";
import type { DayEnsemble, ForecastState } from "./types";

export const K = {
  entries: "entries",
  baselineCurrent: "baseline:current",
  baselineForecast: "baseline:forecast",
  baselineAir: "baseline:air",
  warnings: "warnings:active",
  current: "state:current",
  forecast: "state:forecast",
  lastGood: "lastgood:current",
  statusCurrent: "status:current",
  statusForecast: "status:forecast",
  pendingCurrent: "pending:current",
  pendingForecast: "pending:forecast",
} as const;

export async function load<T>(env: Env, key: string): Promise<T | null> {
  return env.WEATHER_KV.get(key, "json") as Promise<T | null>;
}

/** YYYY-MM-DD in the forecast time zone. */
export function localToday(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: CONFIG.tz }).format(new Date());
}

/** Upcoming days only, so a stalled forecast cycle shrinks instead of showing the past. */
export async function loadForecast(env: Env): Promise<ForecastState> {
  const stored = await load<ForecastState>(env, K.forecast);
  // Before the first cycle writes state:forecast, the baseline is the closest thing available.
  const days = stored?.days ?? (await load<DayEnsemble[]>(env, K.baselineForecast)) ?? [];
  const today = localToday();
  return {
    updatedAt: stored?.updatedAt ?? null,
    days: days.filter((day) => day.date >= today).slice(0, CONFIG.visibleForecastDays),
  };
}
