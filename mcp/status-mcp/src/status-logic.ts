export type HealthVerdict = "ok" | "degraded" | "down";

interface FeedVerdictInput {
  pipelineOk: boolean;
  pipelineKnown?: boolean;
  indexFresh?: boolean;
  registryAvailable: boolean;
  inventoryAvailable: boolean;
  missing: number;
  tiny: number;
}

export function feedVerdict(input: FeedVerdictInput): HealthVerdict {
  if (!input.pipelineOk && input.pipelineKnown !== false) return "down";
  if (!input.pipelineOk || input.indexFresh === false || !input.registryAvailable || !input.inventoryAvailable || input.missing > 0 || input.tiny > 0) return "degraded";
  return "ok";
}

interface AutkaVerdictInput {
  healthy: boolean;
  offersAvailable: boolean;
  sourcesAvailable: boolean;
  offers: number | null;
}

export function autkaVerdict(input: AutkaVerdictInput): HealthVerdict {
  if (!input.healthy) return "down";
  if (!input.offersAvailable || !input.sourcesAvailable || input.offers === 0) return "degraded";
  return "ok";
}

export const PROJECTS = ["tvpi", "feeds", "weather", "autka", "kanarek"] as const;
export type Project = (typeof PROJECTS)[number];

export function parseStatusArgs(value: unknown): { project?: Project; deep: boolean; detail: boolean } | null {
  if (value === undefined) return { deep: false, detail: false };
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const args = value as Record<string, unknown>;
  if (Object.keys(args).some(key => !["project", "deep", "detail"].includes(key))) return null;
  if (args.project !== undefined && !PROJECTS.includes(args.project as Project)) return null;
  if (args.deep !== undefined && typeof args.deep !== "boolean") return null;
  if (args.detail !== undefined && typeof args.detail !== "boolean") return null;
  return { project: args.project as Project | undefined, deep: args.deep === true, detail: args.detail === true };
}

// The Feedseek generator emits a compact metadata object followed by items.
// Parse only that prefix; reject malformed or changed formats as unavailable.
export function parseIndexHeader(prefix: string): { generated_at: string; item_count: number } | null {
  const end = prefix.indexOf(',"items":[');
  if (end < 0) return null;
  try {
    const data = JSON.parse(`${prefix.slice(0, end)}}`) as { generated_at?: unknown; item_count?: unknown };
    if (typeof data.generated_at !== "string" || !Number.isFinite(Date.parse(data.generated_at)) ||
        typeof data.item_count !== "number" || !Number.isSafeInteger(data.item_count) || data.item_count < 0) return null;
    return { generated_at: data.generated_at, item_count: data.item_count };
  } catch { return null; }
}

export function inspectCatalog(value: unknown): { count: number; present: number; empty: string[]; mismatch: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const catalog = value as { feed_count?: unknown; feeds?: unknown };
  if (typeof catalog.feed_count !== "number" || !Number.isSafeInteger(catalog.feed_count) || catalog.feed_count < 0 || !Array.isArray(catalog.feeds)) return null;
  const keys = new Set<string>();
  const empty: string[] = [];
  for (const feed of catalog.feeds) {
    if (!feed || typeof feed !== "object" || typeof feed.key !== "string" || !feed.key || feed.key.length > 128 ||
      !Number.isSafeInteger(feed.entry_count) || feed.entry_count < 0 || keys.has(feed.key)) return null;
    keys.add(feed.key);
    if (feed.entry_count === 0) empty.push(feed.key);
  }
  return { count: catalog.feed_count, present: keys.size, empty, mismatch: Math.abs(catalog.feed_count - keys.size) };
}
