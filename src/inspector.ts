import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mcpAccessProof } from './mcp-access.js';

/**
 * The MCP Reference page: a browser that opens this server's address (GET /, or a GET of the MCP endpoint
 * that asks for text/html and not for text/event-stream) gets a reference of its tools, resources and
 * prompts, and can connect to try them. Agents are not affected. INSPECTOR_PAGE_ENABLED=false turns it off.
 */
export const inspectorEnabled = !/^(false|0|off|no)$/i.test((process.env.INSPECTOR_PAGE_ENABLED ?? '').trim());
/** INSPECTOR_MANIFEST_ENABLED=false keeps the server's description (tools, resources, prompts) private. */
export const manifestEnabled = !/^(false|0|off|no)$/i.test((process.env.INSPECTOR_MANIFEST_ENABLED ?? '').trim());

const folder = new URL('../inspector/', import.meta.url);
function read(name: string): Buffer | undefined {
  try { return readFileSync(new URL(name, folder)); } catch { return undefined; }
}
/** MCP_ACCESS_ADDRESS: this server's address in MCP Access, shown on the page when a call did not come through it. */
const accessAddressSetting = (process.env.MCP_ACCESS_ADDRESS ?? '').trim();
const mcpAccessAddress = /^https:\/\/[A-Za-z0-9._~:\/?#@!$&()*+,;=%-]+$/.test(accessAddressSetting) ? accessAddressSetting : '';
/** The manifest says whether the MCP endpoint takes calls only through MCP Access, as this server runs now. */
function withProof(body: Buffer | undefined): Buffer | undefined {
  return body && Buffer.from(body.toString('utf8').split('%%MCP_ACCESS_PROOF%%').join(mcpAccessProof)
    .split('%%MCP_ACCESS_ADDRESS%%').join(mcpAccessAddress), 'utf8');
}
const template = inspectorEnabled ? read('index.html')?.toString('utf8') : undefined;
const assets = new Map<string, { type: string; body: Buffer }>();
if (template !== undefined) {
  for (const [name, type] of [['inspector.css', 'text/css; charset=utf-8'],
      ['inspector.js', 'text/javascript; charset=utf-8'], ['logo.svg', 'image/svg+xml'],
      ['manifest.json', 'application/json; charset=utf-8']] as const) {
    if (name === 'manifest.json' && !manifestEnabled) continue;
    const body = name === 'manifest.json' ? withProof(read(name)) : read(name);
    if (body) assets.set('/_inspector/' + name, { type, body });
  }
}

export const inspectorHeaders: Record<string, string> = {
  'content-security-policy': 'default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; media-src data:; connect-src \'self\'; font-src \'self\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'; frame-ancestors \'none\'',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cache-control': 'no-store',
};

/** The way back from a page at `path` to the root, relative, so the page also works behind a path prefix. */
function baseFor(path: string): string {
  const depth = path.split('/').filter(Boolean).length;
  return depth <= 1 ? './' : '../'.repeat(depth - 1);
}
const pages = new Map<string, Buffer>();
function page(path: string): Buffer | undefined {
  if (template === undefined) return undefined;
  let body = pages.get(path);
  if (!body) { body = Buffer.from(template.split('%%BASE%%').join(baseFor(path)), 'utf8'); pages.set(path, body); }
  return body;
}

/** A browser asks for a page: text/html, and not the event stream an agent's GET asks for. */
export function wantsPage(accept: string | undefined): boolean {
  const value = (accept ?? '').toLowerCase();
  return value.includes('text/html') && !value.includes('text/event-stream');
}

/** The page calls the endpoint from this server's own address; a browser sets that Origin, a page elsewhere cannot. */
export function sameOrigin(origin: string, host: string): boolean {
  return template !== undefined && host.length > 0 && (origin === 'https://' + host || origin === 'http://' + host);
}

/** Answers a request for the page or its files and returns true; false lets the server go on as before. */
export function inspectorResponse(req: IncomingMessage, res: ServerResponse, mcpPath: string): boolean {
  if (template === undefined || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const path = (req.url ?? '/').split('?')[0] ?? '/';
  let type = 'text/html; charset=utf-8';
  let body: Buffer | undefined;
  if (path === '/' && mcpPath !== '/') body = page('/');
  else if (path === mcpPath && wantsPage(req.headers.accept)) body = page(mcpPath);
  else {
    const asset = assets.get(path);
    if (!asset) return false;
    type = asset.type;
    body = asset.body;
  }
  if (!body) return false;
  res.writeHead(200, { ...inspectorHeaders, 'content-type': type, 'content-length': String(body.length) });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
