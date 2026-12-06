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

async function boundedError(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) return {};
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 500);
  });
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), expired]);
      if (!chunk) return {};
      const { done, value } = chunk;
      if (done) return record(JSON.parse(body + decoder.decode()));
      bytes += value.byteLength;
      if (bytes > 16_384) return {};
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    // Cancellation itself may stall; do not extend the diagnostic deadline.
    reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function grokRejectionDiagnostic(response: Response) {
  const payload = await boundedError(response);
  const error = record(payload.error);
  const rawCode = error.code ?? payload.code ?? error.type;
  const code = typeof rawCode === 'string' && ERROR_CODES.has(rawCode) ? rawCode : null;
  const message = [error.message, payload.message, payload.error]
    .filter((value): value is string => typeof value === 'string').join(' ');
  const param = error.param ?? payload.param;
  const field = FIELDS.find((candidate) => param === candidate)
    ?? FIELDS.find((candidate) => new RegExp(
      `(?:^|[^a-zA-Z0-9_])${candidate.replaceAll('.', '\\.')}(?:$|[^a-zA-Z0-9_])`, 'i',
    ).test(message)) ?? null;
  const reason = /not supported|unsupported|not allowed|cannot be used|incompatible/i.test(message)
    ? 'unsupported_or_incompatible'
    : /required|missing/i.test(message) ? 'missing_required'
    : /schema/i.test(message) ? 'schema_validation'
    : /billing|credit|quota|balance/i.test(message) ? 'billing_or_quota'
    : /maximum|minimum|exceed|too (?:large|long)|out of range/i.test(message) ? 'limit'
    : /permission|forbidden|access denied/i.test(message) ? 'permission'
    : /invalid|malformed|unexpected/i.test(message) ? 'invalid_value'
    : 'unknown';
  const id = response.headers.get('x-request-id') ?? response.headers.get('request-id');
  const requestId = id && /^(?:req[_-])?[0-9a-f]{8}(?:-?[0-9a-f]{4}){0,6}(?:-?[0-9a-f]{12})?$/i.test(id)
    ? id : null;
  return { status: response.status, code, field, reason, requestId };
}
