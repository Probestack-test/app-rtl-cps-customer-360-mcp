// The code kit: what your handlers import from '../kit.js' (from src/custom/), or '../../kit.js' from a folder below it.
// Content helpers and full results, prompt messages, the deployment's settings, the bundled data files and change
// notices. The SDK's own multi-round-trip helpers (inputRequired, acceptedContent, inputResponse) are re-exported, so a
// handler can ask the client for input (elicitation or sampling) and return that result unchanged.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptedContent, inputRequired, inputResponse, ResourceNotFoundError } from '@modelcontextprotocol/server';
import type { LoggingLevel, ServerContext } from '@modelcontextprotocol/server';

export { acceptedContent, inputRequired, inputResponse };
export type { LoggingLevel, ServerContext };

// ------------------------------------------------------------------ content items

export type Annotations = { audience?: Array<'user' | 'assistant'>; priority?: number; lastModified?: string };
export type TextItem = { type: 'text'; text: string; annotations?: Annotations; _meta?: Record<string, unknown> };
export type ImageItem = { type: 'image'; data: string; mimeType: string; annotations?: Annotations; _meta?: Record<string, unknown> };
export type AudioItem = { type: 'audio'; data: string; mimeType: string; annotations?: Annotations; _meta?: Record<string, unknown> };
export type ResourceLinkItem = { type: 'resource_link'; uri: string; name: string; title?: string; description?: string;
  mimeType?: string; size?: number; annotations?: Annotations; _meta?: Record<string, unknown> };
export type EmbeddedResourceItem = { type: 'resource'; resource: { uri: string; mimeType?: string; text: string; _meta?: Record<string, unknown> }
  | { uri: string; mimeType?: string; blob: string; _meta?: Record<string, unknown> }; annotations?: Annotations; _meta?: Record<string, unknown> };
export type Content = TextItem | ImageItem | AudioItem | ResourceLinkItem | EmbeddedResourceItem;

/** Bytes as base64; text is taken as base64 already. */
function base64(data: Uint8Array | string): string {
  return typeof data === 'string' ? data : Buffer.from(data).toString('base64');
}

export function text(value: string, annotations?: Annotations): TextItem {
  return { type: 'text', text: String(value), ...(annotations ? { annotations } : {}) };
}

/** An image: bytes (a Buffer or Uint8Array), or base64 text. */
export function image(data: Uint8Array | string, mimeType: string, annotations?: Annotations): ImageItem {
  return { type: 'image', data: base64(data), mimeType, ...(annotations ? { annotations } : {}) };
}

/** An audio clip: bytes (a Buffer or Uint8Array), or base64 text. */
export function audio(data: Uint8Array | string, mimeType: string, annotations?: Annotations): AudioItem {
  return { type: 'audio', data: base64(data), mimeType, ...(annotations ? { annotations } : {}) };
}

/** A link to a resource the client may read: uri and name, and any of title, description, mimeType, size. */
export function resourceLink(link: Omit<ResourceLinkItem, 'type'>): ResourceLinkItem {
  return { type: 'resource_link', ...link };
}

/** A resource carried in the result itself: its text, or its blob (bytes or base64 text). */
export function embeddedResource(resource: { uri: string; mimeType?: string; text?: string; blob?: Uint8Array | string;
    _meta?: Record<string, unknown> }, annotations?: Annotations): EmbeddedResourceItem {
  const { text: body, blob, ...rest } = resource;
  if ((body === undefined) === (blob === undefined)) throw new Error('embeddedResource needs exactly one of text and blob');
  return { type: 'resource', resource: body !== undefined ? { ...rest, text: body } : { ...rest, blob: base64(blob as Uint8Array | string) },
    ...(annotations ? { annotations } : {}) };
}

// ------------------------------------------------------------------ full results

export type ToolResult = { content: Content[]; structuredContent?: Record<string, unknown>; isError?: boolean;
  _meta?: Record<string, unknown> };
const built = new WeakSet<object>();

/**
 * A full tools/call result, returned as built. Its structuredContent is checked against the tool's outputSchema. When
 * content is left out and structuredContent is given, one text item with the JSON of structuredContent is added, as
 * the protocol recommends for clients that do not read structured content.
 */
export function toolResult(result: { content?: Content[]; structuredContent?: Record<string, unknown>; isError?: boolean;
    _meta?: Record<string, unknown> }): ToolResult {
  const content = result.content ?? (result.structuredContent !== undefined ? [text(JSON.stringify(result.structuredContent))] : []);
  const value: ToolResult = { content, ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
    ...(result.isError ? { isError: true } : {}), ...(result._meta ? { _meta: result._meta } : {}) };
  built.add(value);
  return value;
}

/** A tool error the model can read and act on (isError: true), not a protocol error. */
export function toolError(message: string): ToolResult {
  return toolResult({ content: [text(message)], isError: true });
}

/** True for a value made by toolResult or toolError. */
export function isToolResult(value: unknown): value is ToolResult {
  return value !== null && typeof value === 'object' && built.has(value);
}

// ------------------------------------------------------------------ prompts

export type PromptMessage = { role: 'user' | 'assistant'; content: Content };
export type PromptResult = { description?: string; messages: PromptMessage[]; _meta?: Record<string, unknown> };

/** One prompt message: a content item, or text. */
export function message(role: 'user' | 'assistant', content: Content | string): PromptMessage {
  return { role, content: typeof content === 'string' ? text(content) : content };
}

export function promptResult(messages: Array<PromptMessage | string>, description?: string): PromptResult {
  return { ...(description !== undefined ? { description } : {}),
    messages: messages.map(item => typeof item === 'string' ? message('user', item) : item) };
}

