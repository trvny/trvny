import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnchorBotClient } from './client.ts';

const exchangeUrl = 'https://anchor.cc/api/external/orgs/bots/key-exchange';
const mcpUrl = 'https://mcp.anchor.cc/mcp';

test('bot exchanges key once, then calls MCP with only bearer token', async () => {
  const calls: string[] = [];
  const client = createAnchorBotClient('example-key', async (input, init) => {
    const url = String(input);
    calls.push(url);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body));
    assert.equal(init?.redirect, 'manual');
    if (url === exchangeUrl) {
      assert.deepEqual(body, { key: 'example-key', ttlSeconds: 900 });
      assert.equal(headers.has('authorization'), false);
      return Response.json({ token: 'example-token' });
    }
    assert.equal(url, mcpUrl);
    assert.equal(headers.get('authorization'), 'Bearer example-token');
    assert.equal(body.method, 'tools/call');
    assert.equal(body.params.name, 'ls');
    assert.equal(JSON.stringify(body).includes('example-key'), false);
    return Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { listing: 'ok' } } });
  });
  assert.deepEqual(await Promise.all([client.call('ls', {}), client.call('ls', {})]), [{ listing: 'ok' }, { listing: 'ok' }]);
  assert.deepEqual(calls, [exchangeUrl, mcpUrl, mcpUrl]);
});

test('accepts SSE tool responses and rejects wrong JSON-RPC IDs', async () => {
  let wrong = false;
  const client = createAnchorBotClient('example-key', async (input) => {
    if (String(input) === exchangeUrl) return Response.json({ token: 'example-token' });
    if (wrong) return Response.json({ jsonrpc: '2.0', id: 2, result: { structuredContent: {} } });
    return new Response('data: {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"listing":"ok"}}}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  assert.deepEqual(await client.call('ls', {}), { listing: 'ok' });
  wrong = true;
  await assert.rejects(client.call('ls', {}), /anchor_mcp_response_invalid/);
});

test('rejects missing key, redirects and malformed exchange without exposing credentials', async () => {
  assert.throws(() => createAnchorBotClient('  '), /anchor_bot_key_missing/);
  const responses = [
    new Response('secret-response', { status: 302 }),
    Response.json({ error: 'secret-response' }),
    new Response('secret-response', { status: 403 }),
  ];
  for (const response of responses) {
    const client = createAnchorBotClient('example-key', async () => response);
    await assert.rejects(client.call('ls', {}), (error: Error) =>
      /anchor_bot_/.test(error.message) && !/secret-response|example-key/.test(error.message));
  }
});

test('does not retry a failed write', async () => {
  let writes = 0;
  const client = createAnchorBotClient('example-key', async (input) => {
    if (String(input) === exchangeUrl) return Response.json({ token: 'example-token' });
    writes += 1;
    return new Response('error', { status: 502 });
  });
  await assert.rejects(client.call('write_file', {}), /anchor_mcp_unavailable/);
  assert.equal(writes, 1);
});

test('401 invalidates only the rejected token; the next call exchanges without retrying the original', async () => {
  let exchanges = 0;
  let calls = 0;
  const client = createAnchorBotClient('example-key', (input, init) => {
    if (String(input) === exchangeUrl) return Promise.resolve(Response.json({ token: 'token-' + (++exchanges) }));
    calls += 1;
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer token-' + exchanges);
    return Promise.resolve(calls === 1
      ? new Response(null, { status: 401 })
      : Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'plain text' }] } }));
  });
  await assert.rejects(client.call('write_file', {}), /anchor_oauth_required/);
  assert.equal(calls, 1);
  assert.deepEqual(await client.call('read_file', {}), { text: 'plain text' });
  assert.equal(exchanges, 2);
  assert.equal(calls, 2);
});
