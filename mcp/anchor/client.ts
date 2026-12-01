import { AnchorTransportError, mcpPost, mcpToolResult } from '../../gh-apps/core/anchor-transport.ts';
import { boundedJson, isObject, type JsonObject } from '../../gh-apps/core/http-response.ts';

const KEY_EXCHANGE_URL = 'https://anchor.cc/api/external/orgs/bots/key-exchange';
const TOKEN_TTL_SECONDS = 900;
const TOKEN_REFRESH_MARGIN_MS = 30_000;

export interface AnchorBotClient {
  call(name: string, args: JsonObject): Promise<JsonObject>;
}

async function exchangeKey(key: string, fetcher: typeof fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetcher(KEY_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ key, ttlSeconds: TOKEN_TTL_SECONDS }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AnchorTransportError('anchor_bot_exchange_unreachable', 503);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AnchorTransportError('anchor_bot_exchange_rejected', response.status === 401 || response.status === 403 ? response.status : 502);
  }
  const value = await boundedJson(response, 16_384, 'anchor_bot_token_invalid', 'anchor_bot_token_too_large');
  if (!isObject(value) || typeof value.token !== 'string' || !value.token.trim()) {
    throw new AnchorTransportError('anchor_bot_token_invalid', 502);
  }
  return value.token;
}

// Key and short-lived token stay in memory. Refresh before a new call, never retry a mutation.
export function createAnchorBotClient(key: string, fetcher: typeof fetch = fetch): AnchorBotClient {
  if (!key.trim()) throw new AnchorTransportError('anchor_bot_key_missing', 401);
  let token: string | undefined;
  let expiresAt = 0;
  let pending: Promise<string> | undefined;

  function accessToken(): Promise<string> {
    if (token && Date.now() < expiresAt) return Promise.resolve(token);
    if (!pending) {
      const started = Date.now();
      pending = exchangeKey(key, fetcher).then((value) => {
        token = value;
        expiresAt = started + TOKEN_TTL_SECONDS * 1000 - TOKEN_REFRESH_MARGIN_MS;
        return value;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  }

  return {
    async call(name, args) {
      const currentToken = await accessToken();
      // Anchor's bot API documents direct tools/call, without OAuth session initialization.
      try {
        const called = await mcpPost(
          currentToken,
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
          undefined,
          undefined,
          fetcher,
        );
        if (called.payload?.id !== 1) throw new AnchorTransportError('anchor_mcp_response_invalid', 502);
        return mcpToolResult(called.payload);
      } catch (error) {
        if (error instanceof AnchorTransportError && error.status === 401 && token === currentToken) {
          token = undefined;
          expiresAt = 0;
        }
        throw error;
      }
    },
  };
}