// ------------------------------------------------------------------ handler context

/** The second argument of a tool handler. */
export type ToolContext = {
  /** Sends notifications/progress, only when the client asked for progress (its request carried a progressToken). */
  progress(done: number, total?: number, message?: string): Promise<void>;
  /** An MCP logging notification (notifications/message), sent when the client's chosen log level lets it through. */
  log(level: LoggingLevel, data: unknown, logger?: string): Promise<void>;
  /** Aborted when the client cancels the call. */
  signal: AbortSignal;
  /** Tells clients that subscribed to this resource that it changed. */
  notifyResourceUpdated(uri: string): void;
  /** The answers a client sent back after an inputRequired result (multi-round-trip elicitation or sampling). */
  inputResponses: Record<string, unknown> | undefined;
  /** The SDK's own request context, for anything not covered here. */
  sdk: ServerContext;
};
/** The last argument of a prompt or resource handler. */
export type HandlerContext = Omit<ToolContext, 'progress'>;

export function toolContext(ctx: ServerContext): ToolContext {
  const token = (ctx.mcpReq._meta as { progressToken?: string | number } | undefined)?.progressToken;
  return {
    async progress(done: number, total?: number, note?: string): Promise<void> {
      if (token === undefined) return;
      await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken: token, progress: done,
        ...(total !== undefined ? { total } : {}), ...(note !== undefined ? { message: note } : {}) } });
    },
    log: (level, data, logger) => ctx.mcpReq.log(level, data, logger),
    signal: ctx.mcpReq.signal,
    notifyResourceUpdated,
    inputResponses: ctx.mcpReq.inputResponses,
    sdk: ctx
  };
}

export function handlerContext(ctx: ServerContext): HandlerContext {
  const { progress: _progress, ...rest } = toolContext(ctx);
  return rest;
}

// ------------------------------------------------------------------ resources

/**
 * Ends a resource read with the protocol's "Resource not found" answer: what a resource handler (often a template's)
 * throws for a URI that names nothing it has. Unlike any other error it is never masked as "Resource read failed".
 */
export function resourceNotFound(uri: string): never {
  throw new ResourceNotFoundError(uri);
}

// ------------------------------------------------------------------ change notices

type ChangeSink = (uri: string) => void;
const changeSinks = new Set<ChangeSink>();

/** Tells clients that subscribed to the resource at this URI that it changed (notifications/resources/updated). */
export function notifyResourceUpdated(uri: string): void {
  for (const sink of [...changeSinks]) {
    try { sink(String(uri)); } catch { continue; /* one receiver failing never stops the others */ }
  }
}

/** Used by the server: receives every change notice; returns the function that stops it. */
export function onResourceUpdated(sink: ChangeSink): () => void {
  changeSinks.add(sink);
  return () => { changeSinks.delete(sink); };
}

// ------------------------------------------------------------------ settings

type Setting = { name: string; description?: string; default?: string; allowed: string[]; required: boolean; secret: boolean };
const settings: Setting[] = JSON.parse("[]");

/** The deployment's value of a declared setting (its environment variable), else its default. */
export function setting(name: string): string | undefined {
  const declared = settings.find(candidate => candidate.name === name);
  if (!declared) throw new Error(`No setting named ${name} is declared in the MCP definition`);
  const value = process.env[name];
  return value !== undefined && value !== '' ? value : declared.default;
}

/** Stops the server when a required setting is missing or a value is not allowed; never prints a secret value. */
export function checkSettings(): void {
  const problems: string[] = [];
  for (const declared of settings) {
    const value = process.env[declared.name];
    const given = value !== undefined && value !== '';
    if (declared.required && !given) problems.push(`${declared.name} is required${declared.description ? ` (${declared.description})` : ''}`);
    else if (given && declared.allowed.length > 0 && !declared.allowed.includes(value as string))
      problems.push(`${declared.name} must be one of ${declared.allowed.join(', ')}${declared.secret ? '' : `, not ${value}`}`);
  }
  if (problems.length > 0) {
    console.error(`The server cannot start: ${problems.join('; ')}. Set it in the environment (see .env.example).`);
    process.exit(1);
  }
}

// ------------------------------------------------------------------ data files

const dataFolder = resolve(fileURLToPath(new URL('../data/', import.meta.url)));

/** The file's place inside the data folder; anything that would leave the folder is refused. */
function dataPath(path: string): string {
  const refused = new Error(`Data file ${JSON.stringify(path)} is refused: give a relative path inside the data folder`);
  if (typeof path !== 'string' || path.trim() === '' || path.includes('\0') || isAbsolute(path) || /^[A-Za-z]:/.test(path)
      || path.split(/[\\/]/).includes('..')) throw refused;
  const target = resolve(dataFolder, path);
  const inside = (folder: string, candidate: string) => {
    const step = relative(folder, candidate);
    return step !== '' && !step.startsWith('..') && !isAbsolute(step) && !step.startsWith(sep);
  };
  if (!inside(dataFolder, target)) throw refused;
  let real: string;
  try { real = realpathSync(target); } catch { throw new Error(`Data file ${JSON.stringify(path)} does not exist`); }
  // a link inside the folder may not point outside it
  if (!inside(realpathSync(dataFolder), real)) throw refused;
  return real;
}

/** A bundled data file's bytes. */
export function readData(path: string): Buffer {
  return readFileSync(dataPath(path));
}

/** A bundled data file as UTF-8 text. */
export function readDataText(path: string): string {
  return readData(path).toString('utf8');
}

/** A bundled data file read as JSON. */
export function readDataJson<T = unknown>(path: string): T {
  return JSON.parse(readDataText(path)) as T;
}
