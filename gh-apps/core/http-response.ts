export type JsonObject = Record<string, unknown>;

// Action failure: stable code + HTTP status. Per-module subclasses keep instanceof scoping.
export class CodedError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 400) {
    super(code);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

export class SpecialistToolError extends CodedError {}

export function isObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Find the response for an MCP request in a bounded event stream. */
export function sseMcpPayload(text: string, expectedId: string | number): JsonObject | null {
  for (const event of text.replace(/\r\n?/g, '\n').split('\n\n')) {
    const data = event.split('\n').filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data) continue;
    try {
      const value: unknown = JSON.parse(data);
      if (isObject(value) && value.id === expectedId) return value;
    } catch {
      // Ignore unrelated or malformed events.
    }
  }
  return null;
}

export async function boundedText(
  response: Response,
  maxBytes: number,
  tooLargeCode: string,
): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new SpecialistToolError(tooLargeCode, 502);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export async function boundedJson(
  response: Response,
  maxBytes: number,
  invalidCode: string,
  tooLargeCode: string,
): Promise<unknown> {
  const text = await boundedText(response, maxBytes, tooLargeCode);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new SpecialistToolError(invalidCode, 502);
  }
}
