import { isObject, type JsonObject } from "../../../gh-apps/core/http-response.ts";

export const LATEST = "2026-07-28";
export const LEGACY = "2025-06-18";
export const SUPPORTED = new Set([LATEST, "2025-11-25", LEGACY, "2025-03-26"]);
export interface RpcRequest { jsonrpc: "2.0"; id?: string | number; method: string; params?: JsonObject }
type ProtocolContext = { version: string; modern: boolean; error?: { code: number; message: string; data?: object } };

export function validRpc(value: unknown): value is RpcRequest {
  return isObject(value) && value.jsonrpc === "2.0" && typeof value.method === "string" &&
    (value.id === undefined || typeof value.id === "string" || Number.isInteger(value.id)) &&
    (value.params === undefined || isObject(value.params));
}

function decodeName(header: string | null): string | null {
  if (!header || [...header].some(char => char !== "\t" && (char < " " || char > "~"))) return null;
  if (!header.startsWith("=?base64?") || !header.endsWith("?=")) return header;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(atob(header.slice(9, -2)), char => char.charCodeAt(0)),
    );
  } catch { return null; }
}

export function inspectRpc(request: Request, rpc: RpcRequest): ProtocolContext {
  const header = request.headers.get("mcp-protocol-version");
  if (rpc.method === "initialize") {
    const requested = rpc.params?.protocolVersion;
    const version = typeof requested === "string" ? (SUPPORTED.has(requested) ? requested : "2025-11-25") : LEGACY;
    return { version, modern: version === LATEST };
  }
  if (header && !SUPPORTED.has(header)) return { version: LATEST, modern: true, error: {
    code: -32022, message: "Unsupported protocol version", data: { supported: [...SUPPORTED], requested: header },
  } };
  const meta = isObject(rpc.params?._meta) ? rpc.params._meta : {};
  const metaVersion = meta["io.modelcontextprotocol/protocolVersion"];
  const modern = header === LATEST || metaVersion === LATEST || rpc.method === "server/discover";
  const version = modern ? LATEST : header || LEGACY;
  const mismatch = { version, modern, error: { code: -32020, message: "MCP request metadata mismatch" } };
  if (modern && rpc.id !== undefined) {
    if (header !== LATEST || metaVersion !== LATEST || request.headers.get("mcp-method") !== rpc.method) return mismatch;
    const name = rpc.method === "resources/read" ? rpc.params?.uri : rpc.method === "tools/call" ? rpc.params?.name : undefined;
    if ((rpc.method === "resources/read" || rpc.method === "tools/call") &&
      (typeof name !== "string" || decodeName(request.headers.get("mcp-name")) !== name)) return mismatch;
  }
  return { version, modern };
}
