import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { staticHeaders } from "../scripts/build-static-shell.mjs";
import { onRequest } from "../functions/_middleware.js";

test("Aistee public OAuth metadata matches its native redirect contract", async () => {
  const metadata = JSON.parse(await readFile(new URL("../site/.well-known/aistee-oauth-client.json", import.meta.url), "utf8"));
  assert.equal(metadata.client_id, "https://bartek.lol/.well-known/aistee-oauth-client.json");
  assert.equal(metadata.client_name, "Aistee");
  assert.deepEqual(metadata.redirect_uris, ["http://127.0.0.1:47836/mcp/oauth/callback"]);
  assert.deepEqual(metadata.grant_types, ["authorization_code"]);
  assert.deepEqual(metadata.response_types, ["code"]);
  assert.equal(metadata.token_endpoint_auth_method, "none");
  assert.equal("client_secret" in metadata, false);
});

test("public metadata supports cross-origin GET and HEAD", async () => {
  const path = "/.well-known/aistee-oauth-client.json";
  assert.match(staticHeaders(), /\/\.well-known\/aistee-oauth-client\.json\n  Content-Type: application\/json; charset=utf-8\n  Access-Control-Allow-Origin: \*/);
  for (const method of ["GET", "HEAD"]) {
    const response = await onRequest({
      request: new Request("https://bartek.lol" + path, { method }),
      next: async () => Response.json({ client_name: "Aistee" }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(await response.text(), method === "HEAD" ? "" : '{"client_name":"Aistee"}');
  }
});
