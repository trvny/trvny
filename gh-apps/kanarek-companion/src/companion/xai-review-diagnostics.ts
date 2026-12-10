// Never log upstream messages: validation errors may echo repository content.
const FIELDS = [
  'reasoning.encrypted_content', 'max_output_tokens', 'prompt_cache_key',
  'parallel_tool_calls', 'tool_choice', 'previous_response_id', 'text.format',
  'json_schema', 'maxItems', 'function_call_output', 'call_id', 'encrypted_content',
  'reasoning', 'include', 'tools', 'input', 'store', 'model',
] as const;

const ERROR_CODES = new Set([
  'invalid_request_error', 'invalid_request', 'invalid_argument', 'INVALID_ARGUMENT',
  'permission_denied', 'PERMISSION_DENIED', 'unauthorized', 'authentication_error',
  'insufficient_quota', 'rate_limit_exceeded', 'model_not_found',
  'Client specified an invalid argument', 'Permission denied',
  'invalid-argument', 'not-found', 'unauthenticated:no-credentials',
  'unauthenticated', 'permission-denied', 'resource-exhausted',
]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

async function readError(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  expired: Promise<null>,
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  let chunk = await Promise.race([reader.read(), expired]);
  while (chunk && !chunk.done) {
    bytes += chunk.value.byteLength;
    if (bytes > 16_384) return {};
    body += decoder.decode(chunk.value, { stream: true });
    chunk = await Promise.race([reader.read(), expired]);
  }
  return chunk?.done ? record(JSON.parse(body + decoder.decode())) : {};
}

async function boundedError(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) return {};
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => { resolve(null); }, 500);
  });
  try {
    return await readError(reader, expired);
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    // Cancellation itself may stall; do not extend the diagnostic deadline.
    reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function diagnosticField(param: unknown, message: string): string | null {
  const words = new Set(message.toLowerCase().split(/[^a-z0-9_.]+/));
  return FIELDS.find((candidate) => param === candidate)
    ?? FIELDS.find((candidate) => {
      const field = candidate.toLowerCase();
      return [...words].some((word) => word === field || word.startsWith(`${field}.`)
        || word.endsWith(`.${field}`) || word.includes(`.${field}.`));
    }) ?? null;
}

function diagnosticReason(message: string): string {
  return /not supported|unsupported|not allowed|cannot be used|incompatible/i.test(message)
    ? 'unsupported_or_incompatible'
    : /required|missing/i.test(message) ? 'missing_required'
    : /schema/i.test(message) ? 'schema_validation'
    : /billing|credit|quota|balance/i.test(message) ? 'billing_or_quota'
    : /maximum|minimum|exceed|too (?:large|long)|out of range/i.test(message) ? 'limit'
    : /permission|forbidden|access denied/i.test(message) ? 'permission'
    : /invalid|malformed|unexpected/i.test(message) ? 'invalid_value'
    : 'unknown';
}

function diagnosticRequestId(response: Response): string | null {
  const id = response.headers.get('x-request-id') ?? response.headers.get('request-id');
  if (!id || id.length > 44) return null;
  const value = id.startsWith('req_') || id.startsWith('req-') ? id.slice(4) : id;
  return /^[0-9a-f]{8,40}$/i.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? id : null;
}

export async function grokRejectionDiagnostic(response: Response) {
  const payload = await boundedError(response);
  const error = record(payload.error);
  const rawCode = error.code ?? payload.code ?? error.type;
  const code = typeof rawCode === 'string' && ERROR_CODES.has(rawCode) ? rawCode : null;
  const message = [error.message, payload.message, payload.error]
    .filter((value): value is string => typeof value === 'string').join(' ');
  return {
    status: response.status, code,
    field: diagnosticField(error.param ?? payload.param, message),
    reason: diagnosticReason(message),
    requestId: diagnosticRequestId(response),
  };
}

function allowed(value: unknown, values: readonly string[]): string | null {
  return typeof value === 'string' && values.includes(value) ? value : null;
}

export function grokResponseState(payload: Record<string, unknown>) {
  return {
    responseStatus: allowed(payload.status, ['completed', 'incomplete', 'failed', 'in_progress', 'queued', 'cancelled']),
    incompleteReason: allowed(record(payload.incomplete_details).reason,
      ['max_output_tokens', 'max_prompt_tokens', 'max_time_limit', 'content_filter', 'max_tool_calls']),
    errorCode: allowed(record(payload.error).code,
      ['server_error', 'rate_limit_exceeded', 'invalid_prompt', 'invalid_request_error']),
  };
}
