// Serialized UTF-8 bytes, not token estimates. Bound repeated stateless context.
export const GROK_REQUEST_BYTES = 64 * 1024;
export const GROK_SESSION_BYTES = 192 * 1024;
export const GROK_TOOL_BYTES = 12 * 1024;
// Reserve requested output; reconcile any larger reported usage. Missing usage never releases budget.
export const GROK_OUTPUT_TOKENS = 32_768;
export const GROK_TOOL_OUTPUT_TOKENS = 16_384;
export const GROK_SESSION_OUTPUT_TOKENS = 114_688;

export function grokOutputLimit(wanted: unknown): number {
  return typeof wanted === 'number' && Number.isFinite(wanted)
    ? Math.max(1, Math.min(GROK_OUTPUT_TOKENS, Math.floor(wanted))) : GROK_OUTPUT_TOKENS;
}
// Reserve escaped tool output plus room for provider replay items. Exact admission follows.
export const GROK_REPLAY_RESERVE_BYTES = 2 * GROK_TOOL_BYTES + 4096;

const encoder = new TextEncoder();
export const PAGE_TOO_LARGE = { error: 'tool_page_item_too_large', hint: 'Use a narrower evidence window.' };

export function jsonBytes(serialized: string): number {
  return encoder.encode(serialized).byteLength;
}

// Keep structured pages intact; preserve actual offsets/line ranges.
type PageBuilder<T> = (..._args: [number]) => T;

export function fitToolPage<T extends Record<string, unknown>>(maxCount: number, page: PageBuilder<T>): T | typeof PAGE_TOO_LARGE {
  let count = maxCount;
  let result = page(count);
  while (jsonBytes(JSON.stringify(result)) > GROK_TOOL_BYTES && count > 0) {
    count = Math.floor(count / 2);
    result = page(count);
  }
  if ((count === 0 && maxCount > 0) || jsonBytes(JSON.stringify(result)) > GROK_TOOL_BYTES) return PAGE_TOO_LARGE;
  return result;
}

export function compactToolOutput(value: unknown): { output: string; limited: boolean } {
  const output = (JSON.stringify(value) as string | undefined) ?? '{}';
  if (jsonBytes(output) <= GROK_TOOL_BYTES) {
    const limited = value !== null && typeof value === 'object' && 'error' in value
      && value.error === PAGE_TOO_LARGE.error;
    return { output, limited };
  }
  return { output: JSON.stringify(PAGE_TOO_LARGE), limited: true };
}

// Offsets are Unicode code points; never split a surrogate pair across pages.
export function fitTextPage<T extends Record<string, unknown>>(text: string, offset: number, limit: number,
  page: (..._args: [string, number | null, number]) => T): T | typeof PAGE_TOO_LARGE {
  const points = Array.from(text);
  return fitToolPage(Math.min(limit, Math.max(0, points.length - offset)), (count) =>
    page(points.slice(offset, offset + count).join(''), offset + count < points.length ? offset + count : null, points.length));
}

type Hunk = { left: number; right: number };
type PatchState = Hunk & { added: number; deleted: number; hunks: number };

function rangeCount(range: string, prefix: string): number | null {
  if (!range.startsWith(prefix)) return null;
  const [start, count = '1', ...extra] = range.slice(1).split(',');
  if (extra.length || !/^\d+$/.test(start) || !/^\d+$/.test(count)) return null;
  const size = Number(count);
  return Number.isSafeInteger(size) ? size : null;
}

function hunkHeader(line: string): Hunk | null {
  if (!line.startsWith('@@ ')) return null;
  const [, leftRange = '', rightRange = '', close] = line.split(' ', 4);
  if (close !== '@@') return null;
  const left = rangeCount(leftRange, '-');
  const right = rangeCount(rightRange, '+');
  return left === null || right === null ? null : { left, right };
}

function consumeLine(state: PatchState, line: string): boolean {
  if (line.startsWith('@@ ')) {
    const header = hunkHeader(line);
    if (!header || state.left || state.right) return false;
    Object.assign(state, header);
    state.hunks++;
    return true;
  }
  if (!state.hunks) return false;
  if (line === '\\ No newline at end of file') return true;
  const addition = line.startsWith('+');
  const deletion = line.startsWith('-');
  if (!addition && !deletion && line !== '' && !line.startsWith(' ')) return false;
  if (!addition) state.left--;
  if (!deletion) state.right--;
  if (addition) state.added++;
  if (deletion) state.deleted++;
  return state.left >= 0 && state.right >= 0;
}

/** Verify GitHub's full patch against change counts and hunk lengths. */
export function completePatch(patch: string, additions: unknown, deletions: unknown): boolean {
  if (typeof additions !== 'number' || typeof deletions !== 'number' || !patch) return false;
  const state: PatchState = { left: 0, right: 0, added: 0, deleted: 0, hunks: 0 };
  const lines = patch.split('\n');
  // A trailing newline may terminate a patch or represent a stripped blank context line.
  if (lines.at(-1) === '' && patch.endsWith('\n')) {
    lines.pop();
    if (lines.every((line) => consumeLine(state, line))) {
      if (state.left === 1 && state.right === 1) consumeLine(state, '');
    } else return false;
  } else if (!lines.every((line) => consumeLine(state, line))) return false;
  return state.hunks > 0 && !state.left && !state.right
    && state.added === additions && state.deleted === deletions;
}

type DiffRange = { start: number; end: number };

// Union of delivered intervals; out-of-order reads can fill earlier gaps.
export class DiffCoverage {
  private readonly ranges = new Map<string, DiffRange[]>();

  add(path: string, start: number, end: number): void {
    if (end <= start) return;
    const ranges = this.ranges.get(path) ?? [];
    ranges.push({ start, end });
    ranges.sort((left, right) => left.start - right.start);
    this.ranges.set(path, ranges);
  }

  prefix(path: string): number {
    let end = 0;
    for (const range of this.ranges.get(path) ?? []) {
      if (range.start > end) break;
      end = Math.max(end, range.end);
    }
    return end;
  }
}

function usageObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function usageCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Numeric telemetry only. output_tokens may include reasoning; never sum the two blindly.
export function grokUsage(value: unknown) {
  const usage = usageObject(value);
  return {
    inputTokens: usageCount(usage.input_tokens),
    cachedTokens: usageCount(usageObject(usage.input_tokens_details).cached_tokens),
    outputTokens: usageCount(usage.output_tokens),
    reasoningTokens: usageCount(usageObject(usage.output_tokens_details).reasoning_tokens),
    costInUsdTicks: usageCount(usage.cost_in_usd_ticks),
    serverTools: usageCount(usage.num_server_side_tools_used),
  };
}
