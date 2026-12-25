import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';

// A stand-in for Google's keys, and tokens signed like the ones MCP Access sends.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = 'mcp-access@example.iam.gserviceaccount.com';
const inspector = true; const health = true; const bakedAccount = false;
let certs; const children = []; let output = '';
function token(origin, claims, key = privateKey) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = encode({ alg: 'RS256', kid: 'k1', typ: 'JWT' }) + '.' + encode({ iss: 'https://accounts.google.com',
    aud: origin, email: account, email_verified: true, iat: now, exp: now + 3600, sub: '1', ...claims });
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), key).toString('base64url');
}
const discover = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'mcp-access-test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {} } } });
const call = (origin, proof) => fetch(origin + '/mcp', { method: 'POST', body: discover, headers: { Origin: origin,
  Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', 'Mcp-Method': 'server/discover',
  'MCP-Protocol-Version': '2026-07-28', ...(proof === undefined ? {} : { 'X-MCP-Access-Token': proof }) } });
const proofState = async (origin) => (await (await fetch(origin + '/_inspector/manifest.json')).json()).mcpAccess.proof;
const accessAddress = async (origin) => (await (await fetch(origin + '/_inspector/manifest.json')).json()).mcpAccess.address;

// MCP_DIRECT_ACCESS is set for each server: a bundle made with direct access allowed defaults it to true
async function start(port, accounts, address, direct) {
  const host = '127.0.0.1:' + port; const origin = 'http://' + host;
  const child = spawn(process.execPath, ['dist/http.js'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', MCP_ALLOWED_HOSTS: host, MCP_ALLOWED_ORIGINS: origin,
    MCP_API_KEYS: 'generated-protocol-test-key', MCP_DIRECT_ACCESS: direct, MCP_ACCESS_SERVICE_ACCOUNTS: accounts,
    MCP_ACCESS_CERTS_URL: 'http://127.0.0.1:' + certs.address().port + '/certs', MCP_ACCESS_ADDRESS: address } });
  children.push(child);
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  for (let i = 0; i < 100; i++) {
    if (await fetch(origin + '/mcp', { method: 'POST' }).then(() => true, () => false)) return origin;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('HTTP MCP server did not become ready. Output:\n' + output);
}

describe('the MCP endpoint and MCP Access', () => {
  let enforced; let unnamed; let direct;
  beforeAll(async () => {
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
    certs = createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json',
      'cache-control': 'public, max-age=600' }).end(JSON.stringify({ keys: [jwk] })));
    await new Promise((resolve) => certs.listen(0, '127.0.0.1', resolve));
    enforced = await start(18124, account, 'https://access.example/mcp-access/development/this-server', 'false');
    // no account in the environment: the one it was generated with, if any; an address that is not https
    unnamed = await start(18125, '', 'javascript:alert(1)', 'false');
    // the owner chose direct access: an account is named, but the check is off
    direct = await start(18126, account, '', 'true');
  }, 30000);
  afterAll(() => { for (const child of children) child.kill(); if (certs) certs.close(); });

  it('with an MCP Access account, refuses a call without the proof or with one that is not for this server', async () => {
    expect((await call(enforced, undefined)).status).toBe(403);
    expect((await call(enforced, 'not-a-token')).status).toBe(403);
    expect((await call(enforced, token('https://another-server.example', {}))).status, 'another server\'s token').toBe(403);
    expect((await call(enforced, token(enforced, { email: 'someone@example.iam.gserviceaccount.com' }))).status, 'another account').toBe(403);
    expect((await call(enforced, token(enforced, { exp: Math.floor(Date.now() / 1000) - 3600 }))).status, 'expired').toBe(403);
    expect((await call(enforced, token(enforced, {}, otherKey))).status, 'not signed by the keys').toBe(403);
    expect((await (await call(enforced, undefined)).json()).error).toBe('mcp_access_required');
  });
  it('with an MCP Access account, takes a call that came through MCP Access', async () => {
    const answer = await call(enforced, 'Bearer ' + token(enforced, {}));
    expect(answer.status).toBe(200);
    expect((await answer.json()).result.capabilities).toBeDefined();
    if (inspector) expect(await proofState(enforced)).toBe('required');
    // the page shows the server's MCP Access address when a call of its own is refused
    if (inspector) expect(await accessAddress(enforced)).toBe('https://access.example/mcp-access/development/this-server');
  });
  it('keeps the health path public', async () => {
    if (health) expect((await fetch(enforced + '/health')).status).toBe(200);
  });
  it('without an account named anywhere, is not enforced yet and says so', async () => {
    expect((await call(unnamed, undefined)).status).toBe(bakedAccount ? 403 : 200);
    if (inspector) expect(await proofState(unnamed)).toBe(bakedAccount ? 'required' : 'not configured');
    if (inspector) expect(await accessAddress(unnamed), 'only an https address is shown').toBe('');
    if (!bakedAccount) expect(output).toContain('so this server still takes direct calls');
  });
  it('with direct access chosen, takes a call without the proof; only its own credential applies', async () => {
    const answer = await call(direct, undefined);
    expect(answer.status).toBe(200);
    expect((await answer.json()).result.capabilities).toBeDefined();
    if (inspector) expect(await proofState(direct)).toBe('off');
  });
});
