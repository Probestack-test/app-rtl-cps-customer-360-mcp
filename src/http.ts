import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createMcpHandler, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createServer } from './server.js';
import { registry, httpRequests, httpRequestDuration } from './telemetry.js';
import { inspectorResponse, sameOrigin } from './inspector.js';
import { checkMcpAccess } from './mcp-access.js';
import { checkSettings } from './kit.js';


// A required setting that is missing, or a value that is not allowed, stops the server here.
checkSettings();
// A client of an earlier revision (the initialize handshake) is served statelessly by the same factory,
// behind the same host, origin and key checks below.
const mcp = createMcpHandler(() => createServer(), { legacy: 'stateless' });
const nodeHandler = toNodeHandler(mcp);
const allowedHosts = new Set((process.env.MCP_ALLOWED_HOSTS ?? '').split(',').map(v => v.trim()).filter(Boolean));
const allowedOrigins = new Set((process.env.MCP_ALLOWED_ORIGINS ?? '').split(',').map(v => v.trim()).filter(Boolean));
const keys = (process.env.MCP_API_KEYS ?? '').split(',').map(v => v.trim()).filter(Boolean).map(hash);
function hash(v: string): Buffer { return createHash('sha256').update(v).digest(); }
// The keys are the ones in MCP_API_KEYS.
async function authorized(value: string | string[] | undefined): Promise<boolean> {
  if (!false) return true; if (typeof value !== 'string' || value.length === 0) return false;
  if (keys.length === 0) return false;
  const candidate = hash(value); let ok = false; for (const key of keys) if (timingSafeEqual(candidate, key)) ok = true; return ok;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** The request body, or undefined when it is larger than the limit (what is over it is not read). */
async function readBody(req: IncomingMessage): Promise<string | undefined> {
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) return undefined;
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}
/** A header value, decoded when the client had to encode it. */
function headerValue(value: string): string {
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value);
  return encoded ? Buffer.from(encoded[1]!, 'base64').toString('utf8') : value;
}
/**
 * The name of a header that says something else than the body. A gateway may have decided by these
 * headers, so on every protocol revision one that is sent must match.
 */
function mismatchedHeader(req: IncomingMessage, body: unknown): string | undefined {
  const message = (body ?? {}) as { method?: unknown; params?: { name?: unknown; uri?: unknown } };
  const named = message.method === 'tools/call' || message.method === 'prompts/get' ? message.params?.name
    : message.method === 'resources/read' ? message.params?.uri : undefined;
  if ((req.headersDistinct['mcp-method'] ?? []).some(value => value !== message.method)) return 'Mcp-Method';
  if ((req.headersDistinct['mcp-name'] ?? []).some(value => typeof named !== 'string' || headerValue(value) !== named)) return 'Mcp-Name';
  return undefined;
}
/** The revisions served after the initialize handshake: the SDK's list. */
const EARLIER_VERSIONS = new Set<string>(SUPPORTED_PROTOCOL_VERSIONS);
/**
 * The MCP-Protocol-Version headers of the revisions that allow a JSON-RPC batch in one POST: 2025-03-26
 * (whose clients send no header) and before. 2025-06-18 removed batches; 2026-07-28 has none.
 */
const BATCH_VERSIONS = new Set(['2025-03-26', '2024-11-05', '2024-10-07']);
function protocolVersion(req: IncomingMessage): string | undefined {
  const header = req.headers['mcp-protocol-version'];
  return typeof header === 'string' ? header : undefined;
}
/**
 * Why a request cannot be served for its protocol version (code, message, data), or undefined when the SDK
 * serves it. Checked here so that every refusal names the request's id. The version in the body's _meta
 * is the one that counts, and a request of 2026-07-28 must also name it in MCP-Protocol-Version.
 */
