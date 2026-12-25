import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/*
 * The MCP endpoint takes a call only when it came through ForgeSphere MCP Access: X-MCP-Access-Token holds
 * a Google ID token that Google signed, for this server's own origin, issued to one of the service accounts
 * MCP Access runs as. The reference page, the manifest and /health stay public. MCP_DIRECT_ACCESS=true turns
 * this off, for an owner who chose to let clients call the server directly (its own credential still applies).
 */
const directAccess = (process.env.MCP_DIRECT_ACCESS || 'false').trim().toLowerCase() === 'true';
const accounts = new Set((process.env.MCP_ACCESS_SERVICE_ACCOUNTS || '').split(',')
  .map((v) => v.trim().toLowerCase()).filter(Boolean));
const audiences = new Set((process.env.MCP_ACCESS_AUDIENCES ?? '').split(',')
  .map((v) => v.trim().toLowerCase().replace(/\/+$/, '')).filter(Boolean));
const certsUrl = process.env.MCP_ACCESS_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
/** How far Google's clock may differ from this server's. */
const CLOCK_SKEW_SECONDS = 60;
export const MCP_ACCESS_HEADER = 'x-mcp-access-token';

/** Whether the check is enforced: 'required'; 'off' when the owner chose direct access; 'not configured' until an account is named. */
export const mcpAccessProof: 'required' | 'off' | 'not configured' = directAccess ? 'off'
  : accounts.size === 0 ? 'not configured' : 'required';
if (mcpAccessProof === 'not configured') {
  console.error('MCP Access check: no MCP Access service account is configured (MCP_ACCESS_SERVICE_ACCOUNTS), so this '
    + 'server still takes direct calls. Set it to the service account MCP Access runs as to take calls only through MCP Access.');
}

let keys = new Map<string, KeyObject>();
let keysUntil = 0;
let lastFetch = 0;
let fetching: Promise<void> | undefined;

/**
 * Google's signing keys, kept as long as Google says. A key not known yet is looked for at most every 30 s,
 * and after a failed fetch the next one waits 10 s.
 */
async function loadKeys(unknownKey: boolean): Promise<void> {
  const now = Date.now();
  if (!unknownKey && now < keysUntil) return;
  // one fetch at a time: a request that comes while it runs waits for it
  if (fetching) { await fetching; return; }
  if (now - lastFetch < (unknownKey && now < keysUntil ? 30_000 : 10_000)) return;
  fetching = fetchKeys().finally(() => { fetching = undefined; });
  await fetching;
}

async function fetchKeys(): Promise<void> {
  lastFetch = Date.now();
  try {
    const response = await fetch(certsUrl, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!response.ok) return;
    const body = (await response.json()) as { keys?: Array<Record<string, unknown>> };
    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      try { next.set(jwk.kid, createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' })); } catch { continue; /* not a key */ }
    }
    if (next.size === 0) return;
    keys = next;
    const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '');
    keysUntil = Date.now() + Math.min(Number(maxAge?.[1] ?? 3600), 86_400) * 1000;
  } catch {
    return; // the keys kept so far stay
  }
}

export type McpAccessCheck = { ok: true } | { ok: false; status: 403; error: string; description: string };

const refused: McpAccessCheck = { ok: false, status: 403, error: 'mcp_access_required',
  description: 'This server takes MCP calls only through ForgeSphere MCP Access. Connect with the server\'s MCP Access address.' };

function part(value: string): Record<string, unknown> | undefined {
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : undefined;
  } catch { return undefined; }
}

function origin(host: string, scheme: string): string {
  const port = scheme === 'https' ? ':443' : ':80';
  return scheme + '://' + (host.endsWith(port) ? host.slice(0, -port.length) : host);
}

/** The token's audience must be the origin this request was sent to, or one of MCP_ACCESS_AUDIENCES. */
function audienceAccepted(audience: unknown, host: string | undefined): boolean {
  if (typeof audience !== 'string') return false;
  const sent = audience.trim().toLowerCase().replace(/\/+$/, '');
  if (audiences.has(sent)) return true;
  if (!host) return false;
  const name = host.toLowerCase();
  return sent === origin(name, 'https') || sent === origin(name, 'http');
}

export async function checkMcpAccess(req: IncomingMessage): Promise<McpAccessCheck> {
  // not enforced while the owner chose direct access or no MCP Access account is named yet
  if (mcpAccessProof !== 'required') return { ok: true };
  const sent = req.headers[MCP_ACCESS_HEADER];
  if (typeof sent !== 'string') return refused;
  const token = sent.replace(/^bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (token.length > 8192 || parts.length !== 3) return refused;
  const header = part(parts[0]!); const claims = part(parts[1]!);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return refused;
  await loadKeys(false);
  let key = keys.get(header.kid);
  if (!key) { await loadKeys(true); key = keys.get(header.kid); }
  if (!key) return refused;
  let signed = false;
  try {
    signed = verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2]!, 'base64url'));
  } catch { signed = false; }
  if (!signed) return refused;
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.iss !== 'string' || !ISSUERS.has(claims.iss)) return refused;
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) return refused;
  if (typeof claims.iat === 'number' && claims.iat > now + CLOCK_SKEW_SECONDS) return refused;
  if (claims.email_verified !== true || typeof claims.email !== 'string'
    || !accounts.has(claims.email.toLowerCase())) return refused;
  if (!audienceAccepted(claims.aud, req.headers.host)) return refused;
  return { ok: true };
}
