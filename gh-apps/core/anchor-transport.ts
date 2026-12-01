import { CodedError, SpecialistToolError, boundedJson, boundedText, isObject, sseMcpPayload, type JsonObject } from './http-response.ts';

const ANCHOR_MCP_URL = 'https://mcp.anchor.cc/mcp';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_MCP_RESPONSE_BYTES = 1_000_000;
const MCP_PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18'] as const;

interface McpSession {
  protocolVersion: string;
  sessionId?: string;
}

export class AnchorTransportError extends CodedError {}

export async function mcpPost(
  accessToken: string,
  body: JsonObject,
  protocolVersion?: string,
  sessionId?: string,
  fetcher: typeof fetch = fetch,
): Promise<{ payload: JsonObject | null; sessionId?: string; status: number }> {
  try {
    const headers = new Headers({
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    });
    if (protocolVersion) headers.set('mcp-protocol-version', protocolVersion);
    if (sessionId) headers.set('mcp-session-id', sessionId);

    const response = await fetcher(ANCHOR_MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const nextSession = response.headers.get('mcp-session-id') ?? sessionId ?? undefined;

    if (response.status === 202 || response.status === 204) {
      if (response.body) await response.body.cancel().catch(() => undefined);
      return { payload: null, sessionId: nextSession, status: response.status };
    }
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => undefined);
      throw new AnchorTransportError(
        response.status === 401 ? 'anchor_oauth_required' : 'anchor_mcp_unavailable',
        response.status === 401 ? 401 : 502,
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const text = await boundedText(
        response,
        MAX_MCP_RESPONSE_BYTES,
        'anchor_mcp_response_too_large',
      );
      const payload = body.id === undefined
        ? null
        : sseMcpPayload(text, body.id as string | number);
      if (body.id !== undefined && !payload) {
        throw new AnchorTransportError('anchor_mcp_response_invalid', 502);
      }
      return { payload, sessionId: nextSession, status: response.status };
    }

    const value = await boundedJson(
      response,
      MAX_MCP_RESPONSE_BYTES,
      'anchor_mcp_response_invalid',
      'anchor_mcp_response_too_large',
    );
    return {
      payload: isObject(value) ? value : null,
      sessionId: nextSession,
      status: response.status,
    };
  } catch (error) {
    if (error instanceof AnchorTransportError || error instanceof SpecialistToolError) throw error;
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new AnchorTransportError('anchor_mcp_timeout', 504);
    }
    throw new AnchorTransportError('anchor_mcp_unreachable', 503);
  }
}

export function mcpToolResult(payload: JsonObject | null): JsonObject {
  if (!payload || isObject(payload.error)) {
    throw new AnchorTransportError('anchor_mcp_tool_failed', 502);
  }
  const result = isObject(payload.result) ? payload.result : null;
  if (!result || result.isError === true) {
    throw new AnchorTransportError('anchor_mcp_tool_failed', 502);
  }
  if (isObject(result.structuredContent)) return result.structuredContent;

  const content = Array.isArray(result.content) ? result.content : [];
  for (const entry of content) {
    if (!isObject(entry) || entry.type !== 'text' || typeof entry.text !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(entry.text);
      if (isObject(parsed)) return parsed;
    } catch {
      return { text: entry.text };
    }
  }
  return {};
}

async function negotiateMcp(
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<McpSession> {
  let lastError: unknown;
  for (const requestedVersion of MCP_PROTOCOLS) {
    try {
      const initialized = await mcpPost(
        accessToken,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: requestedVersion,
            capabilities: {},
            clientInfo: { name: 'gremlin-storage', version: '1.0.0' },
          },
        },
        undefined,
        undefined,
        fetcher,
      );
      const result = initialized.payload && isObject(initialized.payload.result)
        ? initialized.payload.result
        : null;
      if (!result || typeof result.protocolVersion !== 'string') {
        throw new AnchorTransportError('anchor_mcp_initialize_failed', 502);
      }
      return {
        protocolVersion: result.protocolVersion,
        ...(initialized.sessionId ? { sessionId: initialized.sessionId } : {}),
      };
    } catch (error) {
      if (error instanceof AnchorTransportError && error.code === 'anchor_oauth_required') {
        throw error;
      }
      lastError = error;
    }
  }
  if (lastError instanceof AnchorTransportError) throw lastError;
  throw new AnchorTransportError('anchor_mcp_initialize_failed', 502);
}

export async function prepareMcpSession(
  accessToken: string,
  fetcher: typeof fetch,
): Promise<McpSession> {
  const session = await negotiateMcp(accessToken, fetcher);
  await mcpPost(
    accessToken,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    session.protocolVersion,
    session.sessionId,
    fetcher,
  );
  return session;
}
