// MCP 2026-07-28 ("modern": per-request _meta, no initialize session) helpers
// for dual-era servers that keep serving legacy initialize clients.
// Spec: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http

export const MODERN_MCP_VERSION = '2026-07-28';

const MODERN_FIELDS = new Set(['resultType', 'ttlMs', 'cacheScope']);

export interface McpRpc {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export interface ModernRequestError {
  status: 400;
  code: -32020 | -32022;
  message: string;
  data?: Record<string, unknown>;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function metaVersion(rpc: McpRpc): unknown {
  if (!record(rpc.params) || !record(rpc.params._meta)) return undefined;
  const { 'io.modelcontextprotocol/protocolVersion': version } = rpc.params._meta;
  return version;
}

/**
 * Modern unless the request is `initialize` or names a legacy version (or none).
 * A legacy version in `_meta` stays legacy unless a conflicting header is
 * present, which goes to modern validation (-32020).
 */
export function isModernRequest(request: Request, rpc: unknown, legacyVersions: readonly string[]): boolean {
  if (!record(rpc) || rpc.method === 'initialize') return false;
  if (rpc.method === 'server/discover') return true;
  const header = request.headers.get('mcp-protocol-version');
  const meta = metaVersion(rpc);
  if (meta !== undefined) {
    return typeof meta !== 'string' || !legacyVersions.includes(meta) || (header !== null && header !== meta);
  }
  return header !== null && !legacyVersions.includes(header);
}

/** Header value, with the `=?base64?…?=` sentinel decoded; null when malformed. */
export function decodeHeaderValue(value: string | null): string | null {
  if (!value?.startsWith('=?base64?')) return value;
  const match = /^=\?base64\?([A-Za-z0-9+/]+={0,2})\?=$/.exec(value);
  if (!match) return null;
  try {
    const bytes = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

function headerMismatch(message: string): ModernRequestError {
  return { status: 400, code: -32020, message };
}

/**
 * Server validation for a modern request: version, Mcp-Method, Mcp-Name.
 * `advertised` (default `modern`) is what -32022 lists, legacy fallbacks included.
 */
export function modernRequestError(
  request: Request,
  rpc: McpRpc,
  modern: readonly string[] = [MODERN_MCP_VERSION],
  advertised: readonly string[] = modern,
): ModernRequestError | null {
  const header = request.headers.get('mcp-protocol-version');
  if (!header || header !== metaVersion(rpc)) {
    return headerMismatch('MCP-Protocol-Version header must match _meta protocolVersion');
  }
  if (!modern.includes(header)) {
    return {
      status: 400,
      code: -32022,
      message: 'Unsupported protocol version',
      data: { supported: [...advertised], requested: header },
    };
  }
  if (request.headers.get('mcp-method') !== rpc.method) return headerMismatch('Mcp-Method header must match method');
  if (rpc.method === 'tools/call' || rpc.method === 'prompts/get' || rpc.method === 'resources/read') {
    const params = record(rpc.params) ? rpc.params : {};
    const name = rpc.method === 'resources/read' ? params.uri : params.name;
    if (typeof name !== 'string' || decodeHeaderValue(request.headers.get('mcp-name')) !== name) {
      return headerMismatch('Mcp-Name header must match params');
    }
  }
  return null;
}

export function complete<T extends object>(result: T): T & { resultType: 'complete' } {
  return { resultType: 'complete', ...result };
}

/** Legacy results: drop modern-only envelope fields. */
export function withoutModernFields(result: unknown): unknown {
  if (!record(result)) return result;
  return Object.fromEntries(Object.entries(result).filter(([key]) => !MODERN_FIELDS.has(key)));
}

export function discoverResult(options: {
  supportedVersions: readonly string[];
  capabilities: Record<string, unknown>;
  serverInfo: Record<string, unknown>;
  instructions?: string;
}) {
  return complete({
    supportedVersions: [...options.supportedVersions],
    capabilities: options.capabilities,
    _meta: { 'io.modelcontextprotocol/serverInfo': options.serverInfo },
    ...(options.instructions ? { instructions: options.instructions } : {}),
    ttlMs: 300_000,
    cacheScope: 'private' as const,
  });
}
