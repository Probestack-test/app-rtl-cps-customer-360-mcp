import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { prompts, resources, tools } from '../dist/catalog.js';
import { invokeToolForTest } from '../dist/server.js';
describe('generated MCP catalog module', () => {
  it('exposes a tools/resources/prompts catalog', () => {
    expect(Array.isArray(tools)).toBe(true);
    expect(Array.isArray(resources)).toBe(true);
    expect(Array.isArray(prompts)).toBe(true);
  });
  for (const name of []) it('invokes builtin tool ' + name, async () => {
    await invokeToolForTest(name, { name: 'ForgeSphere' });
  });
  afterAll(() => console.log('verified generated MCP catalog module'));
});

// An argument the caller leaves out is sent with the default its inputSchema declares; a value the caller
// sent (0, false and "" included) is sent as it is.
describe('generated input-schema defaults', () => {
  process.env.UPSTREAM_API_KEY ??= 'test-key';
  tools.push({ name: 'defaults_probe', bindingType: 'HTTP', inputSchema: { type: 'object', properties: {
      days: { type: 'integer', default: 7 }, flag: { type: 'boolean', default: true },
      unit: { type: 'string', default: 'metric' }, body: { type: 'object', default: { a: 1 } } } },
    http: { method: 'POST', path: '/defaults-probe', pathParams: [], query: [{ arg: 'days', name: 'days' },
      { arg: 'flag', name: 'flag' }], headers: [{ arg: 'unit', name: 'x-unit' }], bodyArg: 'body' } });
  afterEach(() => vi.unstubAllGlobals());
  const sent = async (args) => {
    const seen = [];
    vi.stubGlobal('fetch', async (url, init) => {
      seen.push({ url: new URL(String(url)), init });
      return new Response('{"ok":true}', { status: 200 });
    });
    await invokeToolForTest('defaults_probe', args);
    return seen.filter(one => one.url.pathname.endsWith('/defaults-probe')).at(-1);
  };
  it('fills in what the caller left out', async () => {
    const request = await sent({});
    expect(request.url.searchParams.get('days')).toBe('7');
    expect(request.url.searchParams.get('flag')).toBe('true');
    expect(request.init.headers['x-unit']).toBe('metric');
    expect(request.init.body).toBe('{"a":1}');
  });
  it('keeps what the caller sent', async () => {
    const request = await sent({ days: 0, flag: false, unit: '' });
    expect(request.url.searchParams.get('days')).toBe('0');
    expect(request.url.searchParams.get('flag')).toBe('false');
    expect(request.init.headers['x-unit']).toBe('');
  });
});
