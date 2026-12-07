// Serialized UTF-8 bytes, not token estimates. Bound repeated stateless context.
export const GROK_REQUEST_BYTES = 64 * 1024;
export const GROK_SESSION_BYTES = 192 * 1024;
export const GROK_TOOL_BYTES = 12 * 1024;

const encoder = new TextEncoder();
const PAGE_TOO_LARGE = { error: 'tool_page_item_too_large', hint: 'Use a narrower evidence window.' };

export function jsonBytes(serialized: string): number {
  return encoder.encode(serialized).byteLength;
}

// Keep structured pages intact; preserve actual offsets/line ranges.
export function fitToolPage<T extends Record<string, unknown>>(maxCount: number, page: (count: number) => T): T | typeof PAGE_TOO_LARGE {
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
  const output = JSON.stringify(value) ?? '{}';
  if (jsonBytes(output) <= GROK_TOOL_BYTES) {
    const limited = value !== null && typeof value === 'object' && 'error' in value
      && value.error === PAGE_TOO_LARGE.error;
    return { output, limited };
  }
  return { output: JSON.stringify(PAGE_TOO_LARGE), limited: true };
}
