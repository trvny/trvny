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
type PageBuilder<T> = (count: number) => T;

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
  const output = JSON.stringify(value === undefined ? {} : value);
  if (jsonBytes(output) <= GROK_TOOL_BYTES) {
    const limited = value !== null && typeof value === 'object' && 'error' in value
      && value.error === PAGE_TOO_LARGE.error;
    return { output, limited };
  }
  return { output: JSON.stringify(PAGE_TOO_LARGE), limited: true };
}

// Offsets are Unicode code points; never split a surrogate pair across pages.
export function fitTextPage<T extends Record<string, unknown>>(text: string, offset: number, limit: number,
  page: (chunk: string, next: number | null, total: number) => T): T | typeof PAGE_TOO_LARGE {
  const points = Array.from(text);
  return fitToolPage(Math.min(limit, Math.max(0, points.length - offset)), (count) =>
    page(points.slice(offset, offset + count).join(''), offset + count < points.length ? offset + count : null, points.length));
}
