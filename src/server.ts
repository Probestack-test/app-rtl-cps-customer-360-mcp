import { McpServer, ResourceTemplate, fromJsonSchema } from '@modelcontextprotocol/server';
import { prompts, resourceTemplates, resources, tools, upstreamBaseUrl } from './catalog.js';
import { customHandlers } from './custom/index.js';
import { tracer, toolCalls, toolCallDuration } from './telemetry.js';
import { logError } from './logger.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isInputRequiredResult, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, type ServerContext }
  from '@modelcontextprotocol/server';
import * as kit from './kit.js';


type Arguments = Record<string, unknown>;
let consecutiveFailures = 0; let circuitOpenUntil = 0;
const retryEnabled = false; const circuitEnabled = true; const timeoutEnabled = true;
/** How long one call may take before it fails: the upstream API and its token endpoint, and a connector's API. */
const upstreamTimeoutMs = timeoutSetting(process.env.UPSTREAM_TIMEOUT_MS, timeoutEnabled ? 10000 : 30000);
const connectorTimeoutMs = timeoutSetting(process.env.CONNECTOR_TIMEOUT_MS, 30000);
function timeoutSetting(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
const upstreamAuth: string = 'NONE'; const upstreamApiKeyHeader = 'X-API-Key'; const upstreamApiKeyQuery: string = '';
let cachedToken: { value: string; clientId: string; expiresAt: number } | undefined;
function value(args: Arguments, name: string): unknown { return args[name]; }
// An argument the caller left out takes the default its inputSchema property declares (an OpenAPI
// parameter's default, for example), so the upstream request carries it. A value the caller sent is
// kept as it is, null, false, 0 and "" included.
function withDefaults(tool: any, args: Arguments): Arguments {
  const properties = tool?.inputSchema?.properties;
  if (!properties || typeof properties !== 'object' || !args || typeof args !== 'object') return args;
  let filled: Arguments | undefined;
  for (const [name, schema] of Object.entries(properties as Record<string, any>)) {
    if (!schema || typeof schema !== 'object' || !Object.prototype.hasOwnProperty.call(schema, 'default')) continue;
    if (args[name] !== undefined || schema.default === undefined) continue;
    filled ??= { ...args };
    filled[name] = JSON.parse(JSON.stringify(schema.default));
  }
  return filled ?? args;
}
function encode(v: unknown): string { return encodeURIComponent(String(v)); }
// One path segment of the upstream URL. "." and ".." are not encoded by encodeURIComponent, and a URL
// parser would resolve them, so a caller could step out of the path the binding names.
function pathSegment(name: string, v: unknown): string {
  const text = String(v);
  if (text === '.' || text === '..') throw new Error(`The value of ${name} must not be "." or ".."`);
  return encodeURIComponent(text);
}
/** Every call below may carry a credential, so none follows a redirect: the new address could be anyone's. */
function refuseRedirect(who: string, response: Response): void {
  if (response.status < 300 || response.status > 399) return;
  const failure = new Error(`${who} ${response.status}: a redirect is not followed, because the request may carry a credential. Use the address the API answers at`) as Error & { status?: number };
  failure.status = response.status;
  throw failure;
}
/** The JSON of an answer, null for an empty one, or the text itself when it is not JSON. */
function jsonOrText(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}
function delay(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }

function invokeBuiltin(tool: any, args: Arguments): unknown {
  const binding = tool.builtin;
  switch (binding.operation) {
    case 'ECHO': return value(args, String(binding.argument));
    case 'CONSTANT': return binding.value;
    case 'TEMPLATE': return String(binding.template).replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g,
      (_match: string, name: string) => String(value(args, name) ?? ''));
    case 'CURRENT_TIME': return { timestamp: new Date().toISOString() };
    default: throw new Error(`Unsupported builtin operation ${String(binding.operation)}`);
  }
}

async function invokeDatabase(_tool: any, _args: Arguments): Promise<unknown> {
  throw new Error('This bundle was not generated with database support');
}

