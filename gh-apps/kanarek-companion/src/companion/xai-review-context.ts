// Serialized UTF-8 bytes, not token estimates. Bound repeated stateless context.
export const GROK_REQUEST_BYTES = 64 * 1024;
export const GROK_SESSION_BYTES = 192 * 1024;
export const GROK_TOOL_BYTES = 12 * 1024;
// Reserve escaped tool output plus room for provider replay items. Exact admission follows.
export const GROK_REPLAY_RESERVE_BYTES = 2 * GROK_TOOL_BYTES + 4096;

const encoder = new TextEncoder();
export const PAGE_TOO_LARGE = { error: 'tool_page_item_too_large', hint: 'Use a narrower evidence window.' };

export function jsonBytes(serialized: string): number {
  return encoder.encode(serialized).byteLength;
}

// Keep structured pages intact; preserve actual offsets/line ranges.
type PageBuilder<T> = (...args: [number]) => T;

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
  page: (...args: [string, number | null, number]) => T): T | typeof PAGE_TOO_LARGE {
  const points = Array.from(text);
  return fitToolPage(Math.min(limit, Math.max(0, points.length - offset)), (count) =>
    page(points.slice(offset, offset + count).join(''), offset + count < points.length ? offset + count : null, points.length));
}

/** Verify GitHub's full patch against its per-file change counts and hunk lengths. */
export function completePatch(patch: string, additions: unknown, deletions: unknown): boolean {
  if (typeof additions !== 'number' || typeof deletions !== 'number' || !patch) return false;
  let left = 0;
  let right = 0;
  let added = 0;
  let deleted = 0;
  let hunks = 0;
  const lines = patch.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (left !== 0 || right !== 0) return false;
      left = Number(header[1] ?? 1);
      right = Number(header[2] ?? 1);
      hunks++;
    } else if (line.startsWith('\\ No newline at end of file')) {
      continue;
    } else if (hunks === 0) {
      return false;
    } else if (line.startsWith('+')) {
      right--;
      added++;
    } else if (line.startsWith('-')) {
      left--;
      deleted++;
    } else if (line.startsWith(' ')) {
      left--;
      right--;
    } else {
      return false;
    }
    if (left < 0 || right < 0) return false;
  }
  return hunks > 0 && left === 0 && right === 0 && added === additions && deleted === deletions;
}
