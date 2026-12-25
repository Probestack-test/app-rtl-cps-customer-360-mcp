import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
const port = 18123; const host = '127.0.0.1:' + port; const origin = 'http://' + host;
const apiKey = 'generated-protocol-test-key';
let child;
let childOutput = '';
let childExited = false;
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'generated-wire-test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {} };
const discover = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } });
const wireHeaders = { Origin: origin, Accept: 'application/json, text/event-stream',
  'Content-Type': 'application/json', 'Mcp-Method': 'server/discover' };
const endpoint = origin + '/mcp';
describe('generated MCP capabilities over HTTP', () => {
  beforeAll(async () => {
    // Called directly here; tests/mcp-access.test.mjs checks the calls through MCP Access.
    child = spawn(process.execPath, ['dist/http.js'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', MCP_ALLOWED_HOSTS: host,
      MCP_ALLOWED_ORIGINS: origin, MCP_API_KEYS: apiKey, MCP_DIRECT_ACCESS: 'true'
    }});
    // Captured so a startup crash is visible in CI instead of only "did not become
    // ready" -- piped stdio is otherwise read by nothing and the reason is lost.
    child.stdout.on('data', (chunk) => { childOutput += chunk; });
    child.stderr.on('data', (chunk) => { childOutput += chunk; });
    child.on('exit', (code, signal) => { childExited = true;
      childOutput += `\n[dist/http.js exited early: code=${code} signal=${signal}]`; });
  let ready = false;
  for (let i = 0; i < 100 && !childExited; i++) {
    // Any HTTP response proves the server is listening. An empty POST may be
    // rejected as 415 before protocol validation; the assertions below check MCP behavior.
    if (await fetch(origin + '/mcp', { method: 'POST' }).then(() => true, () => false)) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
    expect(ready, 'HTTP MCP server did not become ready. Output:\n' + childOutput).toBe(true);
  }, 15000);
  afterAll(() => { if (child) child.kill(); });
  it('rejects an untrusted Origin', async () => {
  const wrongOrigin = await fetch(endpoint, { method: 'POST', body: discover,
    headers: { ...wireHeaders, Origin: 'https://untrusted.example', 'MCP-Protocol-Version': '2026-07-28' } });
    expect(wrongOrigin.status, 'untrusted Origin must be forbidden').toBe(403);
  });
  it('rejects a missing protocol header', async () => {
  const missingVersion = await fetch(endpoint, { method: 'POST', body: discover, headers: wireHeaders });
    expect(missingVersion.status, 'missing protocol header must be rejected').toBe(400);
  });
  it('rejects a mismatched protocol header', async () => {
  const invalidVersion = await fetch(endpoint, { method: 'POST', body: discover,
    headers: { ...wireHeaders, 'MCP-Protocol-Version': '2025-06-18' } });
    expect(invalidVersion.status, 'mismatched protocol header must be rejected').toBe(400);
  });
  it('serves a client of an earlier revision with the same checks', async () => {
  const earlier = { ...wireHeaders }; delete earlier['Mcp-Method'];
  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'earlier', version: '1' } } });
  const handshake = await fetch(endpoint, { method: 'POST', body: initialize, headers: earlier });
    expect(handshake.status).toBe(200);
  const text = await handshake.text();
  const answer = JSON.parse(text.startsWith('{') ? text
    : text.split('\n').find(line => line.startsWith('data:') && line.slice(5).trim()).slice(5));
    expect(answer.result.protocolVersion).toBe('2025-06-18');
  const ping = await fetch(endpoint, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
    headers: { ...earlier, 'MCP-Protocol-Version': '2025-06-18' } });
    expect(ping.status).toBe(200);
  const wrongOrigin = await fetch(endpoint, { method: 'POST', body: initialize,
    headers: { ...earlier, Origin: 'https://untrusted.example' } });
    expect(wrongOrigin.status, 'untrusted Origin must be forbidden').toBe(403);
  });
  it('refuses an Mcp-Method or Mcp-Name header that differs from the body, on every revision', async () => {
  const { 'Mcp-Method': _, ...earlier } = { ...wireHeaders, 'MCP-Protocol-Version': '2025-06-18' };
  const call = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'hidden', arguments: {} } });
  const send = async (extra) => (await fetch(endpoint, { method: 'POST', body: call, headers: { ...earlier, ...extra } })).text();
    expect(await send({ 'Mcp-Method': 'tools/list' })).toContain('-32020');
    expect(await send({ 'Mcp-Name': 'visible' })).toContain('-32020');
    expect(await send({ 'Mcp-Method': 'tools/call', 'Mcp-Name': 'hidden' })).not.toContain('-32020');
    expect(await send({ 'Mcp-Name': '=?base64?aGlkZGVu?=' })).not.toContain('-32020');
  });
  it('rejects JSON-RPC batch arrays', async () => {
  const batch = await fetch(endpoint, { method: 'POST', body: '[' + discover + ']',
    headers: { ...wireHeaders, 'MCP-Protocol-Version': '2026-07-28' } });
    expect(batch.status, 'JSON-RPC batch arrays must be rejected').toBe(400);
  });
  it('answers each revision as the specification says', async () => {
  const { 'Mcp-Method': _, ...earlier } = wireHeaders;
  // the answers of a request: one JSON object, a JSON array, or server-sent events
  const messages = (text) => text.startsWith('{') || text.startsWith('[') ? [JSON.parse(text)].flat()
    : text.split('\n').filter(line => line.startsWith('data:') && line.slice(5).trim()).map(line => JSON.parse(line.slice(5)));
  const post = async (body, headers) => {
    const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify(body), headers });
    const text = await response.text();
    return { status: response.status, answers: text ? messages(text) : [] };
  };
  const missingHeader = await post(JSON.parse(discover), wireHeaders);
    expect(missingHeader.status).toBe(400);
    expect(missingHeader.answers[0]).toMatchObject({ id: 1, error: { code: -32020 } });
  const refused = await post({ jsonrpc: '2.0', id: 4, method: 'ping' }, { ...earlier, 'MCP-Protocol-Version': '2024-01-01' });
    expect(refused.status).toBe(400);
    expect(refused.answers[0]).toMatchObject({ id: 4, error: { code: -32022,
      data: { supported: ['2026-07-28'], requested: '2024-01-01' } } });
  for (const version of ['2024-11-05', '2024-10-07']) {
    const pinged = await post({ jsonrpc: '2.0', id: 3, method: 'ping' }, { ...earlier, 'MCP-Protocol-Version': version });
      expect(pinged.status, version).toBe(200);
      expect(pinged.answers[0].result, version).toEqual({});
  }
  // server/discover is of 2026-07-28: an earlier revision does not have it (-32601), and a request with
  // the 2026-07-28 header but without that revision's _meta envelope is invalid (-32602)
  const bareDiscover = { jsonrpc: '2.0', id: 5, method: 'server/discover' };
  for (const extra of [{}, { 'MCP-Protocol-Version': '2025-06-18' }]) {
    const unknown = await post(bareDiscover, { ...earlier, ...extra });
      expect(unknown.status).toBe(200);
      expect(unknown.answers[0]).toMatchObject({ id: 5, error: { code: -32601 } });
  }
  const bare = await post(bareDiscover, { ...wireHeaders, 'MCP-Protocol-Version': '2026-07-28' });
    expect(bare.status).toBe(400);
    expect(bare.answers[0]).toMatchObject({ id: 5, error: { code: -32602 } });
  const notice = { jsonrpc: '2.0', method: 'notifications/initialized' };
    expect((await post(notice, { ...earlier, 'MCP-Protocol-Version': '2026-07-28' })).status).toBe(202);
  // JSON-RPC batches are of 2025-03-26 and before; later revisions send one message a request
  const batch = [{ jsonrpc: '2.0', id: 7, method: 'ping' }, notice, { jsonrpc: '2.0', id: 8, method: 'server/discover' }];
  for (const extra of [{}, { 'MCP-Protocol-Version': '2025-03-26' }, { 'MCP-Protocol-Version': '2024-11-05' }]) {
    const answered = await post(batch, { ...earlier, ...extra });
      expect(answered.status).toBe(200);
    const byId = Object.fromEntries(answered.answers.map(answer => [answer.id, answer]));
      expect(byId[7].result).toEqual({});
      expect(byId[8].error.code).toBe(-32601);
  }
    expect((await post([notice], earlier)).status).toBe(202);
  for (const version of ['2025-06-18', '2025-11-25', '2026-07-28']) {
      expect((await post(batch, { ...earlier, 'MCP-Protocol-Version': version })).status, version).toBe(400);
  }
    expect((await post([], earlier)).status).toBe(400);
  });
  it('discovers only implemented capabilities', async () => {
  const discovery = await fetch(endpoint, { method: 'POST', body: discover,
    headers: { ...wireHeaders, 'MCP-Protocol-Version': '2026-07-28' } });
    expect(discovery.status).toBe(200);
  const advertised = (await discovery.json()).result.capabilities;
    expect(Boolean(advertised.tools)).toBe(true);
    expect(Boolean(advertised.resources)).toBe(true);
    expect(Boolean(advertised.prompts)).toBe(true);
  });
  it('lists generated capabilities through the MCP client', async () => {
  const client = new Client({ name: 'generated-http-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  const headers = { Origin: origin };
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), { requestInit: { headers } }));
      if (true) expect((await client.listTools()).tools.length).toBe(5);
      if (true) expect((await client.listResources()).resources.length).toBe(1);
      if (true) expect((await client.listPrompts()).prompts.length).toBe(1);
    } finally { await client.close(); }
    console.log('verified generated MCP capabilities over HTTP');
  }, 15000);
});