const extraUpstreamHeaders: Array<{ name: string; kind: string; value?: string; env?: string }> = [];
async function upstreamAuthHeaders(): Promise<Record<string, string>> {
  const headers = await upstreamCredentialHeaders();
  for (const extra of extraUpstreamHeaders) {
    if (extra.kind === 'STATIC') headers[extra.name] = extra.value as string;
    else if (extra.kind === 'SECRET') {
      const secret = process.env[extra.env as string];
      if (!secret) throw new Error(`${extra.env} must be set`);
      headers[extra.name] = secret;
    } else headers[extra.name] = (await import('node:crypto')).randomUUID();
  }
  return headers;
}

const maskResourceErrors = true;
const resourceMaxBytes = Number(process.env.RESOURCE_MAX_BYTES ?? 1048576);

/** The values that start with what has been typed, ignoring case; the SDK caps the list it returns. */
function completeFrom(values: string[]): (value: string) => string[] {
  return (value: string) => {
    const typed = String(value ?? '').toLowerCase();
    return values.filter(candidate => candidate.toLowerCase().startsWith(typed));
  };
}

function templateCompletions(resource: any): Record<string, (value: string) => string[] | Promise<string[]>> | undefined {
  const declared = resource.completions as Record<string, string[]> | undefined;
  const asked = resource.completionFrom as Record<string, any> | undefined;
  if (!declared && !asked) return undefined;
  return Object.fromEntries([
    ...Object.entries(declared ?? {}).map(([name, values]) => [name, completeFrom(values)]),
    ...Object.entries(asked ?? {}).map(([name, source]) => [name, (value: string) => completeFromUpstream(source, value)])]);
}

/**
 * Values the target API offers for what has been typed: a GET whose only argument is `value`. The answer is
 * an array, or an object whose itemsField is one; an item is a value, or an object whose valuesField is.
 * A failed read offers nothing rather than failing the client's typing.
 */
async function completeFromUpstream(source: any, value: string): Promise<string[]> {
  try {
    const data: any = await invoke({ bindingType: 'HTTP', http: source.http }, { value: String(value ?? '') });
    const items: unknown[] = Array.isArray(data) ? data
      : source.itemsField && data && Array.isArray(data[source.itemsField]) ? data[source.itemsField] : [];
    const values: string[] = [];
    for (const item of items) {
      const picked = item !== null && typeof item === 'object' && source.valuesField
        ? (item as Record<string, unknown>)[source.valuesField] : item;
      if (['string', 'number', 'boolean'].includes(typeof picked) && !values.includes(String(picked))) values.push(String(picked));
    }
    return values;
  } catch (error) {
    logError('completion_failed', { message: error instanceof Error ? error.message : 'Completion failed' });
    return [];
  }
}

/** A value taken from a URI arrives percent-encoded; it is decoded once, so it is the value the caller meant. */
function decodeVariable(name: string, raw: string): string {
  const invalid = new Error(`The value of ${name} is not valid percent-encoding`);
  if (/%(?![0-9A-Fa-f]{2})/.test(raw)) throw invalid;
  try { return decodeURIComponent(raw); } catch { throw invalid; }
}

/** A resource whose content lives in the upstream API: every read is a fresh GET, never stored text. */
async function readUpstreamResource(resource: any, uri: string, variables: Record<string, string | string[]>) {
  try {
    const args: Arguments = {};
    for (const [name, raw] of Object.entries(variables)) args[name] = decodeVariable(name, [raw].flat().join(','));
    const data = await invoke({ bindingType: 'HTTP', http: resource.http }, args);
    const text = data === null || data === undefined ? '' : typeof data === 'string' ? data : JSON.stringify(data);
    if (Buffer.byteLength(text) > resourceMaxBytes) {
      throw new Error(`The upstream answer is larger than the ${resourceMaxBytes} bytes a resource may return`);
    }
    return { uri, mimeType: resource.mimeType, text };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Resource read failed';
    logError('resource_read_failed', { resource: resource.name, message: maskResourceErrors ? 'Resource read failed' : rawMessage });
    throw new Error(maskResourceErrors ? 'Resource read failed' : rawMessage);
  }
}
function promptArgsSchema(prompt: any): any {
  const declared: any[] = prompt.arguments ?? [];
  const properties = Object.fromEntries(declared.map((arg: any) =>
    [arg.name, { type: 'string', description: arg.description }]));
  const required = declared.filter((arg: any) => arg.required).map((arg: any) => arg.name);
  return fromJsonSchema({ type: 'object', properties, required, additionalProperties: false });
}

