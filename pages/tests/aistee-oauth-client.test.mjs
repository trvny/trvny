import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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