function protocolRefusal(req: IncomingMessage, body: unknown): [number, string, unknown?] | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const message = body as { method?: unknown; params?: { name?: unknown; uri?: unknown; _meta?: Record<string, unknown> } };
  const version = protocolVersion(req);
  const request = 'id' in message;
  const meta = message.params?._meta;
  const claim = meta?.['io.modelcontextprotocol/protocolVersion'];
  const unsupported = (requested: string): [number, string, unknown] =>
    [-32022, 'Unsupported protocol version', { supported: ['2026-07-28'], requested }];
  if (claim === undefined) {
    // a client of an earlier revision, served by the SDK
    if (version === undefined || EARLIER_VERSIONS.has(version)) return undefined;
    if (version >= '2026-07-28') {
      // initialize is of the earlier revisions, and a request of this one carries the envelope; a
      // notification has no header requirement in it
      if (message.method === 'initialize') return [-32020, 'MCP-Protocol-Version header mismatch'];
      if (request) return [-32602, `Invalid params: the request has no _meta io.modelcontextprotocol/protocolVersion, which protocol ${version} requires`];
      if (version === '2026-07-28') return undefined;
    }
    return unsupported(version);
  }
  const capabilities = meta?.['io.modelcontextprotocol/clientCapabilities'];
  if (typeof claim !== 'string' || (request && (typeof capabilities !== 'object' || capabilities === null || Array.isArray(capabilities)))) {
    return [-32602, 'Invalid params: the request _meta needs io.modelcontextprotocol/protocolVersion (a string) and io.modelcontextprotocol/clientCapabilities (an object)'];
  }
  if (version !== undefined && version !== claim) return [-32020, 'MCP-Protocol-Version header mismatch'];
  if (claim !== '2026-07-28') return unsupported(claim);
  if (version === undefined && request) return [-32020, 'MCP-Protocol-Version header mismatch'];
  // the headers a request of this revision must carry
  if (request && !req.headers['mcp-method']) return [-32020, 'Mcp-Method header mismatch'];
  const named = message.method === 'tools/call' || message.method === 'prompts/get' ? message.params?.name
    : message.method === 'resources/read' ? message.params?.uri : undefined;
  if (request && typeof named === 'string' && !req.headers['mcp-name']) return [-32020, 'Mcp-Name header mismatch'];
  return undefined;
}
const server = createHttpServer(async (req, res) => {
  const host = req.headers.host ?? ''; const origin = req.headers.origin;
  if (allowedHosts.size === 0 || !allowedHosts.has(host) || (origin && !allowedOrigins.has(origin) && !sameOrigin(origin, host))) { res.writeHead(403).end(); return; }
  if (inspectorResponse(req, res, '/mcp')) return;
  
  if (true && req.method === 'GET' && (req.url === '/health' || req.url === '/ready')) { res.writeHead(200, {'content-type':'application/json'}).end('{"status":"UP"}'); return; }
  if (true && req.method === 'GET' && req.url === '/metrics') { res.writeHead(200, {'content-type': registry.contentType}).end(await registry.metrics()); return; }
  if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
  // Only through MCP Access (src/mcp-access.ts), before the server's own credential is checked.
  const access = await checkMcpAccess(req);
  if (!access.ok) { res.writeHead(access.status, {'content-type':'application/json'}).end(JSON.stringify({ error: access.error, error_description: access.description })); return; }
  if (!(await authorized(req.headers['x-api-key']))) { res.writeHead(401, {'www-authenticate':'ApiKey'}).end(); return; }
  
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    httpRequests.inc({ status: String(res.statusCode) });
    httpRequestDuration.observe(Number(process.hrtime.bigint() - startedAt) / 1e9);
  });
  if (req.method !== 'POST') { void nodeHandler(req, res); return; }
  const refuse = (id: unknown, code: number, message: string, data?: unknown) => res.writeHead(400, {'content-type':'application/json'})
    .end(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: data === undefined ? { code, message } : { code, message, data } }));
  let body: unknown;
  try {
    const sent = await readBody(req);
    if (sent === undefined) { res.writeHead(413, {connection:'close'}).end(); return; }
    body = JSON.parse(sent);
  } catch { refuse(null, -32700, 'Parse error'); return; }
  if (Array.isArray(body)) {
    // 2025-03-26 requires a server to take a JSON-RPC batch; from 2025-06-18 on a body is one message
    const version = protocolVersion(req);
    if (!req.headers['mcp-method'] && !req.headers['mcp-name'] && (version === undefined || BATCH_VERSIONS.has(version))) {
      void nodeHandler(req, res, body); return;
    }
    refuse(null, -32600, 'Batch requests are not supported'); return;
  }
  const id = (body as { id?: unknown } | null)?.id;
  const mismatched = mismatchedHeader(req, body);
  if (mismatched) { refuse(id, -32020, `${mismatched} header mismatch`); return; }
  const refused = protocolRefusal(req, body);
  if (refused) { refuse(id, ...refused); return; }
  void nodeHandler(req, res, body);
});
server.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '0.0.0.0');
process.on('SIGTERM', async () => { server.close(); await mcp.close(); });