// The API is called without a credential.
async function upstreamValues(): Promise<{ apiKey?: string; clientId?: string; clientSecret?: string; tokenUrl?: string; scopes?: string[]; username?: string; password?: string; token?: string }> {
  return {};
}


async function upstreamCredentialHeaders(): Promise<Record<string, string>> {
  if (upstreamAuth === 'NONE') return {};
  const values = await upstreamValues();
  if (upstreamAuth === 'BASIC') {
    if (!values.username || !values.password) throw new Error('UPSTREAM_USERNAME and UPSTREAM_PASSWORD are required');
    return { authorization: `Basic ${Buffer.from(`${values.username}:${values.password}`).toString('base64')}` };
  }
  if (upstreamAuth === 'BEARER') {
    if (!values.token) throw new Error('UPSTREAM_BEARER_TOKEN must be set');
    return { authorization: `Bearer ${values.token}` };
  }
  if (upstreamAuth === 'API_KEY') {
    if (!values.apiKey) throw new Error('UPSTREAM_API_KEY is required');
    // a key that goes in the query string is added to the URL instead (upstreamCredentialQuery)
    return upstreamApiKeyQuery ? {} : { [upstreamApiKeyHeader]: values.apiKey };
  }
  const clientId = values.clientId; const clientSecret = values.clientSecret;
  if (!clientId || !clientSecret) throw new Error('UPSTREAM_CLIENT_ID and UPSTREAM_CLIENT_SECRET are required');
  // a token got with a client that has since been replaced is not used again
  if (cachedToken && cachedToken.clientId === clientId && cachedToken.expiresAt > Date.now() + 30000)
    return { authorization: `Bearer ${cachedToken.value}` };
  const form = new URLSearchParams({ grant_type: 'client_credentials' });
  const configuredScopes = '';
  const scopes = configuredScopes || (values.scopes ?? []).join(' '); if (scopes) form.set('scope', scopes);
  const configuredTokenUrl: string = '';
  const tokenUrl = configuredTokenUrl || values.tokenUrl || process.env.UPSTREAM_TOKEN_URL || '';
  if (!tokenUrl) throw new Error('No upstream token endpoint is configured');
  const response = await fetch(tokenUrl, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded',
    authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` }, body: form,
    signal: AbortSignal.timeout(upstreamTimeoutMs) });
  if (!response.ok) throw new Error(`Upstream token endpoint returned ${response.status}`);
  // Apigee token proxies may name the field access-token; both spellings are read
  const token = await response.json() as { access_token?: string; 'access-token'?: string; expires_in?: number | string };
  const accessToken = token.access_token ?? token['access-token'];
  if (!accessToken) throw new Error('Upstream token response has no access_token');
  cachedToken = { value: accessToken, clientId, expiresAt: Date.now() + (Number(token.expires_in ?? 300) || 300) * 1000 };
  return { authorization: `Bearer ${cachedToken.value}` };
}

async function upstreamCredentialQuery(): Promise<Record<string, string>> {
  if (upstreamAuth !== 'API_KEY' || !upstreamApiKeyQuery) return {};
  const values = await upstreamValues();
  if (!values.apiKey) throw new Error('UPSTREAM_API_KEY is required');
  return { [upstreamApiKeyQuery]: values.apiKey };
}

async function invokeCustom(tool: any, args: Arguments): Promise<unknown> {
  const handler = customHandlers[tool.custom.handler as string];
  if (!handler) throw new Error(`No handler named ${String(tool.custom.handler)} is registered`);
  return handler(args as Record<string, unknown>, currentToolContext());
}

async function invokeConnector(tool: any, args: Arguments): Promise<unknown> {
  const connector = tool.connector;
  const request = connector.request;
  let path = request.path as string;
  for (const name of request.pathParams ?? []) path = path.replace(`{${name}}`, pathSegment(name, value(args, name)));
  const url = new URL(path);
  for (const binding of request.query ?? []) if (value(args, binding.arg) !== undefined)
    url.searchParams.set(binding.name, String(value(args, binding.arg)));
  // No token is required for providers/operations that allow unauthenticated access
  // (e.g. GitHub's public-repo reads); the upstream API rejects the call itself,
  // with a clear status, when a token actually is needed.
  const token = process.env[`CONNECTOR_${connector.provider}_TOKEN`];
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  // GitHub's REST API requires this versioned Accept header and recommends pinning the
  // API version explicitly; every other provider ignores both.
  if (connector.provider === 'GITHUB') {
    headers.accept = 'application/vnd.github+json';
    headers['x-github-api-version'] = '2022-11-28';
  }
  for (const binding of request.headers ?? []) if (value(args, binding.arg) !== undefined)
    headers[binding.name] = String(value(args, binding.arg));
  const bodyValue = request.bodyArg ? value(args, request.bodyArg) : undefined;
  let body: string | undefined;
  // Stripe's API only accepts form-encoded bodies; every other connector here uses JSON.
  if (bodyValue !== undefined && connector.provider === 'STRIPE') {
    const form = new URLSearchParams();
    for (const [key, entryValue] of Object.entries(bodyValue as Record<string, unknown>))
      if (entryValue !== undefined) form.set(key, String(entryValue));
    body = form.toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  } else if (bodyValue !== undefined) {
    body = JSON.stringify(bodyValue);
    headers['content-type'] = 'application/json';
  }
  const response = await fetch(url, { method: request.method, headers, body, redirect: 'manual',
    signal: AbortSignal.timeout(connectorTimeoutMs) });
  refuseRedirect(`Connector ${connector.provider}`, response);
  const text = await response.text();
  const data = jsonOrText(text);
  if (!response.ok) throw new Error(`Connector ${connector.provider} ${response.status}: ${text.slice(0, 500)}`);
  return data;
}

async function invoke(tool: any, args: Arguments): Promise<unknown> {
  args = withDefaults(tool, args);
  if (tool.bindingType === 'BUILTIN') return invokeBuiltin(tool, args);
  if (tool.bindingType === 'DATABASE') return invokeDatabase(tool, args);
  if (tool.bindingType === 'CONNECTOR_SDK') return invokeConnector(tool, args);
  if (tool.bindingType === 'CUSTOM') return invokeCustom(tool, args);
  if (tool.bindingType !== 'HTTP') throw new Error(`Unsupported binding ${String(tool.bindingType)}`);
  if (circuitEnabled && Date.now() < circuitOpenUntil) throw new Error('Upstream circuit is open');
  let path = tool.http.path as string;
  for (const name of tool.http.pathParams ?? []) path = path.replace(`{${name}}`, pathSegment(name, value(args, name)));
  const relativePath = path.startsWith('/') ? path.slice(1) : path;
  // UPSTREAM_BASE_URL (documented in .env.example) re-points a deployed server without regenerating it.
  const baseUrl = process.env.UPSTREAM_BASE_URL || upstreamBaseUrl;
  const url = new URL(relativePath, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  for (const binding of tool.http.query ?? []) if (value(args, binding.arg) !== undefined)
    url.searchParams.set(binding.name, String(value(args, binding.arg)));
  for (const [name, key] of Object.entries(await upstreamCredentialQuery())) url.searchParams.set(name, key);
  const headers: Record<string, string> = { accept: 'application/json', ...await upstreamAuthHeaders() };
  for (const binding of tool.http.headers ?? []) if (value(args, binding.arg) !== undefined)
    headers[binding.name] = String(value(args, binding.arg));
  const body = tool.http.bodyArg && value(args, tool.http.bodyArg) !== undefined
    ? JSON.stringify(value(args, tool.http.bodyArg)) : undefined;
  if (body) headers['content-type'] = 'application/json';
  const attempts = retryEnabled ? Number(process.env.UPSTREAM_MAX_ATTEMPTS ?? 3) : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), upstreamTimeoutMs);
    try {
      const response = await fetch(url, { method: tool.http.method, headers, body, signal: controller.signal, redirect: 'manual' });
      refuseRedirect('Upstream', response);
      const text = await response.text();
      const data = jsonOrText(text);
      if (!response.ok) {
        const failure = new Error(`Upstream ${response.status}: ${text.slice(0, 500)}`) as Error & { status?: number };
        failure.status = response.status;
        throw failure;
      }
      consecutiveFailures = 0; return data;
    } catch (error) {
      consecutiveFailures++;
      if (circuitEnabled && consecutiveFailures >= Number(process.env.UPSTREAM_BREAKER_THRESHOLD ?? 5))
        circuitOpenUntil = Date.now() + Number(process.env.UPSTREAM_BREAKER_RESET_MS ?? 30000);
      // Automatic retries are limited to safe methods and transient failures (network error, timeout,
      // 408, 429, 502, 503, 504). A write is never repeated, and a permanent 4xx is never repeated.
      const status = (error as { status?: number }).status;
      const safeMethod = ['GET', 'HEAD'].includes(String(tool.http.method).toUpperCase());
      const transient = status === undefined || [408, 429, 502, 503, 504].includes(status);
      if (!safeMethod || !transient || attempt + 1 >= attempts) throw error;
      await delay(100 * (2 ** attempt));
    } finally { clearTimeout(timer); }
  }
  throw new Error('Upstream invocation exhausted all attempts');
}

export async function invokeToolForTest(name: string, args: Arguments): Promise<unknown> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`Unknown tool ${name}`);
  return invoke(tool, args);
}

// What the definition shows clients when they connect (server/discover, or initialize for an earlier revision).
const serverInfo = { name: "customer-360-mcp", version: "1.0.0", ...JSON.parse("{}") };
const serverOptions = JSON.parse("{\"capabilities\":{\"logging\":{},\"tools\":{\"listChanged\":false},\"resources\":{\"listChanged\":false},\"prompts\":{\"listChanged\":false}}}");

/** The context of the tool call being run: the second argument a tool handler gets. */
const toolCallContext = new AsyncLocalStorage<kit.ToolContext>();
function currentToolContext(): kit.ToolContext | undefined { return toolCallContext.getStore(); }
const fixedResources = new Map<string, any>(resources.map((resource: any) => [String(resource.uri), resource]));

/** The display fields a list shows: title, icons, and for resources annotations and size. */
function displayFields(item: any): Record<string, unknown> {
  return {
    ...(item.title ? { title: item.title } : {}),
    ...(Array.isArray(item.icons) && item.icons.length ? { icons: item.icons } : {}),
    ...(item.annotations && Object.keys(item.annotations).length ? { annotations: item.annotations } : {}),
    ...(typeof item.size === 'number' ? { size: item.size } : {})
  };
}

function staticContents(resource: any, uri: string): any {
  return resource.blob !== undefined
    ? { uri, mimeType: resource.mimeType, blob: resource.blob as string }
    : { uri, mimeType: resource.mimeType, text: String(resource.text) };
}

/** A resource read from a bundled data file; ${NAME} in its path is the deployment's value of that setting. */
function dataFileContents(resource: any, uri: string): any {
  const path = String(resource.dataFile).replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_match: string, name: string) => kit.setting(name) ?? '');
  const bytes = kit.readData(path);
  return resource.dataText ? { uri, mimeType: resource.mimeType, text: bytes.toString('utf8') }
    : { uri, mimeType: resource.mimeType, blob: bytes.toString('base64') };
}

/** Whether this deployment offers an item: each setting its availableWhen names has one of the listed values. */
function offered(item: any): boolean {
  const when = item.availability?.when as Record<string, string[]> | undefined;
  return !when || Object.entries(when).every(([name, values]) => values.includes(kit.setting(name) ?? ''));
}

/** What a call of a tool or prompt that this deployment does not offer is answered with. */
function unavailable(kind: string, item: any): string {
  return item.availability?.message ?? `The ${kind} ${item.name} is not offered by this deployment`;
}

async function callHandler(name: string, ...args: unknown[]): Promise<unknown> {
  const handler = customHandlers[name];
  if (!handler) throw new Error(`No handler named ${name} is registered`);
  return handler(...args);
}

/** What a resource handler returned (text, bytes, a list of contents or a result with contents) as resources/read. */
function resourceResult(value: unknown, uri: string, mimeType: string | undefined): any {
  const type = mimeType ? { mimeType } : {};
  const item = (entry: any) => entry instanceof Uint8Array ? { uri, ...type, blob: Buffer.from(entry).toString('base64') }
    : typeof entry === 'string' ? { uri, ...type, text: entry }
    : { uri, ...type, ...entry, ...(entry && entry.blob instanceof Uint8Array ? { blob: Buffer.from(entry.blob).toString('base64') } : {}) };
  if (isInputRequiredResult(value)) return value;
  if (typeof value === 'string' || value instanceof Uint8Array) return { contents: [item(value)] };
  if (Array.isArray(value)) return { contents: value.map(item) };
  if (value && typeof value === 'object' && Array.isArray((value as any).contents))
    return { ...(value as object), contents: (value as any).contents.map(item) };
  return { contents: [{ uri, mimeType: mimeType ?? 'application/json', text: JSON.stringify(value ?? null) }] };
}

/** A resource built by its own code: the handler gets the URI, the decoded variables and the context. */
async function readByCode(resource: any, uri: string, variables: Record<string, string | string[]>, ctx: ServerContext): Promise<any> {
  try {
    return resourceResult(await callHandler(resource.custom.handler, uri, variables, kit.handlerContext(ctx)), uri, resource.mimeType);
  } catch (error) {
    // A handler that says the resource does not exist (kit.resourceNotFound) is answered so, never masked.
    if (error instanceof ResourceNotFoundError) throw error;
    const rawMessage = error instanceof Error ? error.message : 'Resource read failed';
    logError('resource_read_failed', { resource: resource.name, message: maskResourceErrors ? 'Resource read failed' : rawMessage });
    throw new Error(maskResourceErrors ? 'Resource read failed' : rawMessage);
  }
}

/** What a prompt handler returned (text, a list of messages or a prompt result) as prompts/get. */
function promptResultOf(value: unknown, description: string | undefined): any {
  const described = description ? { description } : {};
  const asMessage = (entry: unknown) => typeof entry === 'string' ? kit.message('user', entry) : entry;
  if (isInputRequiredResult(value)) return value;
  if (typeof value === 'string') return { ...described, messages: [asMessage(value)] };
  if (Array.isArray(value)) return { ...described, messages: value.map(asMessage) };
  if (value && typeof value === 'object' && Array.isArray((value as any).messages))
    return { ...described, ...(value as object), messages: (value as any).messages.map(asMessage) };
  throw new Error('A prompt handler returns text, a list of messages or a prompt result');
}

/** A declared prompt message: text with {{argument}} filled in, an embedded fixed resource, an image or an audio clip. */
function staticMessage(message: any, fill: (template: string) => string): any {
  if (message.type === 'resource') {
    const resource = fixedResources.get(String(message.uri));
    if (!resource) throw new Error(`Resource ${String(message.uri)} is not a fixed resource of this server`);
    return { role: message.role, content: { type: 'resource' as const, resource: staticContents(resource, String(resource.uri)) } };
  }
  if (message.type === 'image' || message.type === 'audio')
    return { role: message.role, content: { type: message.type, data: String(message.data), mimeType: String(message.mimeType) } };
  return { role: message.role, content: { type: 'text' as const, text: fill(String(message.template)) } };
}

/** prompts/list with each argument's title, which the SDK's own list leaves out, and only the prompts offered. */
function listPromptsWithArgumentTitles(server: McpServer): void {
  server.server.removeRequestHandler('prompts/list');
  server.server.setRequestHandler('prompts/list', () => ({ prompts: prompts.filter(offered).map((prompt: any) => ({
    name: prompt.name,
    ...(prompt.title ? { title: prompt.title } : {}),
    ...(prompt.description ? { description: prompt.description } : {}),
    arguments: (prompt.arguments ?? []).map((arg: any) => ({ name: arg.name, ...(arg.title ? { title: arg.title } : {}),
      ...(arg.description ? { description: arg.description } : {}), required: Boolean(arg.required) })),
    ...(Array.isArray(prompt.icons) && prompt.icons.length ? { icons: prompt.icons } : {})
  })) }));
}

/** tools/list without the tools this deployment does not offer (availableWhen); a call of one is refused. */
function listOfferedTools(server: McpServer): void {
  server.server.removeRequestHandler('tools/list');
  server.server.setRequestHandler('tools/list', () => ({ tools: tools.filter(offered).map((tool: any) => ({
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.annotations && Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}),
    ...(Array.isArray(tool.icons) && tool.icons.length ? { icons: tool.icons } : {}),
    ...(tool.outputSchema && Object.keys(tool.outputSchema).length ? { outputSchema: tool.outputSchema } : {})
  })) }));
}

export function createServer(): McpServer {
  const server = new McpServer(serverInfo, serverOptions);
  for (const tool of tools.filter(offered)) server.registerTool(tool.name, {
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: fromJsonSchema(tool.inputSchema),
    ...(tool.annotations && Object.keys(tool.annotations).length ? { annotations: tool.annotations } : {}),
    ...(Array.isArray(tool.icons) && tool.icons.length ? { icons: tool.icons } : {}),
    ...(tool.outputSchema && Object.keys(tool.outputSchema).length
      ? { outputSchema: fromJsonSchema(tool.outputSchema) } : {})
  }, async (args: unknown, ctx: ServerContext): Promise<any> => { const startedAt = process.hrtime.bigint(); return tracer.startActiveSpan(`mcp.tool.${tool.name}`, async span => {
    try {
      const result = await toolCallContext.run(kit.toolContext(ctx), () => invoke(tool, (args ?? {}) as Arguments));
      // A multi-round-trip answer (the handler asks the client for input) and a full result are returned as built;
      // the SDK checks a full result's structuredContent against the outputSchema and turns a mismatch into isError.
      if (isInputRequiredResult(result)) { toolCalls.inc({ tool: tool.name, status: 'input_required' }); return result; }
      if (kit.isToolResult(result)) { toolCalls.inc({ tool: tool.name, status: result.isError ? 'error' : 'success' }); return result; }
      toolCalls.inc({ tool: tool.name, status: 'success' });
      // A declared outputSchema describes the result itself, so the result is returned as-is. Without
      // one, the result may be an array or scalar, so it is wrapped to stay a JSON object.
      const declaredOutput = Boolean(tool.outputSchema && Object.keys(tool.outputSchema).length);
      // Text a tool's own code returned is the one text item as written, as if the code had built it.
      if (!declaredOutput && typeof result === 'string' && tool.bindingType === 'CUSTOM') {
        return { content: [{ type: 'text' as const, text: result }] };
      }
      const structured = declaredOutput ? (result as Record<string, unknown>) : { result };
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: structured };
    } catch (error) {
      toolCalls.inc({ tool: tool.name, status: 'error' });
      const rawMessage = error instanceof Error ? error.message : 'Tool invocation failed';
      const message = true ? 'Tool invocation failed' : rawMessage;
      logError('tool_call_failed', { tool: tool.name, message });
      return { isError: true, content: [{ type: 'text' as const, text: message }] };
    } finally {
      toolCallDuration.observe({ tool: tool.name }, Number(process.hrtime.bigint() - startedAt) / 1e9);
      span.end();
    }
  }); });
  // A tool this deployment does not offer is not listed; a call of it, whatever its arguments, gets the definition's
  // unavailableMessage as an isError result.
  for (const tool of tools.filter((item: any) => !offered(item))) server.registerTool(tool.name, {
    description: tool.description,
    inputSchema: fromJsonSchema({ type: 'object' })
  }, async (): Promise<any> => {
    toolCalls.inc({ tool: tool.name, status: 'unavailable' });
    return { isError: true, content: [{ type: 'text' as const, text: unavailable('tool', tool) }] };
  });
  if (tools.some((tool: any) => !offered(tool))) listOfferedTools(server);
  // A resource or template this deployment does not offer is not registered: it is not listed and not found.
  for (const resource of resources.filter(offered)) server.registerResource(resource.name, resource.uri, {
    description: resource.description,
    mimeType: resource.mimeType,
    ...displayFields(resource)
  }, async (uri: URL, ctx: ServerContext): Promise<any> => {
    if (resource.http) return { contents: [await readUpstreamResource(resource, uri.href, {})] };
    if (resource.custom) return readByCode(resource, uri.href, {}, ctx);
    if (resource.dataFile) return { contents: [dataFileContents(resource, uri.href)] };
    return { contents: [staticContents(resource, uri.href)] };
  });
  for (const resource of resourceTemplates.filter(offered)) server.registerResource(resource.name,
    new ResourceTemplate(resource.uriTemplate, { list: undefined, complete: templateCompletions(resource) }), {
    description: resource.description,
    mimeType: resource.mimeType,
    ...displayFields(resource)
  }, async (uri: URL, variables: Record<string, string | string[]>, ctx: ServerContext): Promise<any> => {
    if (resource.http) return { contents: [await readUpstreamResource(resource, uri.href, variables)] };
    if (resource.custom) {
      const decoded: Record<string, string | string[]> = {};
      for (const [name, raw] of Object.entries(variables))
        decoded[name] = Array.isArray(raw) ? raw.map(item => decodeVariable(name, item)) : decodeVariable(name, raw);
      return readByCode(resource, uri.href, decoded, ctx);
    }
    const text = String(resource.text ?? '').replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g,
      (_match: string, name: string) => String([variables[name]].flat().join(',')));
    return { contents: [staticContents({ ...resource, text }, uri.href)] };
  });
  for (const prompt of prompts) {
    if (!offered(prompt)) {
      // Not offered by this deployment: not listed, and prompts/get is refused with the definition's unavailableMessage.
      server.registerPrompt(prompt.name, { description: prompt.description }, async (): Promise<any> => {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, unavailable('prompt', prompt));
      });
      continue;
    }
    server.registerPrompt(prompt.name, {
      ...(prompt.title ? { title: prompt.title } : {}),
      description: prompt.description,
      ...(Array.isArray(prompt.icons) && prompt.icons.length ? { icons: prompt.icons } : {}),
      argsSchema: promptArgsSchema(prompt)
    }, async (rawArgs: unknown, ctx: ServerContext): Promise<any> => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (prompt.custom) return promptResultOf(await callHandler(prompt.custom.handler, args, kit.handlerContext(ctx)), prompt.description);
      const fill = (template: string) => template.replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g,
        (_match: string, name: string) => String(args[name] ?? ''));
      return { description: prompt.description, messages: (prompt.messages as any[]).map(message => staticMessage(message, fill)) };
    });
  }
  if (prompts.some((prompt: any) => !offered(prompt) || (prompt.arguments ?? []).some((arg: any) => arg.title)))
    listPromptsWithArgumentTitles(server);
  return server;
}
