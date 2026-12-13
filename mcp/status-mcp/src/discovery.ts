import { SUPPORTED } from "./rpc-protocol.ts";

const origin = "https://status.bartek.lol";
const endpoint = origin + "/mcp";
const guide = "https://github.com/trvny/trvny/tree/main/mcp/status-mcp";
export const SERVER_INFO = {
  name: "status-mcp", title: "TRAVNY Service Health", version: "1.0.0",
  description: "Check service health and publication freshness in one read-only report. Requires a bearer token.",
  websiteUrl: guide,
  icons: [{ src: origin + "/icon.png", mimeType: "image/png", sizes: ["512x512"] }],
};
const card = {
  ...SERVER_INFO,
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "lol.bartek/status-mcp",
  repository: { source: "github", url: "https://github.com/trvny/trvny", subfolder: "mcp/status-mcp" },
  remotes: [{
    type: "streamable-http", url: endpoint, supportedProtocolVersions: [...SUPPORTED],
    headers: [{ name: "Authorization", description: "Bearer token for service health", isSecret: true, isRequired: true }],
  }],
};
const catalog = {
  specVersion: "0.9", host: { identifier: "status.bartek.lol", displayName: SERVER_INFO.title, documentationUrl: guide },
  entries: [{ identifier: "urn:air:bartek.lol:mcp:status", type: "application/mcp-server-card+json",
    displayName: SERVER_INFO.title, url: endpoint + "/server-card" }],
};
const message = {
  type: "object", required: ["jsonrpc", "method"], properties: {
    jsonrpc: { const: "2.0" }, method: { type: "string" }, id: { type: ["integer", "string"] }, params: { type: "object" },
  },
};
const api = {
  openapi: "3.1.0", info: { title: SERVER_INFO.title, version: SERVER_INFO.version, description: SERVER_INFO.description },
  servers: [{ url: origin }], externalDocs: { url: guide },
  components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
  paths: {
    "/mcp": { post: {
      operationId: "callStatusMcp", summary: "Send an MCP JSON-RPC request", security: [{ bearerAuth: [] }],
      parameters: ["Mcp-Protocol-Version", "Mcp-Method", "Mcp-Name"].map(name => ({ in: "header", name, schema: { type: "string" } })),
      requestBody: { required: true, content: { "application/json": { schema: {
        oneOf: [message, { type: "array", minItems: 1, maxItems: 16, items: message, description: "Legacy protocols only" }],
      } } } },
      responses: {
        200: { description: "JSON-RPC result or error", content: { "application/json": { schema: { oneOf: [{ type: "object" }, { type: "array", items: { type: "object" } }] } } } },
        202: { description: "Notification accepted" }, 400: { description: "Invalid request" },
        401: { description: "Bearer token required" }, 413: { description: "Request too large" },
      },
    } },
    "/mcp/server-card": { get: { operationId: "getStatusCard", summary: "Read public MCP connection metadata",
      responses: { 200: { description: "MCP Server Card", content: { "application/mcp-server-card+json": { schema: { type: "object" } } } } } } },
  },
};
const links = { linkset: [{
  anchor: endpoint, "service-desc": [{ href: origin + "/openapi.json", type: "application/json" }],
  "service-doc": [{ href: guide, type: "text/html" }],
}] };
const docs = new Map<string, [string, unknown]>([
  ["/mcp/server-card", ["application/mcp-server-card+json", card]],
  ["/.well-known/mcp/server-card.json", ["application/mcp-server-card+json", card]],
  ["/.well-known/ai-catalog.json", ["application/ai-catalog+json", catalog]],
  ["/.well-known/api-catalog", ['application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"', links]],
  ["/openapi.json", ["application/json", api]],
  ["/robots.txt", ["text/plain", "User-agent: *\nAllow: /.well-known/\nAllow: /openapi.json\nAllow: /mcp/server-card\nAllow: /icon.png\nAllow: /llms.txt\nDisallow: /\n"]],
  ["/llms.txt", ["text/plain", "# " + SERVER_INFO.title + "\n\n" + SERVER_INFO.description + "\n\n- [MCP card](" + endpoint + "/server-card)\n- [OpenAPI](" + origin + "/openapi.json)\n"]],
]);

export function discovery(path: string, head: boolean): Response | null {
  const doc = docs.get(path);
  if (!doc) return null;
  const [type, data] = doc;
  return new Response(head ? null : typeof data === "string" ? data : JSON.stringify(data), { headers: {
    "content-type": type + "; charset=utf-8", "access-control-allow-origin": "*",
    "cache-control": "public, max-age=300", "x-content-type-options": "nosniff",
    link: '</.well-known/api-catalog>; rel="api-catalog"',
  } });
}
