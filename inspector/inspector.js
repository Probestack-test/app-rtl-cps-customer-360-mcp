/*
 * MCP Reference page of this server, in the look of the ForgeCatalog API Reference. It documents the server
 * from the description generated with it (_inspector/manifest.json, when the owner publishes it) and, after
 * "Connect & test", talks MCP Streamable HTTP to this server only (same origin) to run tools, read resources
 * and get prompts. No storage, no cookies set, no external requests. A pasted key stays in memory.
 */
'use strict';

(function () {
  const PROTOCOL_VERSION = '2025-06-18';
  const MAX_PAGES = 20;

  const body = document.body;
  const config = {
    base: body.dataset.base || './',
    mcpPath: body.dataset.mcpPath || '/mcp',
    auth: body.dataset.auth || 'none',
    authHeader: body.dataset.authHeader || '',
    serverId: body.dataset.serverId || 'mcp-server',
    serverName: body.dataset.serverName || 'MCP server',
    health: body.dataset.health || '',
    protocol: body.dataset.protocol || ''
  };
  const endpoint = new URL(config.base + config.mcpPath.replace(/^\/+/, ''), window.location.href).href;
  const manifestUrl = new URL(config.base + '_inspector/manifest.json', window.location.href).href;

  const GROUPS = [
    { id: 'read', title: 'Read tools', label: 'Read', text: 'Tools that only read data. They are safe to try.' },
    { id: 'change', title: 'Change tools', label: 'Change', text: 'Tools that create or change data.' },
    { id: 'delete', title: 'Delete or overwrite tools', label: 'Delete or overwrite', text: 'Tools that may delete or overwrite data. Try them with care.' }
  ];
  const VERB = { read: 'Read', change: 'Change', delete: 'Delete' };

  const state = {
    manifest: null,
    docsHidden: false,
    phase: 'idle',
    protocol: null,
    session: null,
    serverInfo: null,
    capabilities: {},
    instructions: '',
    connectedMs: 0,
    seq: 0,
    live: null,
    history: {},
    selected: {},
    resultHidden: {},
    runCount: {},
    sampleTab: {},
    agent: 'claude',
    query: '',
    collapsed: {},
    health: null
  };

  function byId(id) { return document.getElementById(id); }

  /** Builds an element; text is always set as text, never parsed as HTML. */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        const value = attrs[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'text') node.textContent = String(value);
        else if (key === 'className') node.className = value;
        else if (key.indexOf('on') === 0) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  const ICONS = {
    copy: ['M9 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
    download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
    file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
    shield: ['M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z', 'M9 12l2 2 4-4'],
    chevron: ['M9 6l6 6-6 6'],
    key: ['M14 10a4 4 0 1 0-3.5 4l1.5 1.5h2v2h2v2h3v-3l-5-5', 'M8.5 9.5h.01'],
    pulse: ['M3 12h4l3-8 4 16 3-8h4']
  };

  function icon(name, className) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (className) svg.setAttribute('class', className);
    (ICONS[name] || []).forEach(function (d) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function toast(text) {
    const box = byId('toast');
    box.textContent = text;
    box.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { box.classList.remove('show'); }, 1800);
  }

  function copyText(text, label) {
    function done() { toast((label || 'Text') + ' copied'); }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
    function fallback() {
      const area = el('textarea', { className: 'sr-only', readonly: true });
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Copy is not available here'); }
      document.body.removeChild(area);
    }
  }

  function copyButton(text, label, aria) {
    return el('button', { type: 'button', className: 'copy-button', 'aria-label': aria || 'Copy ' + label,
      onclick: function () { copyText(typeof text === 'function' ? text() : text, label); } }, [icon('copy'), 'Copy']);
  }

  function paragraphs(text) {
    return String(text || '').split(/\r?\n\s*\r?\n/).map(function (part) { return part.trim(); })
      .filter(Boolean).map(function (part) { return el('p', { text: part }); });
  }

  // ------------------------------------------------------------------ theme

  const themeQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let themeChosen = null;

  function applyTheme() {
    const theme = themeChosen || (themeQuery && themeQuery.matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', theme);
    const toggle = byId('theme-toggle');
    toggle.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    toggle.setAttribute('title', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }

  // ------------------------------------------------------------------ MCP client

  function RpcError(message, detail) {
    this.message = message;
    this.detail = detail || {};
  }

  /** How long the page waits for an answer (a tool may take a while), and for its description and health. */
  const ANSWER_TIME_LIMIT_MS = 300000;
  const PAGE_TIME_LIMIT_MS = 10000;
  const ANSWER_LATE = 'The server did not answer within 5 minutes.';

  /** A signal that ends a request after `ms`, where the browser offers one; without it the request is sent as before. */
  function timeLimit(ms) {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
  }

  function timedOut(error) {
    return !!error && (error.name === 'TimeoutError' || error.name === 'AbortError');
  }

  // ------------------------------------------------------------------ MCP Access

  /**
   * The server's address in ForgeSphere MCP Access, when its owner set it (MCP_ACCESS_ADDRESS); only an https address
   * with no character that would need escaping is shown.
   */
  function accessAddress() {
    const access = state.manifest && state.manifest.mcpAccess;
    const address = access && typeof access.address === 'string' ? access.address.trim() : '';
    return /^https:\/\/[A-Za-z0-9._~:\/?#@!$&()*+,;=%-]+$/.test(address) ? address : '';
  }

  /** Whether this server takes MCP calls only through MCP Access, as its description says. */
  function accessRequired() {
    const access = state.manifest && state.manifest.mcpAccess;
    return !!access && access.proof === 'required';
  }

  /** A config an MCP client takes to connect through MCP Access (Claude Code, Cursor and others read mcpServers). */
  function accessConfig(address) {
    const server = (state.manifest && state.manifest.server) || {};
    const name = typeof server.name === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(server.name) ? server.name : config.serverId;
    const servers = {};
    servers[name] = { type: 'http', url: address || '<MCP Access address of this server>' };
    return JSON.stringify({ mcpServers: servers }, null, 2);
  }

  /** What to do instead: the MCP Access address and a connect config, each with Copy. */
  function accessHelp() {
    const address = accessAddress();
    const setup = accessConfig(address);
    const parts = [el('p', { text: 'MCP Access checks who may use this server, applies its limits and approvals, and records '
      + 'every call. This page calls the server directly, so the server refuses it. Connect your MCP client to the '
      + 'server\'s MCP Access address instead.' })];
    if (address) {
      parts.push(el('div', { className: 'access-row' }, [el('span', { className: 'access-label', text: 'MCP Access address' }),
        el('code', { className: 'access-address', text: address }), copyButton(address, 'MCP Access address')]));
    } else {
      parts.push(el('p', { className: 'hint', text: 'Find the address in ForgeSphere: open this server and choose MCP Access. '
        + 'Its owner can set it as MCP_ACCESS_ADDRESS so this page shows it here.' }));
    }
    parts.push(el('div', { className: 'access-row' }, [el('span', { className: 'access-label', text: 'Connect config' }),
      copyButton(setup, 'connect config')]));
    parts.push(codeBlock(setup, true));
    return el('div', { className: 'access-help' }, parts);
  }

  function authHeaders() {
    const headers = {};
    const input = byId('auth-value');
    const secret = input ? input.value.trim() : '';
    if (!secret) return headers;
    if (config.auth === 'apikey' && config.authHeader) headers[config.authHeader] = secret;
    else if (config.auth === 'bearer') headers.Authorization = /^bearer\s/i.test(secret) ? secret : 'Bearer ' + secret;
    return headers;
  }

  /** Reads an SSE response until the answer to `id` arrives; other messages are returned as notices. */
  function readEventStream(response, id) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const notices = [];
    function handle(block) {
      const data = [];
      block.split(/\r?\n/).forEach(function (line) {
        if (line.indexOf('data:') === 0) data.push(line.slice(5).replace(/^ /, ''));
      });
      if (!data.length) return null;
      let message;
      try { message = JSON.parse(data.join('\n')); } catch (e) { return null; }
      if (message && message.id !== undefined && message.id === id && (message.result !== undefined || message.error !== undefined)) {
        return message;
      }
      notices.push(message);
      return null;
    }
    function pump() {
      return reader.read().then(function (chunk) {
        if (chunk.done) {
          const last = buffer.trim() ? handle(buffer) : null;
          return { message: last, notices: notices };
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop();
        for (let i = 0; i < parts.length; i++) {
          const found = handle(parts[i]);
          if (found) {
            reader.cancel().catch(function () {});
            return { message: found, notices: notices };
          }
        }
        return pump();
      });
    }
    return pump();
  }

  /** Sends one JSON-RPC message; resolves to { request, response, status, ms, notices }. */
  function send(message) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (state.protocol) headers['MCP-Protocol-Version'] = state.protocol;
    if (state.session) headers['Mcp-Session-Id'] = state.session;
    const extra = authHeaders();
    Object.keys(extra).forEach(function (name) { headers[name] = extra[name]; });
    const started = performance.now();
    const outcome = { request: message, response: null, status: 0, ms: 0, notices: [] };
    return fetch(endpoint, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(message),
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: timeLimit(ANSWER_TIME_LIMIT_MS)
    }).catch(function (error) {
      if (timedOut(error)) throw new RpcError(ANSWER_LATE, { kind: 'network', reason: String(error.message || error) });
      throw new RpcError('The server could not be reached.', { kind: 'network', reason: String(error && error.message || error) });
    }).then(function (response) {
      outcome.status = response.status;
      const session = response.headers.get('mcp-session-id');
      if (session) state.session = session;
      const type = (response.headers.get('content-type') || '').toLowerCase();
      if (response.status === 202 || response.status === 204) return null;
      if (type.indexOf('text/event-stream') >= 0 && response.body) {
        return readEventStream(response, message.id).then(function (read) {
          outcome.notices = read.notices;
          return read.message;
        });
      }
      return response.text().then(function (text) {
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch (e) { parsed = null; }
        if (parsed && parsed.jsonrpc) return parsed;
        if (response.status === 403 && parsed && parsed.error === 'mcp_access_required') {
          throw new RpcError('This server takes MCP calls only through ForgeSphere MCP Access (HTTP 403).',
            { kind: 'mcp-access', status: response.status, body: text.slice(0, 2000) });
        }
        if (!response.ok) throw new RpcError(httpProblem(response.status), { kind: 'http', status: response.status, body: text.slice(0, 2000) });
        return parsed;
      });
    }).then(function (answer) {
      outcome.response = answer;
      outcome.ms = Math.round(performance.now() - started);
      return outcome;
    }, function (error) {
      outcome.ms = Math.round(performance.now() - started);
      if (error instanceof RpcError) {
        error.outcome = outcome;
        throw error;
      }
      const wrapped = new RpcError(timedOut(error) ? ANSWER_LATE : 'The answer could not be read.',
        { kind: 'read', reason: String(error && error.message || error) });
      wrapped.outcome = outcome;
      throw wrapped;
    });
  }

  function httpProblem(status) {
    if (status === 401) return config.auth === 'none'
      ? 'The server asked for credentials (HTTP 401).'
      : 'The server did not accept the ' + authName() + ' (HTTP 401).';
    if (status === 403) return 'The server refused this page (HTTP 403). Its host or origin allow-list may not include this address.';
    if (status === 404) return 'There is no MCP endpoint at this address (HTTP 404).';
    if (status === 405) return 'The endpoint does not accept this request (HTTP 405).';
    if (status === 413) return 'The request is larger than the server accepts (HTTP 413).';
    if (status >= 500) return 'The server failed while answering (HTTP ' + status + ').';
    return 'The server answered HTTP ' + status + '.';
  }

  function request(method, params) {
    state.seq += 1;
    const message = { jsonrpc: '2.0', id: state.seq, method: method };
    if (params !== undefined) message.params = params;
    return send(message).then(function (outcome) {
      const answer = outcome.response;
      if (!answer) throw Object.assign(new RpcError('The server sent no answer.', { kind: 'empty' }), { outcome: outcome });
      if (answer.error) {
        const failure = new RpcError(answer.error.message || 'The server returned an error.', {
          kind: 'rpc', code: answer.error.code, data: answer.error.data
        });
        failure.outcome = outcome;
        throw failure;
      }
      return outcome;
    });
  }

  function notify(method, params) {
    const message = { jsonrpc: '2.0', method: method };
    if (params !== undefined) message.params = params;
    return send(message);
  }

  function listAll(method, key) {
    let items = [];
    function page(cursor, count) {
      return request(method, cursor ? { cursor: cursor } : {}).then(function (outcome) {
        const result = outcome.response.result || {};
        items = items.concat(Array.isArray(result[key]) ? result[key] : []);
        if (result.nextCursor && count < MAX_PAGES) return page(result.nextCursor, count + 1);
        return items;
      });
    }
    return page(null, 1);
  }

  // ------------------------------------------------------------------ connection

  function authName() {
    return config.auth === 'apikey' ? 'key' : config.auth === 'bearer' ? 'token' : 'credentials';
  }

  function openConnect() {
    const dialog = byId('connect-dialog');
    showConnectError(null);
    showAccessNote();
    byId('disconnect').hidden = state.phase !== 'connected';
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    (config.auth === 'none' ? byId('connect') : byId('auth-value')).focus();
  }

  function closeConnect() {
    const dialog = byId('connect-dialog');
    if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }

  function showConnectError(error) {
    const box = byId('connect-error');
    clear(box);
    if (!error) { box.hidden = true; return; }
    box.appendChild(el('strong', { text: 'Could not connect. ' }));
    box.appendChild(document.createTextNode(error.message));
    if (error.detail && error.detail.kind === 'rpc') box.appendChild(el('div', { className: 'hint', text: 'JSON-RPC error ' + error.detail.code }));
    if (error.detail && error.detail.kind === 'mcp-access') box.appendChild(accessHelp());
    box.hidden = false;
  }

  /** Before anyone connects: a server that takes calls only through MCP Access says so, with what to use instead. */
  function showAccessNote() {
    const note = byId('connect-access');
    if (!note) return;
    clear(note);
    note.hidden = !accessRequired();
    if (note.hidden) return;
    note.appendChild(el('strong', { text: 'Calls only through MCP Access. ' }));
    note.appendChild(document.createTextNode('This server refuses calls that do not come through ForgeSphere MCP Access, '
      + 'so Connect here is refused unless its owner allows direct access.'));
    note.appendChild(accessHelp());
  }

  function setPhase(phase) {
    state.phase = phase;
    const button = byId('connect');
    button.disabled = phase === 'connecting';
    button.textContent = phase === 'connecting' ? 'Connecting…' : phase === 'connected' ? 'Reconnect' : 'Connect';
    byId('connect-open').textContent = phase === 'connected' ? 'Reconnect' : 'Connect & test';
    const pill = byId('live-pill');
    pill.hidden = phase !== 'connected';
    if (phase === 'connected') {
      const model = buildModel();
      const liveTools = model.tools.filter(function (tool) { return tool.live; }).length;
      byId('live-text').textContent = 'Connected · ' + liveTools + (liveTools === 1 ? ' tool live' : ' tools live');
    }
  }

  function connect() {
    if (config.auth !== 'none' && !byId('auth-value').value.trim()) {
      showConnectError(new RpcError('Paste the ' + authName() + ' this server expects first.'));
      byId('auth-value').focus();
      return;
    }
    state.protocol = null;
    state.session = null;
    showConnectError(null);
    setPhase('connecting');
    const started = performance.now();
    request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'forgecatalog-mcp-reference', title: 'ForgeCatalog MCP Reference', version: '2.0.0' }
    }).then(function (outcome) {
      const result = outcome.response.result || {};
      state.protocol = result.protocolVersion || PROTOCOL_VERSION;
      state.serverInfo = result.serverInfo || {};
      state.capabilities = result.capabilities || {};
      state.instructions = result.instructions || '';
      return notify('notifications/initialized');
    }).then(function () {
      const caps = state.capabilities;
      return Promise.all([
        caps.tools ? listAll('tools/list', 'tools') : Promise.resolve([]),
        caps.resources ? listAll('resources/list', 'resources').catch(function () { return []; }) : Promise.resolve([]),
        caps.resources ? listAll('resources/templates/list', 'resourceTemplates').catch(function () { return []; }) : Promise.resolve([]),
        caps.prompts ? listAll('prompts/list', 'prompts').catch(function () { return []; }) : Promise.resolve([])
      ]);
    }).then(function (lists) {
      state.live = { tools: lists[0], resources: lists[1], templates: lists[2], prompts: lists[3] };
      state.connectedMs = Math.round(performance.now() - started);
      setPhase('connected');
      closeConnect();
      toast('Connected');
      renderNav();
      renderRoute(true);
    }).catch(function (error) {
      setPhase('error');
      showConnectError(error);
      if (error.detail && error.detail.status === 401 && config.auth !== 'none') byId('auth-value').focus();
    });
  }

  function disconnect() {
    state.phase = 'idle';
    state.protocol = null;
    state.session = null;
    state.live = null;
    state.serverInfo = null;
    state.instructions = '';
    state.history = {};
    state.selected = {};
    byId('auth-value').value = '';
    setPhase('idle');
    closeConnect();
    toast('Disconnected');
    renderNav();
    renderRoute(true);
  }

  // ------------------------------------------------------------------ the server's description

  function effectOf(tool) {
    const hints = tool.annotations || {};
    if (hints.readOnlyHint === true) return 'read';
    if (hints.destructiveHint === true) return 'delete';
    return 'change';
  }

  /** What the page documents: the published description, checked against the live lists once connected. */
  function buildModel() {
    const docs = state.manifest || {};
    const live = state.live;
    function merge(documented, liveItems, key) {
      documented = Array.isArray(documented) ? documented : [];
      if (!live) return documented.map(function (item) { return { item: item, documented: true, live: false }; });
      const liveKeys = {};
      liveItems.forEach(function (item) { liveKeys[item[key]] = item; });
      const out = documented.map(function (item) {
        return { item: liveKeys[item[key]] ? Object.assign({}, item, pick(liveKeys[item[key]])) : item, documented: true, live: !!liveKeys[item[key]] };
      });
      const known = {};
      documented.forEach(function (item) { known[item[key]] = true; });
      liveItems.forEach(function (item) { if (!known[item[key]]) out.push({ item: item, documented: false, live: true }); });
      return out;
    }
    /** The live entry may carry a title the description lacks; the documented schema stays. */
    function pick(item) { return item.title ? { title: item.title } : {}; }
    function flatten(entries) {
      return entries.map(function (entry) {
        return Object.assign({}, entry.item, { documented: entry.documented, live: entry.live });
      });
    }
    return {
      tools: flatten(merge(docs.tools, live ? live.tools : [], 'name')),
      resources: flatten(merge(docs.resources, live ? live.resources : [], 'uri')),
      templates: flatten(merge(docs.resourceTemplates, live ? live.templates : [], 'uriTemplate')),
      prompts: flatten(merge(docs.prompts, live ? live.prompts : [], 'name'))
    };
  }

  function serverTitle() {
    const server = (state.manifest && state.manifest.server) || {};
    return (state.serverInfo && state.serverInfo.title) || server.title || config.serverName;
  }

  function serverVersion() {
    const server = (state.manifest && state.manifest.server) || {};
    return (state.serverInfo && state.serverInfo.version) || server.version || '';
  }

  function healthPath() {
    const fromDocs = state.manifest && state.manifest.health;
    return fromDocs || config.health || '';
  }

  // ------------------------------------------------------------------ routes

  function route() {
    const hash = window.location.hash.replace(/^#\/?/, '');
    if (!hash) return { kind: 'overview' };
    const slash = hash.indexOf('/');
    const kind = slash < 0 ? hash : hash.slice(0, slash);
    const id = slash < 0 ? '' : decodeURIComponent(hash.slice(slash + 1));
    if (kind === 'agents') return { kind: 'agents' };
    if (['tools', 'resources', 'templates', 'prompts'].indexOf(kind) >= 0 && id) return { kind: kind, id: id };
    return { kind: 'overview' };
  }

  function go(hash) {
    if (window.location.hash === hash) renderRoute(false);
    else window.location.hash = hash;
  }

  function hashOf(kind, id) { return '#/' + kind + (id === undefined ? '' : '/' + encodeURIComponent(id)); }

  // ------------------------------------------------------------------ navigation

  function matches(texts) {
    const query = state.query.trim().toLowerCase();
    if (!query) return true;
    return texts.some(function (text) { return text && String(text).toLowerCase().indexOf(query) >= 0; });
  }

  function navItem(label, hash, verb, extraClass, current) {
    return el('button', {
      type: 'button', className: 'nav-item' + (extraClass ? ' ' + extraClass : ''),
      'aria-current': current ? 'page' : null, 'data-hash': hash,
      onclick: function () { go(hash); }
    }, [el('span', { className: 'label', text: label }), verb]);
  }

  function navGroup(id, title, count, children) {
    const searching = !!state.query.trim();
    const open = searching || !state.collapsed[id];
    const list = el('div', { className: 'nav-children', id: 'nav-' + id, hidden: !open });
    children.forEach(function (child) { list.appendChild(child); });
    const toggle = el('button', {
      type: 'button', className: 'nav-group-toggle', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': 'nav-' + id,
      onclick: function () {
        state.collapsed[id] = !state.collapsed[id];
        renderNav();
      }
    }, [chevron(), el('span', { text: title }), el('span', { className: 'count', text: String(count) })]);
    return el('div', { className: 'nav-group' }, [toggle, list]);
  }

  function chevron() {
    const svg = icon('chevron', 'chev');
    return svg;
  }

  function renderNav() {
    const nav = byId('nav');
    clear(nav);
    const current = route();
    const model = buildModel();
    const connected = state.phase === 'connected';
    const searching = !!state.query.trim();

    if (!searching || matches([serverTitle(), 'overview'])) {
      nav.appendChild(navItem(serverTitle(), '#/', null, null, current.kind === 'overview'));
    }

    const toolChildren = [];
    let toolCount = 0;
    GROUPS.forEach(function (group) {
      const tools = model.tools.filter(function (tool) {
        return effectOf(tool) === group.id && matches([tool.name, tool.title, tool.description]);
      });
      if (!tools.length) return;
      toolChildren.push(el('div', { className: 'nav-sub', text: group.label }));
      tools.forEach(function (tool) {
        toolCount += 1;
        const notLive = connected && tool.documented && !tool.live;
        toolChildren.push(navItem(tool.name, hashOf('tools', tool.name),
          el('span', { className: 'verb ' + (notLive ? 'muted' : group.id), text: notLive ? 'not live' : VERB[group.id] }),
          notLive ? 'not-live' : null, current.kind === 'tools' && current.id === tool.name));
      });
    });
    if (!toolChildren.length) {
      toolChildren.push(el('div', { className: 'nav-empty', text: searching ? 'No tool matches'
        : state.docsHidden && !connected ? 'Connect to see the tools' : 'No tools' }));
    }
    nav.appendChild(navGroup('tools', 'Tools', toolCount, toolChildren));

    const resourceChildren = [];
    model.resources.forEach(function (resource) {
      if (!matches([resource.name, resource.title, resource.uri, resource.description])) return;
      resourceChildren.push(navItem(resource.title || resource.name || resource.uri, hashOf('resources', resource.uri),
        el('span', { className: 'verb neutral', text: 'read' }), connected && resource.documented && !resource.live ? 'not-live' : null,
        current.kind === 'resources' && current.id === resource.uri));
    });
    model.templates.forEach(function (template) {
      if (!matches([template.name, template.title, template.uriTemplate, template.description])) return;
      resourceChildren.push(navItem(template.title || template.name || template.uriTemplate, hashOf('templates', template.uriTemplate),
        el('span', { className: 'verb neutral', text: 'tmpl' }), connected && template.documented && !template.live ? 'not-live' : null,
        current.kind === 'templates' && current.id === template.uriTemplate));
    });
    if (resourceChildren.length || (!searching && model.resources.length + model.templates.length)) {
      nav.appendChild(navGroup('resources', 'Resources', resourceChildren.length, resourceChildren));
    }

    const promptChildren = [];
    model.prompts.forEach(function (prompt) {
      if (!matches([prompt.name, prompt.title, prompt.description])) return;
      promptChildren.push(navItem(prompt.title || prompt.name, hashOf('prompts', prompt.name),
        el('span', { className: 'verb neutral', text: 'get' }), connected && prompt.documented && !prompt.live ? 'not-live' : null,
        current.kind === 'prompts' && current.id === prompt.name));
    });
    if (promptChildren.length) nav.appendChild(navGroup('prompts', 'Prompts', promptChildren.length, promptChildren));

    if (!searching || matches(['use it in your agent', 'claude', 'codex', 'cursor', 'vs code', 'agent'])) {
      nav.appendChild(navItem('Use it in your agent', '#/agents', null, null, current.kind === 'agents'));
    }
  }

  // ------------------------------------------------------------------ JSON samples

  function mainType(schema) {
    let type = schema.type;
    if (Array.isArray(type)) type = type.filter(function (value) { return value !== 'null'; })[0];
    if (!type && schema.properties) type = 'object';
    if (!type && schema.items) type = 'array';
    return type || 'any';
  }

  function has(object, key) { return object && Object.prototype.hasOwnProperty.call(object, key); }

  function exampleValue(schema, depth) {
    schema = schema || {};
    if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
    if (has(schema, 'example')) return schema.example;
    if (has(schema, 'default')) return schema.default;
    if (has(schema, 'const')) return schema.const;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
    const type = mainType(schema);
    const low = typeof schema.minimum === 'number' ? schema.minimum : null;
    const high = typeof schema.maximum === 'number' ? schema.maximum : null;
    if (type === 'integer') return low !== null && high !== null ? Math.round((low + high) / 2) : low !== null ? low : high !== null ? Math.min(high, 1) : 1;
    if (type === 'number') return low !== null && high !== null ? (low + high) / 2 : low !== null ? low : high !== null ? Math.min(high, 0) : 0;
    if (type === 'boolean') return true;
    if (type === 'array') return depth < 3 && schema.items ? [exampleValue(schema.items, depth + 1)] : [];
    if (type === 'object') return depth < 3 ? exampleObject(schema, depth + 1, false) : {};
    if (type === 'string') {
      const formats = { date: '2026-01-31', 'date-time': '2026-01-31T09:00:00Z', time: '09:00:00', email: 'user@example.com',
        uuid: '00000000-0000-4000-8000-000000000000', uri: 'urn:example:item', 'uri-reference': '/items/1', ipv4: '192.0.2.1' };
      return formats[schema.format] || 'string';
    }
    return null;
  }

  /** The arguments of a sample call: the required ones and those with an example; a few others when there are none. */
  function exampleObject(schema, depth, sample) {
    const properties = (schema && schema.properties) || {};
    const required = Array.isArray(schema && schema.required) ? schema.required : [];
    const names = Object.keys(properties);
    let chosen = names.filter(function (name) {
      const property = properties[name] || {};
      return required.indexOf(name) >= 0 || has(property, 'example') || (Array.isArray(property.examples) && property.examples.length);
    });
    if (!chosen.length) chosen = sample ? names.slice(0, 2) : names.slice(0, 3);
    const out = {};
    chosen.forEach(function (name) { out[name] = exampleValue(properties[name], depth); });
    return out;
  }

  /** Pretty JSON as text nodes and spans (never parsed as HTML). */
  function highlighted(text) {
    const fragment = document.createDocumentFragment();
    const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
      if (match[1]) {
        fragment.appendChild(el('span', { className: match[2] ? 'k' : 's', text: match[1] }));
        if (match[2]) fragment.appendChild(document.createTextNode(match[2]));
      } else if (match[3]) fragment.appendChild(el('span', { className: 'lit', text: match[3] }));
      else fragment.appendChild(el('span', { className: 'num', text: match[4] }));
      last = pattern.lastIndex;
    }
    if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
    return fragment;
  }

  function codeView(text, json) {
    const pre = el('pre', { className: 'code', tabindex: '0' });
    if (json) pre.appendChild(highlighted(text));
    else pre.textContent = text;
    return pre;
  }

  function curlFor(message) {
    const lines = ['curl -X POST \'' + endpoint + '\' \\',
      '  -H \'Content-Type: application/json\' \\',
      '  -H \'Accept: application/json, text/event-stream\' \\'];
    if (config.auth === 'apikey') lines.push('  -H "' + config.authHeader + ': $MCP_API_KEY" \\');
    if (config.auth === 'bearer') lines.push('  -H "Authorization: Bearer $MCP_TOKEN" \\');
    lines.push('  -d \'' + JSON.stringify(message).replace(/'/g, '\'\\\'\'') + '\'');
    return lines.join('\n');
  }

  /** The request sample card: JSON-RPC or curl, with Copy. */
  function sampleCard(key, method, label, message) {
    let current = state.sampleTab[key] || 'json';
    const pretty = JSON.stringify(message, null, 2);
    const holder = el('div');
    function show() {
      clear(holder);
      holder.appendChild(current === 'json' ? codeView(pretty, true) : codeView(curlFor(message), false));
      if (current === 'curl') holder.appendChild(el('p', { className: 'hint code-note', text: 'A server that keeps sessions answers initialize first and expects its Mcp-Session-Id header; agents and this page do that for you.' }));
    }
    const tabs = tabList('Sample format', [{ id: 'json', text: 'JSON-RPC' }, { id: 'curl', text: 'curl' }], current, function (id) {
      current = id;
      state.sampleTab[key] = id;
      show();
    });
    show();
    return el('section', { className: 'card', 'aria-label': 'Request sample' }, [
      el('div', { className: 'card-head sample-head' }, [
        el('span', { className: 'sample-title' }, [el('span', { className: 'verb read', text: 'POST' }), el('span', { className: 'mono', text: method + (label ? '  ' + label : '') })]),
        tabs,
        el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the request sample',
          onclick: function () { copyText(current === 'json' ? pretty : curlFor(message), 'Sample'); } }, [icon('copy')])
      ]),
      holder
    ]);
  }

  function responseCard(value) {
    const pretty = JSON.stringify(value, null, 2);
    return el('section', { className: 'card', 'aria-label': 'Response sample' }, [
      el('div', { className: 'card-head' }, [el('span', { className: 'grow', text: 'Response sample' }),
        el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the response sample',
          onclick: function () { copyText(pretty, 'Sample'); } }, [icon('copy')])]),
      codeView(pretty, true)
    ]);
  }

  /** A tablist with arrow-key movement, as the ARIA pattern asks. */
  function tabList(label, items, selected, onSelect) {
    const list = el('div', { className: 'tabs', role: 'tablist', 'aria-label': label });
    function select(id, focus) {
      Array.prototype.forEach.call(list.children, function (tab) {
        const on = tab.getAttribute('data-id') === id;
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.tabIndex = on ? 0 : -1;
        if (on && focus) tab.focus();
      });
      onSelect(id);
    }
    items.forEach(function (item) {
      list.appendChild(el('button', { type: 'button', role: 'tab', 'data-id': item.id, id: item.tabId || null,
        'aria-selected': item.id === selected ? 'true' : 'false', tabindex: item.id === selected ? '0' : '-1',
        text: item.text, onclick: function () { select(item.id, false); } }));
    });
    list.addEventListener('keydown', function (event) {
      const tabs = Array.prototype.slice.call(list.children);
      const index = tabs.indexOf(document.activeElement);
      if (index < 0) return;
      const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
      if (next === null) return;
      event.preventDefault();
      select(tabs[(next + tabs.length) % tabs.length].getAttribute('data-id'), true);
    });
    return list;
  }

  // ------------------------------------------------------------------ schema documentation

  function typeLabel(schema) {
    if (Array.isArray(schema.type)) return schema.type.join(' or ');
    const type = mainType(schema);
    if (type === 'array') {
      const item = schema.items ? typeLabel(schema.items) : 'any';
      return 'array of ' + item + (/s$/.test(item) ? '' : 's');
    }
    if (type === 'any' && Array.isArray(schema.enum)) return 'enum';
    return type === 'any' ? 'any' : type;
  }

  function rangeText(schema) {
    const parts = [];
    const low = has(schema, 'minimum') ? schema.minimum : has(schema, 'exclusiveMinimum') && typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum : null;
    const high = has(schema, 'maximum') ? schema.maximum : has(schema, 'exclusiveMaximum') && typeof schema.exclusiveMaximum === 'number' ? schema.exclusiveMaximum : null;
    if (low !== null && high !== null) parts.push('[ ' + low + ' .. ' + high + ' ]');
    else if (low !== null) parts.push('>= ' + low);
    else if (high !== null) parts.push('<= ' + high);
    if (has(schema, 'minLength') || has(schema, 'maxLength')) parts.push((has(schema, 'minLength') ? schema.minLength : 0) + ' .. ' + (has(schema, 'maxLength') ? schema.maxLength : '∞') + ' characters');
    if (has(schema, 'minItems') || has(schema, 'maxItems')) parts.push((has(schema, 'minItems') ? schema.minItems : 0) + ' .. ' + (has(schema, 'maxItems') ? schema.maxItems : '∞') + ' items');
    return parts.join(', ');
  }

  function chip(value) {
    return el('span', { className: 'code-chip', text: typeof value === 'string' ? value : JSON.stringify(value) });
  }

  function paramsList(schema, depth) {
    const properties = (schema && schema.properties) || {};
    const required = Array.isArray(schema && schema.required) ? schema.required : [];
    const names = Object.keys(properties);
    names.sort(function (a, b) { return (required.indexOf(b) >= 0) - (required.indexOf(a) >= 0); });
    const list = el('div', { className: 'params' });
    names.forEach(function (name) {
      const property = properties[name] || {};
      const head = el('div', { className: 'param-head' }, [
        el('span', { className: 'param-name', text: name }),
        el('span', { className: 'param-type', text: typeLabel(property) + (property.format ? ', (' + property.format + ')' : '')
          + (rangeText(property) ? ', ' + rangeText(property) : '') }),
        required.indexOf(name) >= 0 ? el('span', { className: 'param-required', text: 'required' }) : null
      ]);
      const row = el('div', { className: 'param' }, [head]);
      if (property.title && property.title !== name) row.appendChild(el('p', { className: 'muted', text: property.title }));
      if (property.description) row.appendChild(el('p', { text: property.description }));
      if (Array.isArray(property.enum)) {
        row.appendChild(el('div', { className: 'param-line' }, [el('span', { text: 'Allowed values:' })].concat(property.enum.slice(0, 30).map(chip))));
      }
      if (has(property, 'default')) row.appendChild(el('div', { className: 'param-line' }, [el('span', { text: 'Default:' }), chip(property.default)]));
      const example = Array.isArray(property.examples) && property.examples.length ? property.examples[0] : has(property, 'example') ? property.example : undefined;
      if (example !== undefined) row.appendChild(el('div', { className: 'param-line' }, [el('span', { text: 'Example:' }), chip(example)]));
      if (property.pattern) row.appendChild(el('div', { className: 'param-line' }, [el('span', { text: 'Pattern:' }), chip(property.pattern)]));
      const nested = mainType(property) === 'object' ? property : mainType(property) === 'array' && property.items && mainType(property.items) === 'object' ? property.items : null;
      if (nested && nested.properties && Object.keys(nested.properties).length && depth < 4) {
        row.appendChild(el('div', { className: 'param-children' }, [paramsList(nested, depth + 1)]));
      }
      list.appendChild(row);
    });
    return list;
  }

  function hasProperties(schema) {
    return !!(schema && schema.properties && Object.keys(schema.properties).length);
  }

  // ------------------------------------------------------------------ pages

  function renderRoute(keepScroll) {
    const content = byId('content');
    clear(content);
    const current = route();
    const model = buildModel();
    let found = null;
    if (current.kind === 'tools') found = model.tools.filter(function (tool) { return tool.name === current.id; })[0];
    if (current.kind === 'resources') found = model.resources.filter(function (item) { return item.uri === current.id; })[0];
    if (current.kind === 'templates') found = model.templates.filter(function (item) { return item.uriTemplate === current.id; })[0];
    if (current.kind === 'prompts') found = model.prompts.filter(function (item) { return item.name === current.id; })[0];
    if (current.kind === 'tools' && found) toolPage(content, found);
    else if (current.kind === 'resources' && found) resourcePage(content, found);
    else if (current.kind === 'templates' && found) templatePage(content, found);
    else if (current.kind === 'prompts' && found) promptPage(content, found);
    else if (current.kind === 'agents') agentsPage(content);
    else if (current.kind !== 'overview') missingPage(content, current);
    else overviewPage(content, model);
    const title = current.kind === 'overview' ? serverTitle() : current.kind === 'agents' ? 'Use it in your agent' : current.id;
    document.title = (title === serverTitle() ? '' : title + ' · ') + serverTitle() + ' | MCP Reference';
    renderNav();
    if (!keepScroll) {
      window.scrollTo(0, 0);
      content.focus({ preventScroll: true });
    }
  }

  /** Two columns; `result`, when given, sits under the documentation (and under the right column on narrow screens). */
  function section(alt, left, right, label, result) {
    return el('section', { className: 'section' + (alt ? ' alt' : ''), 'aria-label': label || null }, [
      el('div', { className: 'columns' + (result ? ' has-result' : '') }, [el('div', { className: 'col' }, left),
        el('div', { className: 'col col-right' }, right), result || null])
    ]);
  }

  function titleRow(level, text, copy) {
    return el('div', { className: 'title-row' }, [el(level, { text: text }), copy]);
  }

  function authBox() {
    let rows;
    if (config.auth === 'apikey') {
      rows = [el('div', { className: 'name-line' }, [el('strong', { text: 'API key' }), el('span', { text: 'in the header' }), chip(config.authHeader)]),
        el('p', { className: 'hint', text: 'Ask the owner of this server for a key. Agents read it from MCP_API_KEY.' })];
    } else if (config.auth === 'bearer') {
      rows = [el('div', { className: 'name-line' }, [el('strong', { text: 'OAuth 2' }), el('span', { text: 'bearer token in' }), chip('Authorization')]),
        el('p', { className: 'hint', text: 'Agents sign in through the server\'s OAuth flow; paste a token here to test.' })];
    } else {
      rows = [el('strong', { text: 'None' }), el('p', { className: 'hint', text: 'Anyone who can reach this address can call the server.' })];
    }
    return el('div', { className: 'box' }, [el('div', { className: 'box-head' }, [icon('shield'), 'Sign-in']),
      el('div', { className: 'box-body stack' }, rows)]);
  }

  function overviewPage(content, model) {
    const docs = state.manifest || {};
    const server = docs.server || {};
    const version = serverVersion();
    const left = [
      titleRow('h1', serverTitle() + (version ? ' (' + version + ')' : ''), copyButton(endpoint, 'Endpoint', 'Copy the MCP endpoint'))
    ];
    const prose = el('div', { className: 'prose' }, paragraphs(server.description));
    if (state.docsHidden && !state.live) {
      prose.appendChild(el('p', { className: 'muted', text: 'The owner of this server keeps its reference private. Connect to see its tools, resources and prompts.' }));
    } else if (!server.description) {
      prose.appendChild(el('p', { text: 'An MCP server that agents call over Streamable HTTP. Its tools, resources and prompts are listed below; connect to try them.' }));
    }
    left.push(prose);
    const instructions = state.instructions || server.instructions;
    if (instructions) {
      left.push(el('div', { className: 'box' }, [el('div', { className: 'box-head' }, ['Instructions for agents']),
        el('div', { className: 'box-body stack prose' }, paragraphs(instructions))]));
    }
    left.push(authBox());
    left.push(el('div', { className: 'actions' }, [
      el('button', { type: 'button', className: 'button primary', text: state.phase === 'connected' ? 'Reconnect' : 'Connect & test', onclick: openConnect }),
      el('button', { type: 'button', className: 'button', text: 'Use it in your agent', onclick: function () { go('#/agents'); } })
    ]));

    const right = [];
    if (!state.docsHidden) {
      right.push(el('section', { className: 'card' }, [
        el('div', { className: 'card-head', text: 'Download MCP description' }),
        el('div', { className: 'card-row' }, [icon('file', 'row-icon'),
          el('span', { className: 'grow' }, [el('span', { className: 'key', text: 'Download MCP description' })]),
          el('a', { className: 'card-action', href: manifestUrl, download: config.serverId + '-mcp.json', 'aria-label': 'Download the MCP description' }, [icon('download')])])
      ]));
    }
    const mcp = docs.mcp || {};
    right.push(el('section', { className: 'card' }, [
      el('div', { className: 'card-head', text: 'Endpoint' }),
      el('div', { className: 'card-row' }, [el('span', { className: 'grow' }, [el('span', { className: 'key', text: 'Streamable HTTP' }),
        el('span', { className: 'value mono', text: endpoint })]),
        el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the MCP endpoint', onclick: function () { copyText(endpoint, 'Endpoint'); } }, [icon('copy')])]),
      el('div', { className: 'card-row' }, [el('span', { className: 'grow' }, [el('span', { className: 'key', text: 'Protocol version' }),
        el('span', { className: 'value', text: mcp.protocolVersion || config.protocol || PROTOCOL_VERSION })])])
    ]));
    const counts = [
      ['Tools', model.tools.length], ['Resources', model.resources.length + model.templates.length], ['Prompts', model.prompts.length]
    ];
    right.push(el('section', { className: 'card' }, [
      el('div', { className: 'card-head', text: 'Overview' }),
      el('div', { className: 'stats' }, counts.map(function (pair) {
        return el('div', { className: 'stat' }, [el('strong', { text: state.docsHidden && !state.live ? '–' : String(pair[1]) }), el('span', { text: pair[0] })]);
      }))
    ]));
    right.push(healthCard());
    if (state.phase === 'connected') right.push(sessionCard(model));

    content.appendChild(section(false, left, right, 'Overview'));

    GROUPS.forEach(function (group) {
      const tools = model.tools.filter(function (tool) { return effectOf(tool) === group.id; });
      if (!tools.length) return;
      content.appendChild(section(true, [el('h2', { text: group.title }), el('p', { text: group.text })],
        [el('span', { className: 'label-title', text: 'Tools' }), el('div', { className: 'list' }, tools.map(function (tool) {
          return listCard(el('span', { className: 'verb ' + group.id, text: VERB[group.id] }), tool.name, hashOf('tools', tool.name));
        }))], group.title));
    });
    if (model.resources.length || model.templates.length) {
      content.appendChild(section(true, [el('h2', { text: 'Resources' }), el('p', { text: 'Data the server offers to read by its address.' })],
        [el('span', { className: 'label-title', text: 'Resources' }), el('div', { className: 'list' }, model.resources.map(function (item) {
          return listCard(el('span', { className: 'verb neutral', text: 'read' }), item.title || item.name || item.uri, hashOf('resources', item.uri));
        }).concat(model.templates.map(function (item) {
          return listCard(el('span', { className: 'verb neutral', text: 'tmpl' }), item.uriTemplate, hashOf('templates', item.uriTemplate));
        })))], 'Resources'));
    }
    if (model.prompts.length) {
      content.appendChild(section(true, [el('h2', { text: 'Prompts' }), el('p', { text: 'Ready-made messages the server fills in for an agent.' })],
        [el('span', { className: 'label-title', text: 'Prompts' }), el('div', { className: 'list' }, model.prompts.map(function (item) {
          return listCard(el('span', { className: 'verb neutral', text: 'get' }), item.title || item.name, hashOf('prompts', item.name));
        }))], 'Prompts'));
    }
    content.appendChild(section(true, [el('h2', { text: 'Use it in your agent' }),
      el('p', { text: 'Add this server to Claude Code, Codex, Cursor or VS Code with a line or two of configuration.' })],
      [el('span', { className: 'label-title', text: 'Agents' }), el('div', { className: 'list' }, [
        listCard(el('span', { className: 'verb neutral', text: 'setup' }), 'Claude · Codex · Cursor · VS Code', '#/agents')])], 'Use it in your agent'));
  }

  function listCard(verb, label, hash) {
    return el('button', { type: 'button', className: 'list-card', onclick: function () { go(hash); } },
      [verb, el('span', { className: 'label', text: label })]);
  }

  function healthCard() {
    const path = healthPath();
    let status;
    if (!path) status = el('span', { className: 'health', 'data-state': 'none', text: 'This server has no health path' });
    else if (!state.health) status = el('span', { className: 'health', 'data-state': 'none', text: 'Checking…' });
    else status = el('span', { className: 'health', 'data-state': state.health.ok ? 'up' : 'down' }, [
      el('span', { className: 'dot', 'aria-hidden': 'true' }),
      state.health.ok ? 'Up · ' + state.health.ms + ' ms' : state.health.status ? 'Answered HTTP ' + state.health.status : 'Not reachable']);
    return el('section', { className: 'card' }, [
      el('div', { className: 'card-head', text: 'Health' }),
      el('div', { className: 'card-row' }, [el('span', { className: 'grow' }, [el('span', { className: 'key', text: path || 'Health' }), status]),
        path ? el('button', { type: 'button', className: 'card-action', 'aria-label': 'Check health again', onclick: checkHealth }, [icon('pulse')]) : null])
    ]);
  }

  function sessionCard(model) {
    const info = state.serverInfo || {};
    const documented = model.tools.filter(function (tool) { return tool.documented; }).length;
    const live = model.tools.filter(function (tool) { return tool.live; }).length;
    const missing = model.tools.filter(function (tool) { return tool.documented && !tool.live; }).length;
    const extra = model.tools.filter(function (tool) { return !tool.documented; }).length;
    function row(key, value) {
      return el('div', { className: 'card-row' }, [el('span', { className: 'grow' }, [el('span', { className: 'key', text: key }), el('span', { className: 'value', text: value })])]);
    }
    const check = state.docsHidden ? live + ' tools live'
      : missing || extra ? live + ' live; ' + (missing ? missing + ' documented but not live' : '') + (missing && extra ? ', ' : '') + (extra ? extra + ' live but not documented' : '')
        : 'All ' + documented + ' documented tools are live';
    return el('section', { className: 'card' }, [
      el('div', { className: 'card-head' }, [el('span', { className: 'grow', text: 'This session' }), el('span', { className: 'pill ok' }, [el('span', { className: 'dot', 'aria-hidden': 'true' }), 'Connected'])]),
      row('Server', (info.name || '') + (info.version ? ' ' + info.version : '')),
      row('Session', (state.session || 'stateless') + ' · protocol ' + state.protocol + ' · connected in ' + state.connectedMs + ' ms'),
      row('Live check', check)
    ]);
  }

  function checkHealth() {
    const path = healthPath();
    if (!path) return;
    const started = performance.now();
    fetch(new URL(config.base + path.replace(/^\/+/, ''), window.location.href).href,
      { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: timeLimit(PAGE_TIME_LIMIT_MS) })
      .then(function (response) {
        state.health = { ok: response.ok, status: response.status, ms: Math.round(performance.now() - started) };
      }, function () {
        state.health = { ok: false, status: 0, ms: 0 };
      }).then(function () { if (route().kind === 'overview') renderRoute(true); });
  }

  function behaviourBox(tool) {
    const hints = tool.annotations || {};
    const effect = effectOf(tool);
    const tags = [el('span', { className: 'tag ' + effect, text: effect === 'read' ? 'Read-only' : effect === 'delete' ? 'May delete or overwrite' : 'Changes data' })];
    if (hints.idempotentHint === true) tags.push(el('span', { className: 'tag', text: 'Idempotent' }));
    if (hints.openWorldHint === true) tags.push(el('span', { className: 'tag', text: 'Calls outside systems' }));
    if (hints.openWorldHint === false) tags.push(el('span', { className: 'tag', text: 'Closed world' }));
    return el('div', { className: 'box' }, [el('div', { className: 'box-head' }, [icon('shield'), 'Behaviour']),
      el('div', { className: 'box-body' }, tags)]);
  }

  function statusTags(item) {
    const connected = state.phase === 'connected';
    if (connected && item.documented && !item.live) return el('span', { className: 'tag delete', text: 'Not live on this server' });
    if (connected && !item.documented && !state.docsHidden) return el('span', { className: 'tag warn', text: 'Live, not in the description' });
    if (connected && item.live) return el('span', { className: 'tag read', text: 'Live' });
    return null;
  }

  function toolPage(content, tool) {
    const effect = effectOf(tool);
    const heading = tool.title || (tool.annotations && tool.annotations.title) || tool.name;
    const left = [
      titleRow('h1', heading, copyButton(tool.name, 'Tool name', 'Copy the tool name')),
      el('div', { className: 'name-line' }, [el('span', { className: 'verb ' + effect, text: VERB[effect] + ' tool' }),
        heading !== tool.name ? chip(tool.name) : null, statusTags(tool)]),
      el('div', { className: 'prose' }, tool.description ? paragraphs(tool.description) : [el('p', { className: 'muted', text: 'No description.' })]),
      behaviourBox(tool),
      el('h3', { className: 'params-title', text: 'Input' }),
      hasProperties(tool.inputSchema) ? paramsList(tool.inputSchema, 0) : el('p', { className: 'muted', text: 'This tool takes no arguments.' }),
      el('h3', { className: 'params-title', text: 'Output' }),
      hasProperties(tool.outputSchema) ? el('div', null, [el('p', { className: 'muted', text: 'structuredContent, as this schema says:' }), paramsList(tool.outputSchema, 0)])
        : el('p', { className: 'muted', text: 'MCP content: text, JSON or other items, as in the response sample.' })
    ];
    const args = exampleObject(tool.inputSchema || {}, 0, true);
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: args } };
    const response = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '…' }], isError: false } };
    if (hasProperties(tool.outputSchema)) {
      const structured = exampleObject(tool.outputSchema, 0, false);
      response.result.content[0].text = JSON.stringify(structured);
      response.result.structuredContent = structured;
    }
    const panel = resultPanel('tool:' + tool.name, 'tool');
    const right = [sampleCard('tool:' + tool.name, 'tools/call', tool.name, message), tryCard('tool', tool, panel), responseCard(response)];
    content.appendChild(section(false, left, right, tool.name, panel.node));
  }

  function resourcePage(content, resource) {
    const left = [
      titleRow('h1', resource.title || resource.name || resource.uri, copyButton(resource.uri, 'URI', 'Copy the resource URI')),
      el('div', { className: 'name-line' }, [el('span', { className: 'verb neutral', text: 'Resource' }), chip(resource.uri),
        resource.mimeType ? el('span', { className: 'tag', text: resource.mimeType }) : null, statusTags(resource)]),
      el('div', { className: 'prose' }, resource.description ? paragraphs(resource.description) : [el('p', { className: 'muted', text: 'No description.' })])
    ];
    const message = { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: resource.uri } };
    const panel = resultPanel('resource:' + resource.uri, 'resource');
    content.appendChild(section(false, left, [sampleCard('resource:' + resource.uri, 'resources/read', resource.name || '', message),
      tryCard('resource', resource, panel)], resource.uri, panel.node));
  }

  function templatePage(content, template) {
    const variables = templateVariables(template.uriTemplate);
    const schema = { type: 'object', properties: {}, required: [] };
    variables.forEach(function (variable) {
      schema.properties[variable.name] = { type: 'string', description: 'Part of the address ' + template.uriTemplate + '.' };
      if (variable.operator === '' || variable.operator === '+') schema.required.push(variable.name);
    });
    const left = [
      titleRow('h1', template.title || template.name || template.uriTemplate, copyButton(template.uriTemplate, 'Template', 'Copy the URI template')),
      el('div', { className: 'name-line' }, [el('span', { className: 'verb neutral', text: 'Template' }), chip(template.uriTemplate),
        template.mimeType ? el('span', { className: 'tag', text: template.mimeType }) : null, statusTags(template)]),
      el('div', { className: 'prose' }, template.description ? paragraphs(template.description) : [el('p', { className: 'muted', text: 'No description.' })]),
      el('h3', { className: 'params-title', text: 'Values' }),
      variables.length ? paramsList(schema, 0) : el('p', { className: 'muted', text: 'This template has no values.' })
    ];
    const values = {};
    variables.forEach(function (variable) { values[variable.name] = variable.name; });
    const message = { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: expandTemplate(template.uriTemplate, values) } };
    const panel = resultPanel('template:' + template.uriTemplate, 'resource');
    content.appendChild(section(false, left, [sampleCard('template:' + template.uriTemplate, 'resources/read', '', message),
      tryCard('template', template, panel)], template.uriTemplate, panel.node));
  }

  function promptPage(content, prompt) {
    const schema = { type: 'object', properties: {}, required: [] };
    (prompt.arguments || []).forEach(function (argument) {
      schema.properties[argument.name] = { type: 'string', description: argument.description, title: argument.title };
      if (argument.required === true) schema.required.push(argument.name);
    });
    const left = [
      titleRow('h1', prompt.title || prompt.name, copyButton(prompt.name, 'Prompt name', 'Copy the prompt name')),
      el('div', { className: 'name-line' }, [el('span', { className: 'verb neutral', text: 'Prompt' }), chip(prompt.name), statusTags(prompt)]),
      el('div', { className: 'prose' }, prompt.description ? paragraphs(prompt.description) : [el('p', { className: 'muted', text: 'No description.' })]),
      el('h3', { className: 'params-title', text: 'Arguments' }),
      hasProperties(schema) ? paramsList(schema, 0) : el('p', { className: 'muted', text: 'This prompt takes no arguments.' })
    ];
    const args = {};
    (prompt.arguments || []).forEach(function (argument) { if (argument.required === true) args[argument.name] = 'string'; });
    const message = { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: prompt.name, arguments: args } };
    const panel = resultPanel('prompt:' + prompt.name, 'prompt');
    content.appendChild(section(false, left, [sampleCard('prompt:' + prompt.name, 'prompts/get', prompt.name, message),
      tryCard('prompt', prompt, panel)], prompt.name, panel.node));
  }

  function missingPage(content, current) {
    content.appendChild(section(false, [el('h1', { className: 'small', text: 'Not found' }),
      el('p', { text: '"' + current.id + '" is not in this reference.' + (state.docsHidden && !state.live ? ' Connect to load the live lists.' : '') }),
      el('div', { className: 'actions' }, [el('button', { type: 'button', className: 'button', text: 'Back to the overview', onclick: function () { go('#/'); } })])], [], 'Not found'));
  }

  // ------------------------------------------------------------------ use it in your agent

  function snippet(agent) {
    const name = config.serverId;
    const header = config.auth === 'apikey' ? config.authHeader : null;
    const oauth = config.auth === 'bearer';
    if (agent === 'claude') {
      return {
        text: 'claude mcp add --transport http ' + name + ' ' + endpoint
          + (header ? ' \\\n  --header "' + header + ': ${MCP_API_KEY}"' : ''),
        hint: 'Claude Code: run it in a terminal.' + (oauth ? ' Then run /mcp to sign in.' : header ? ' Set MCP_API_KEY first.' : '')
      };
    }
    if (agent === 'codex') {
      const lines = ['[mcp_servers.' + (/^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)) + ']', 'url = ' + JSON.stringify(endpoint)];
      if (header) lines.push('env_http_headers = { ' + JSON.stringify(header) + ' = "MCP_API_KEY" }');
      if (oauth) lines.push('# then run: codex mcp login ' + name);
      return { text: lines.join('\n'), hint: 'Codex: add it to ~/.codex/config.toml.' + (header ? ' The key comes from MCP_API_KEY.' : '') };
    }
    const server = agent === 'vscode' ? { type: 'http', url: endpoint } : { url: endpoint };
    if (header) {
      server.headers = {};
      server.headers[header] = agent === 'vscode' ? '${input:mcp-api-key}' : '${env:MCP_API_KEY}';
    }
    const file = {};
    file[agent === 'vscode' ? 'servers' : 'mcpServers'] = {};
    file[agent === 'vscode' ? 'servers' : 'mcpServers'][name] = server;
    if (agent === 'vscode' && header) {
      file.inputs = [{ type: 'promptString', id: 'mcp-api-key', description: 'Key for ' + config.serverName, password: true }];
    }
    return {
      text: JSON.stringify(file, null, 2),
      hint: agent === 'vscode' ? 'VS Code: add it to .vscode/mcp.json; it asks for the key when it starts the server.'
        : 'Cursor: add it to ~/.cursor/mcp.json.' + (header ? ' The key comes from MCP_API_KEY.' : '')
    };
  }

  function agentsPage(content) {
    const holder = el('div');
    const hint = el('p', { className: 'hint code-note' });
    const agents = [{ id: 'claude', text: 'Claude' }, { id: 'codex', text: 'Codex' }, { id: 'cursor', text: 'Cursor' }, { id: 'vscode', text: 'VS Code' }];
    agents.forEach(function (agent) { agent.tabId = 'agent-' + agent.id; });
    function show() {
      const chosen = snippet(state.agent);
      clear(holder);
      const isJson = state.agent === 'cursor' || state.agent === 'vscode';
      const pre = codeView(chosen.text, isJson);
      pre.id = 'snippet';
      pre.setAttribute('role', 'tabpanel');
      pre.setAttribute('aria-labelledby', 'agent-' + state.agent);
      pre.classList.add('wrap');
      holder.appendChild(pre);
      hint.textContent = chosen.hint;
    }
    const tabs = tabList('Agent', agents, state.agent, function (id) { state.agent = id; show(); });
    tabs.id = 'agent-tabs';
    show();
    const steps = el('ol', { className: 'prose steps' }, [
      el('li', { text: 'Choose your agent on the right and copy the lines.' }),
      el('li', { text: config.auth === 'apikey' ? 'Put the key you got from the owner in MCP_API_KEY.' : config.auth === 'bearer' ? 'Sign in when the agent asks.' : 'No key is needed.' }),
      el('li', { text: 'Restart the agent or reload its MCP servers; the tools of ' + serverTitle() + ' show up.' })
    ]);
    const left = [el('h1', { text: 'Use it in your agent' }),
      el('div', { className: 'prose' }, [el('p', { text: 'Agents connect to this server over Streamable HTTP at the endpoint below. The page you are reading is only for people; agents are not affected by it.' })]),
      steps, authBox()];
    const right = [
      el('section', { className: 'card', 'aria-label': 'Agent configuration' }, [
        el('div', { className: 'card-head sample-head' }, [el('span', { className: 'sample-title', text: 'Configuration' }), tabs,
          el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the configuration',
            onclick: function () { copyText(snippet(state.agent).text, 'Configuration'); } }, [icon('copy')])]),
        holder, hint
      ]),
      el('section', { className: 'card' }, [
        el('div', { className: 'card-head', text: 'Endpoint' }),
        el('div', { className: 'card-row' }, [el('span', { className: 'grow' }, [el('span', { className: 'key', text: 'Streamable HTTP' }),
          el('span', { className: 'value mono', text: endpoint })]),
          el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the MCP endpoint', onclick: function () { copyText(endpoint, 'Endpoint'); } }, [icon('copy')])])
      ])
    ];
    content.appendChild(section(false, left, right, 'Use it in your agent'));
  }

  // ------------------------------------------------------------------ try it

  function tryCard(kind, item, panel) {
    const card = el('section', { className: 'card try', 'aria-label': 'Try it' });
    const head = el('div', { className: 'card-head' }, [el('span', { className: 'grow', text: 'Try it' })]);
    const bodyBox = el('div', { className: 'card-body' });
    card.appendChild(head);
    card.appendChild(bodyBox);
    if (state.phase !== 'connected') {
      card.setAttribute('data-state', 'locked');
      head.appendChild(el('span', { className: 'hint', text: 'Not connected' }));
      bodyBox.appendChild(el('p', { text: 'Connect to ' + (kind === 'tool' ? 'run this tool' : kind === 'prompt' ? 'get this prompt' : 'read this resource') + ' against the server and see its answer here.' }));
      bodyBox.appendChild(el('button', { type: 'button', className: 'button primary', text: 'Connect & test', onclick: openConnect }));
      return card;
    }
    head.appendChild(el('span', { className: 'pill ok' }, [el('span', { className: 'dot', 'aria-hidden': 'true' }), 'Connected']));
    if (item.documented && !item.live) {
      bodyBox.appendChild(el('p', { className: 'note', text: 'The server did not list this ' + (kind === 'tool' ? 'tool' : kind) + ' when the page connected. The deployed server may be older or newer than this reference.' }));
      return card;
    }
    if (kind === 'tool') toolForm(bodyBox, item, panel);
    else if (kind === 'resource') resourceForm(bodyBox, item, panel);
    else if (kind === 'template') templateForm(bodyBox, item, panel);
    else promptForm(bodyBox, item, panel);
    return card;
  }

  let fieldSeq = 0;

  function makeField(name, schema, required, container) {
    schema = schema || {};
    fieldSeq += 1;
    const id = 'f' + fieldSeq;
    const type = mainType(schema);
    const hasDefault = has(schema, 'default');
    const kind = Array.isArray(schema.enum) ? 'enum'
      : type === 'boolean' ? 'boolean'
        : type === 'integer' || type === 'number' ? 'number'
          : type === 'string' ? 'string' : 'json';
    const describedBy = [];
    const error = el('p', { className: 'field-error', id: id + '-error', hidden: true });
    describedBy.push(id + '-error');
    let typeText = kind === 'enum' ? 'one of ' + schema.enum.length : type === 'any' ? 'JSON' : type;
    if (schema.format) typeText += ' · ' + schema.format;
    const label = el('label', { for: id }, [
      el('span', { className: 'mono', text: name }),
      required ? el('span', { className: 'req', 'aria-hidden': 'true', text: '*' }) : null,
      required ? el('span', { className: 'sr-only', text: ' (required)' }) : null,
      el('span', { className: 'type', text: typeText })
    ]);
    let control;
    const withoutDefault = Object.assign({}, schema);
    delete withoutDefault.default;
    const example = exampleValue(withoutDefault, 0);
    const common = { id: id, 'aria-describedby': describedBy.join(' '), 'aria-required': required ? 'true' : null, name: name };
    if (kind === 'enum') {
      control = el('select', Object.assign({ className: 'select' }, common));
      if (!required || !hasDefault) control.appendChild(el('option', { value: '', text: required ? 'Choose…' : '— not set —' }));
      schema.enum.forEach(function (value, index) {
        control.appendChild(el('option', { value: String(index), text: typeof value === 'string' ? value : JSON.stringify(value) }));
      });
      if (hasDefault) {
        const at = schema.enum.findIndex(function (value) { return JSON.stringify(value) === JSON.stringify(schema.default); });
        if (at >= 0) control.value = String(at);
      }
    } else if (kind === 'boolean') {
      control = el('select', Object.assign({ className: 'select' }, common));
      if (!required || !hasDefault) control.appendChild(el('option', { value: '', text: required ? 'Choose…' : '— not set —' }));
      control.appendChild(el('option', { value: 'true', text: 'true' }));
      control.appendChild(el('option', { value: 'false', text: 'false' }));
      if (hasDefault) control.value = schema.default ? 'true' : 'false';
    } else if (kind === 'number') {
      control = el('input', Object.assign({
        className: 'input', type: 'number', inputmode: type === 'integer' ? 'numeric' : 'decimal',
        step: type === 'integer' ? '1' : 'any', min: schema.minimum, max: schema.maximum,
        placeholder: typeof example === 'number' ? 'e.g. ' + example : null
      }, common));
      if (hasDefault && schema.default !== null) control.value = String(schema.default);
    } else if (kind === 'string') {
      const long = (schema.maxLength && schema.maxLength > 200) || /description|body|content|text|query|sql/i.test(name) && !schema.maxLength;
      control = long
        ? el('textarea', Object.assign({ className: 'textarea', spellcheck: 'false', rows: 3 }, common))
        : el('input', Object.assign({ className: 'input', type: 'text', spellcheck: 'false', autocomplete: 'off',
          placeholder: typeof example === 'string' && example !== 'string' ? 'e.g. ' + example : schema.format || null }, common));
      if (hasDefault && schema.default !== null) control.value = String(schema.default);
    } else {
      control = el('textarea', Object.assign({ className: 'textarea', spellcheck: 'false', rows: 4,
        placeholder: type === 'array' ? '[ ]' : type === 'object' ? '{ }' : 'JSON value' }, common));
      if (hasDefault) control.value = JSON.stringify(schema.default, null, 2);
      control.addEventListener('input', function () { check(true); });
    }

    function showError(message) {
      error.textContent = message || '';
      error.hidden = !message;
      control.setAttribute('aria-invalid', message ? 'true' : 'false');
    }

    /** { has, value } or { error } */
    function read() {
      const raw = control.value;
      if (kind === 'enum') {
        if (raw === '') return { has: false };
        return { has: true, value: schema.enum[Number(raw)] };
      }
      if (kind === 'boolean') {
        if (raw === '') return { has: false };
        return { has: true, value: raw === 'true' };
      }
      if (kind === 'number') {
        if (raw.trim() === '') return { has: false };
        const number = Number(raw);
        if (!isFinite(number)) return { error: 'Enter a number.' };
        if (type === 'integer' && !Number.isInteger(number)) return { error: 'Enter a whole number.' };
        return { has: true, value: number };
      }
      if (kind === 'string') {
        if (raw === '' && !required) return { has: false };
        return { has: true, value: raw };
      }
      if (raw.trim() === '') return { has: false };
      let parsed;
      try { parsed = JSON.parse(raw); } catch (e) { return { error: 'This is not valid JSON: ' + e.message }; }
      if (type === 'array' && !Array.isArray(parsed)) return { error: 'Enter a JSON array, like [1, 2].' };
      if (type === 'object' && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
        return { error: 'Enter a JSON object, like {"key": "value"}.' };
      }
      return { has: true, value: parsed };
    }

    function check(quiet) {
      const value = read();
      if (value.error) { showError(value.error); return value; }
      if (!value.has && required && !quiet) { showError('This field is required.'); return { error: 'required' }; }
      showError('');
      return value;
    }

    container.appendChild(el('div', { className: 'field' }, [label, control, error]));
    return { name: name, control: control, check: check };
  }

  function collect(fields) {
    const args = {};
    let firstBad = null;
    fields.forEach(function (field) {
      const value = field.check(false);
      if (value.error) { if (!firstBad) firstBad = field.control; return; }
      if (value.has) args[field.name] = value.value;
    });
    if (firstBad) { firstBad.focus(); return null; }
    return args;
  }

  function onSubmitShortcut(form, run) {
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(); }
    });
  }

  /** The Run button of a form; the answer goes to the page's result panel (readable, centre) and to the raw box under the form. */
  function runner(container, form, buttonText, start, panel) {
    const button = el('button', { type: 'button', className: 'button primary', text: buttonText });
    const resultBox = el('div');
    function go() {
      if (button.disabled) return;
      const job = start();
      if (!job) return;
      button.disabled = true;
      button.textContent = 'Running…';
      panel.pending(true);
      job.then(function (entry) {
        button.disabled = false;
        button.textContent = buttonText;
        panel.add(entry);
      });
    }
    button.addEventListener('click', go);
    onSubmitShortcut(form, go);
    form.appendChild(el('div', { className: 'actions' }, [button,
      el('span', { className: 'hint' }, [el('kbd', { text: 'Ctrl' }), ' + ', el('kbd', { text: 'Enter' })])]));
    container.appendChild(form);
    container.appendChild(resultBox);
    panel.raw(resultBox);
  }

  function toolForm(container, tool, panel) {
    const schema = tool.inputSchema || {};
    const properties = schema.properties || {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    const form = el('div', { className: 'form', role: 'group', 'aria-label': 'Arguments of ' + tool.name });
    const names = Object.keys(properties);
    names.sort(function (a, b) { return (required.indexOf(b) >= 0) - (required.indexOf(a) >= 0); });
    const fields = names.map(function (name) { return makeField(name, properties[name], required.indexOf(name) >= 0, form); });
    if (!names.length) form.appendChild(el('p', { className: 'hint', text: 'This tool takes no arguments.' }));
    if (tool.annotations && tool.annotations.destructiveHint === true) {
      form.appendChild(el('p', { className: 'note', text: 'This tool may delete or overwrite data on the server it calls.' }));
    }
    runner(container, form, 'Run tool', function () {
      const args = collect(fields);
      if (!args) return null;
      return call(tool.name, 'tools/call', { name: tool.name, arguments: args });
    }, panel);
  }

  function resourceForm(container, resource, panel) {
    const form = el('div', { className: 'form' }, [el('p', { className: 'hint mono', text: resource.uri })]);
    runner(container, form, 'Read resource', function () {
      return call(resource.uri, 'resources/read', { uri: resource.uri });
    }, panel);
  }

  /** The variables of an RFC 6570 template, each with the operator of its expression. */
  function templateVariables(template) {
    const found = [];
    String(template).replace(/\{([+#./;?&]?)([^}]+)\}/g, function (match, operator, names) {
      names.split(',').forEach(function (part) {
        const name = part.replace(/\*$/, '').replace(/:\d+$/, '').trim();
        if (name && !found.some(function (item) { return item.name === name; })) found.push({ name: name, operator: operator });
      });
      return match;
    });
    return found;
  }

  function expandTemplate(template, values) {
    return String(template).replace(/\{([+#./;?&]?)([^}]+)\}/g, function (match, operator, names) {
      const parts = names.split(',').map(function (part) { return part.replace(/\*$/, '').replace(/:\d+$/, '').trim(); })
        .filter(function (name) { return values[name] !== undefined && values[name] !== ''; });
      const encode = operator === '+' || operator === '#' ? encodeURI : encodeURIComponent;
      if (!parts.length) return '';
      if (operator === '?' || operator === '&') {
        return (operator === '?' ? '?' : '&') + parts.map(function (name) { return encodeURIComponent(name) + '=' + encode(String(values[name])); }).join('&');
      }
      const joined = parts.map(function (name) { return encode(String(values[name])); });
      const prefix = { '': '', '+': '', '#': '#', '.': '.', '/': '/', ';': ';' }[operator];
      const separator = operator === '' || operator === '+' || operator === '#' ? ',' : prefix;
      return prefix + joined.join(separator);
    });
  }

  function templateForm(container, template, panel) {
    const form = el('div', { className: 'form', role: 'group', 'aria-label': 'Values of the template' });
    const fields = templateVariables(template.uriTemplate).map(function (variable) {
      return makeField(variable.name, { type: 'string' }, variable.operator === '' || variable.operator === '+', form);
    });
    const preview = el('p', { className: 'hint mono' });
    function update() {
      const values = {};
      fields.forEach(function (field) { values[field.name] = field.control.value; });
      preview.textContent = expandTemplate(template.uriTemplate, values);
      return preview.textContent;
    }
    fields.forEach(function (field) { field.control.addEventListener('input', update); });
    update();
    form.appendChild(el('div', { className: 'field' }, [el('span', { className: 'label', text: 'URI' }), preview]));
    runner(container, form, 'Read resource', function () {
      if (!collect(fields)) return null;
      const uri = update();
      return call(uri, 'resources/read', { uri: uri });
    }, panel);
  }

  function promptForm(container, prompt, panel) {
    const form = el('div', { className: 'form', role: 'group', 'aria-label': 'Arguments of ' + prompt.name });
    const fields = (prompt.arguments || []).map(function (argument) {
      return makeField(argument.name, { type: 'string', description: argument.description }, argument.required === true, form);
    });
    if (!fields.length) form.appendChild(el('p', { className: 'hint', text: 'This prompt takes no arguments.' }));
    runner(container, form, 'Get prompt', function () {
      const args = collect(fields);
      if (!args) return null;
      return call(prompt.name, 'prompts/get', { name: prompt.name, arguments: args });
    }, panel);
  }

  /** Runs one request; always resolves to the entry shown as the result. */
  function call(label, method, params) {
    return request(method, params).then(function (outcome) {
      return { label: label, method: method, params: params, outcome: outcome, ok: true, at: new Date() };
    }, function (error) {
      return { label: label, method: method, params: params, outcome: error.outcome || { request: null, response: null, ms: 0 }, ok: false, error: error, at: new Date() };
    });
  }

  // ------------------------------------------------------------------ results

  function showResult(container, entry) {
    clear(container);
    const outcome = entry.outcome || {};
    const status = runStatus(entry);
    const failed = status.failed;
    const box = el('section', { className: 'result' + (failed ? ' is-error' : ''), 'aria-label': 'Raw exchange' });
    const statusText = status.text;
    // The readable answer is in the centre column; here the raw exchange comes first.
    const content = el('div', { className: 'result-body', hidden: true });
    const raw = el('div', { className: 'result-body raw' });
    const views = tabList('Result view', [{ id: 'raw', text: 'Raw JSON-RPC' }, { id: 'result', text: 'Result' }], 'raw', function (id) {
      raw.hidden = id !== 'raw';
      content.hidden = id === 'raw';
    });
    box.appendChild(el('div', { className: 'result-head' }, [
      el('span', { className: 'pill ' + (failed ? 'bad' : 'ok') }, [el('span', { className: 'dot', 'aria-hidden': 'true' }), statusText]),
      el('span', { className: 'timing', text: outcome.ms + ' ms' + (outcome.status ? ' · HTTP ' + outcome.status : '') }),
      views
    ]));
    box.appendChild(content);
    box.appendChild(raw);
    container.appendChild(box);

    renderContent(content, entry);
    raw.appendChild(el('span', { className: 'content-kind', text: 'Request' }));
    raw.appendChild(codeBlock(outcome.request === null || outcome.request === undefined ? '(not sent)' : JSON.stringify(outcome.request, null, 2), true));
    raw.appendChild(el('span', { className: 'content-kind', text: 'Response' }));
    raw.appendChild(codeBlock(outcome.response ? JSON.stringify(outcome.response, null, 2)
      : entry.error ? JSON.stringify(entry.error.detail, null, 2) : '(no body)', true));
    (outcome.notices || []).forEach(function (notice) {
      raw.appendChild(el('span', { className: 'content-kind', text: 'Server message' }));
      raw.appendChild(codeBlock(JSON.stringify(notice, null, 2), true));
    });
  }

  function codeBlock(text, json) {
    const pre = codeView(text, json);
    pre.classList.add('wrap');
    return pre;
  }

  function renderContent(container, entry) {
    if (!entry.ok) {
      const error = entry.error || new RpcError('Unknown error');
      const detail = error.detail || {};
      container.appendChild(el('div', { className: 'alert', role: 'alert' }, [
        el('strong', { text: detail.kind === 'rpc' ? 'Error ' + detail.code + ': ' : '' }), error.message]));
      if (detail.kind === 'mcp-access') container.appendChild(accessHelp());
      else if (detail.data !== undefined) container.appendChild(jsonView(detail.data));
      else if (detail.body) container.appendChild(codeBlock(detail.body, false));
      return;
    }
    const result = (entry.outcome.response && entry.outcome.response.result) || {};
    if (entry.method === 'resources/read') {
      (result.contents || []).forEach(function (item) { container.appendChild(resourceContent(item)); });
      if (!(result.contents || []).length) container.appendChild(el('p', { className: 'notice', text: 'The resource is empty.' }));
      return;
    }
    if (entry.method === 'prompts/get') {
      if (result.description) container.appendChild(el('p', { text: result.description }));
      (result.messages || []).forEach(function (message) {
        container.appendChild(el('div', { className: 'message' }, [
          el('span', { className: 'role', text: message.role || 'message' }),
          contentItem(message.content || {})
        ]));
      });
      return;
    }
    const items = Array.isArray(result.content) ? result.content : [];
    items.forEach(function (item) { container.appendChild(contentItem(item)); });
    if (result.structuredContent !== undefined) {
      container.appendChild(el('span', { className: 'content-kind', text: 'Structured content' }));
      container.appendChild(jsonView(result.structuredContent));
    }
    if (!items.length && result.structuredContent === undefined) {
      container.appendChild(el('p', { className: 'notice', text: 'The tool returned no content.' }));
    }
  }

  function textView(text) {
    const trimmed = String(text).trim();
    let view = null;
    if ((trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') && trimmed.length < 2000000) {
      try { view = jsonView(JSON.parse(trimmed), text); } catch (e) { view = null; /* not JSON: shown as plain text */ }
    }
    if (view) return view;
    const wrap = el('div', { className: 'content-item' });
    wrap.appendChild(el('div', { className: 'toolbar' }, [el('span', { className: 'content-kind', text: 'Text' }),
      el('button', { type: 'button', className: 'button small ghost', text: 'Copy', onclick: function () { copyText(String(text), 'Text'); } })]));
    wrap.appendChild(codeBlock(String(text), false));
    return wrap;
  }

  const BASE64 = /^[A-Za-z0-9+/=\s]*$/;

  function contentItem(item) {
    if (item.type === 'text') return textView(item.text || '');
    if (item.type === 'image' && /^image\/[a-z0-9.+-]+$/i.test(item.mimeType || '') && BASE64.test(item.data || '')) {
      return el('div', { className: 'content-item' }, [el('span', { className: 'content-kind', text: 'Image · ' + item.mimeType }),
        el('img', { src: 'data:' + item.mimeType + ';base64,' + String(item.data).replace(/\s/g, ''), alt: 'Image returned by the tool' })]);
    }
    if (item.type === 'audio' && /^audio\/[a-z0-9.+-]+$/i.test(item.mimeType || '') && BASE64.test(item.data || '')) {
      return el('div', { className: 'content-item' }, [el('span', { className: 'content-kind', text: 'Audio · ' + item.mimeType }),
        el('audio', { controls: true, src: 'data:' + item.mimeType + ';base64,' + String(item.data).replace(/\s/g, '') })]);
    }
    if (item.type === 'resource' && item.resource) return resourceContent(item.resource);
    if (item.type === 'resource_link') {
      return el('div', { className: 'content-item' }, [el('span', { className: 'content-kind', text: 'Resource link' }),
        el('p', { className: 'mono', text: (item.name ? item.name + ' — ' : '') + item.uri })]);
    }
    return el('div', { className: 'content-item' }, [el('span', { className: 'content-kind', text: 'Content · ' + (item.type || 'unknown') }), jsonView(item)]);
  }

  function resourceContent(item) {
    const wrap = el('div', { className: 'content-item' });
    wrap.appendChild(el('span', { className: 'content-kind', text: (item.uri || 'resource') + (item.mimeType ? ' · ' + item.mimeType : '') }));
    if (typeof item.text === 'string') wrap.appendChild(textView(item.text));
    else if (typeof item.blob === 'string') {
      if (/^image\/[a-z0-9.+-]+$/i.test(item.mimeType || '') && BASE64.test(item.blob)) {
        wrap.appendChild(el('img', { src: 'data:' + item.mimeType + ';base64,' + item.blob.replace(/\s/g, ''), alt: 'Image resource' }));
      } else {
        wrap.appendChild(el('p', { className: 'notice', text: 'Binary content, about ' + Math.round(item.blob.length * 3 / 4) + ' bytes.' }));
      }
    }
    return wrap;
  }

  // ------------------------------------------------------------------ the readable result, in the centre column

  const HISTORY_SIZE = 5;
  const EMPTY_TEXT = {
    tool: 'Run the tool with Try it. Its answer shows here, formatted for reading; the raw JSON-RPC stays next to the form.',
    resource: 'Read the resource with Try it. Its contents show here, formatted for reading; the raw JSON-RPC stays next to the form.',
    prompt: 'Get the prompt with Try it. Its messages show here, formatted for reading; the raw JSON-RPC stays next to the form.'
  };

  function runStatus(entry) {
    const result = entry.outcome && entry.outcome.response && entry.outcome.response.result;
    const toolError = !!(entry.ok && result && result.isError === true);
    const failure = entry.error && entry.error.detail && entry.error.detail.kind;
    const text = !entry.ok ? (failure === 'rpc' ? 'Protocol error' : failure === 'mcp-access' ? 'MCP Access required' : 'Request failed')
      : toolError ? 'Tool reported an error' : 'Success';
    return { failed: !entry.ok || toolError, text: text, short: !entry.ok || toolError ? 'Error' : 'OK' };
  }

  function clock(date) {
    function two(number) { return (number < 10 ? '0' : '') + number; }
    return date ? two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds()) : '';
  }

  function shorten(text, size) {
    text = String(text);
    return text.length > size ? text.slice(0, size - 1) + '…' : text;
  }

  /**
   * The result area of a tool, resource or prompt page: the answer of the latest run made readable, a switcher between
   * the last runs, and the raw boxes under the form kept on the same run.
   */
  function resultPanel(key, kind) {
    const node = el('section', { className: 'col-result', 'aria-labelledby': 'result-title' });
    const inner = el('div', { className: 'result-panel' });
    const live = el('p', { className: 'sr-only', role: 'status', 'aria-live': 'polite' });
    const raws = [];
    let busy = false;
    node.appendChild(inner);
    node.appendChild(live);

    function runs() { return state.history[key] || []; }
    function current() {
      const list = runs();
      return list.length ? list[Math.min(state.selected[key] || 0, list.length - 1)] : null;
    }

    function historySwitch(list) {
      const select = el('select', { className: 'select small', id: 'result-run', 'aria-label': 'Shown run',
        onchange: function () {
          state.selected[key] = Number(this.value);
          render();
          const again = byId('result-run');
          if (again) again.focus();
        } });
      list.forEach(function (entry, index) {
        const status = runStatus(entry);
        select.appendChild(el('option', { value: String(index),
          text: 'Run ' + entry.run + ' · ' + clock(entry.at) + ' · ' + status.short + (index === 0 ? ' · latest' : '') }));
      });
      select.value = String(Math.min(state.selected[key] || 0, list.length - 1));
      return el('div', { className: 'rr-history' }, [el('span', { className: 'hint', text: 'Last ' + list.length + ' runs' }), select]);
    }

    function render() {
      clear(inner);
      const list = runs();
      const entry = current();
      raws.forEach(function (box) { if (entry) showResult(box, entry); else clear(box); });
      node.hidden = state.phase !== 'connected' && !list.length;
      if (node.hidden) return;
      const collapsed = !!(entry && state.resultHidden[key]);
      const toggle = entry ? el('button', { type: 'button', className: 'button small ghost rr-toggle', 'aria-controls': 'result-body',
        'aria-expanded': collapsed ? 'false' : 'true',
        onclick: function () {
          state.resultHidden[key] = !collapsed;
          render();
          const again = inner.querySelector('.rr-toggle');
          if (again) again.focus();
        } }, [icon('chevron', 'chev'), collapsed ? 'Show' : 'Hide']) : null;
      inner.appendChild(el('div', { className: 'rr-head' }, [
        el('h2', { id: 'result-title', tabindex: '-1', text: 'Result' }),
        busy ? el('span', { className: 'rr-busy' }, [el('span', { className: 'loading-spinner small', 'aria-hidden': 'true' }), 'Running…']) : null,
        list.length > 1 ? historySwitch(list) : null,
        toggle
      ]));
      const body = el('div', { className: 'rr-body', id: 'result-body', hidden: collapsed });
      inner.appendChild(body);
      if (!entry) {
        body.appendChild(el('div', { className: 'rr-empty' }, [el('strong', { text: busy ? 'Waiting for the answer…' : 'No answer yet' }),
          el('p', { text: EMPTY_TEXT[kind] || EMPTY_TEXT.tool })]));
        return;
      }
      body.appendChild(runSummary(entry));
      const answer = el('div', { className: 'rr-answer' });
      readableEntry(answer, entry);
      body.appendChild(answer);
    }

    function reveal() {
      if (!document.body.contains(node) || node.hidden) return;
      const top = node.getBoundingClientRect().top;
      const header = document.querySelector('.site-header');
      const covered = header ? header.offsetHeight : 0;
      if (top < covered || top > window.innerHeight * 0.55) node.scrollIntoView({ block: 'start' });
    }

    render();
    return {
      node: node,
      /** A raw box under a form; it always shows the run chosen here. */
      raw: function (box) {
        raws.push(box);
        if (current()) showResult(box, current());
      },
      pending: function (on) {
        busy = on;
        render();
      },
      add: function (entry) {
        state.runCount[key] = (state.runCount[key] || 0) + 1;
        entry.run = state.runCount[key];
        state.history[key] = [entry].concat(runs()).slice(0, HISTORY_SIZE);
        state.selected[key] = 0;
        state.resultHidden[key] = false;
        busy = false;
        render();
        const status = runStatus(entry);
        live.textContent = 'Result ready: ' + status.text + ', ' + ((entry.outcome && entry.outcome.ms) || 0) + ' ms.';
        reveal();
      }
    };
  }

  /** What was asked, how it went and when. */
  function runSummary(entry) {
    const status = runStatus(entry);
    const outcome = entry.outcome || {};
    const timing = [(outcome.ms || 0) + ' ms', outcome.status ? 'HTTP ' + outcome.status : '', clock(entry.at)].filter(Boolean).join(' · ');
    const meta = el('div', { className: 'rr-meta' }, [
      el('span', { className: 'pill ' + (status.failed ? 'bad' : 'ok') }, [el('span', { className: 'dot', 'aria-hidden': 'true' }), status.text]),
      el('span', { className: 'verb neutral', text: entry.method }),
      entry.method === 'resources/read' ? null : chip(entry.label),
      el('span', { className: 'timing', text: timing })
    ]);
    const params = entry.params || {};
    const values = entry.method === 'resources/read' ? null : params.arguments || {};
    const args = el('div', { className: 'rr-args' }, [el('span', { className: 'rr-label', text: values ? 'Arguments' : 'Address' })]);
    if (!values) {
      args.appendChild(el('span', { className: 'rr-arg', title: params.uri }, [el('span', { className: 'v', text: shorten(params.uri || '', 120) })]));
    } else if (!Object.keys(values).length) {
      args.appendChild(el('span', { className: 'muted', text: 'none' }));
    } else {
      Object.keys(values).forEach(function (name) {
        const value = values[name];
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        args.appendChild(el('span', { className: 'rr-arg', title: name + ' = ' + text }, [
          el('span', { className: 'k', text: name }), el('span', { className: 'v', text: shorten(text, 80) })]));
      });
    }
    return el('div', { className: 'rr-summary' }, [meta, args]);
  }

  function emptyNote(text) { return el('p', { className: 'notice', text: text }); }

  function readableEntry(container, entry) {
    if (!entry.ok) {
      container.appendChild(failureBox(entry));
      return;
    }
    const result = (entry.outcome.response && entry.outcome.response.result) || {};
    if (entry.method === 'resources/read') {
      const contents = Array.isArray(result.contents) ? result.contents : [];
      contents.forEach(function (item) { container.appendChild(readableResource(item, 'Contents')); });
      if (!contents.length) container.appendChild(emptyNote('The resource is empty.'));
      return;
    }
    if (entry.method === 'prompts/get') {
      if (result.description) container.appendChild(el('p', { className: 'rr-lead', text: result.description }));
      const messages = Array.isArray(result.messages) ? result.messages : [];
      messages.forEach(function (message) {
        container.appendChild(el('div', { className: 'rr-message' + (message.role === 'assistant' ? ' assistant' : '') }, [
          el('span', { className: 'rr-role', text: message.role || 'message' }),
          message.content && message.content.type === 'text' ? markdown(message.content.text || '') : readableContent(message.content || {})]));
      });
      if (!messages.length) container.appendChild(emptyNote('The prompt has no messages.'));
      return;
    }
    const items = Array.isArray(result.content) ? result.content : [];
    const structured = result.structuredContent;
    const showStructured = structured !== undefined && !items.some(function (item) { return sameData(item, structured); });
    if (result.isError === true) {
      const box = el('div', { className: 'rr-error', role: 'alert' }, [el('strong', { text: 'The tool reported an error' })]);
      items.forEach(function (item) { box.appendChild(item.type === 'text' ? markdown(item.text || '') : readableContent(item)); });
      if (!items.length) box.appendChild(el('p', { text: 'It sent no message.' }));
      container.appendChild(box);
    } else {
      items.forEach(function (item) { container.appendChild(readableContent(item)); });
    }
    if (showStructured) container.appendChild(dataItem(structured, null, 'Structured content'));
    if (!items.length && structured === undefined) container.appendChild(emptyNote('The tool returned no content.'));
  }

  /** True when a text item holds the same JSON as structuredContent (or as its { result } wrapper): it is shown once. */
  function sameData(item, structured) {
    if (!item || item.type !== 'text' || typeof item.text !== 'string') return false;
    let parsed;
    try { parsed = JSON.parse(item.text); } catch (e) { return false; }
    const text = JSON.stringify(parsed);
    if (text === JSON.stringify(structured)) return true;
    return !!(isPlainObject(structured) && Object.keys(structured).length === 1
      && Object.prototype.hasOwnProperty.call(structured, 'result') && text === JSON.stringify(structured.result));
  }

  function failureBox(entry) {
    const error = entry.error || new RpcError('The request failed.');
    const detail = error.detail || {};
    const title = detail.kind === 'rpc' ? 'Protocol error · JSON-RPC ' + detail.code
      : detail.kind === 'mcp-access' ? 'MCP Access required · HTTP ' + detail.status
        : detail.kind === 'http' ? 'Request failed · HTTP ' + detail.status
          : detail.kind === 'network' ? 'Network error' : 'Request failed';
    const box = el('div', { className: 'rr-error', role: 'alert' }, [el('strong', { text: title }), el('p', { text: error.message })]);
    if (detail.kind === 'mcp-access') box.appendChild(accessHelp());
    else if (detail.data !== undefined) box.appendChild(readable(detail.data, 0, null));
    else if (detail.body) box.appendChild(codeBlock(detail.body, false));
    else if (detail.reason) box.appendChild(el('p', { className: 'hint', text: detail.reason }));
    return box;
  }

  /**
   * One item of an answer: its kind, the views it offers (Formatted and Plain, or Readable and JSON) and Copy.
   * A view's build() returns a node, or { node, tools } with buttons for the head.
   */
  function ritem(kind, views, copySource) {
    const holder = el('div', { className: 'ritem-body' });
    const tools = el('span', { className: 'ritem-tools' });
    function show(id) {
      const view = views.filter(function (candidate) { return candidate.id === id; })[0] || views[0];
      clear(holder);
      clear(tools);
      const built = view.build();
      holder.className = 'ritem-body' + (view.flush ? ' flush' : '');
      holder.appendChild(built.node || built);
      (built.tools || []).forEach(function (tool) { tools.appendChild(tool); });
    }
    const head = el('div', { className: 'ritem-head' }, [
      el('span', { className: 'content-kind', text: kind }), tools,
      views.length > 1 ? tabList(kind + ' view', views.map(function (view) { return { id: view.id, text: view.text }; }), views[0].id, show) : null,
      copySource !== null && copySource !== undefined ? el('button', { type: 'button', className: 'button small ghost', 'aria-label': 'Copy the ' + kind.toLowerCase(),
        onclick: function () { copyText(copySource, kind); } }, [icon('copy'), 'Copy']) : null
    ]);
    show(views[0].id);
    return el('div', { className: 'ritem' }, [head, holder]);
  }

  function plainText(text) {
    const pre = el('pre', { className: 'code wrap plain', tabindex: '0' });
    pre.textContent = text;
    return pre;
  }

  const MARKDOWN_HINT = /(^|\n) {0,3}(#{1,6} |[-*+] |\d{1,9}[.)] |> |```|~~~|\|)|\*\*|__|~~|`[^`\n]+`|\[[^\]\n]+\]\(/;

  /** Text: JSON becomes a readable view; anything else is read as Markdown (Plain shows it as it came). */
  function readableText(text, mime, kind) {
    const trimmed = text.trim();
    if ((/json/i.test(mime || '') || /^[\[{"]/.test(trimmed)) && trimmed.length < 5000000) {
      let item = null;
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') item = readableText(parsed, null, kind);
        else if (parsed !== null && typeof parsed === 'object') item = dataItem(parsed, text, 'JSON');
      } catch (e) { item = null; /* not JSON: read as Markdown below */ }
      if (item) return item;
    }
    if (mime && !/markdown/i.test(mime) && !/^text\/plain/i.test(mime)) {
      return ritem(kind + ' · ' + mime, [{ id: 'plain', text: 'Plain', flush: true, build: function () { return plainText(text); } }], text);
    }
    const views = [{ id: 'formatted', text: 'Formatted', build: function () { return markdown(text); } }];
    if (MARKDOWN_HINT.test(text)) views.push({ id: 'plain', text: 'Plain', flush: true, build: function () { return plainText(text); } });
    return ritem(mime ? kind + ' · ' + mime : kind, views, text);
  }

  function dataItem(value, source, kind) {
    return ritem(kind, [
      { id: 'readable', text: 'Readable', build: function () { return readable(value, 0, null); } },
      { id: 'json', text: 'JSON', flush: true, build: function () {
        const tree = jsonTree(value);
        return { node: tree, tools: treeButtons(tree) };
      } }
    ], typeof source === 'string' ? source : JSON.stringify(value, null, 2));
  }

  const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;
  const AUDIO_MIME = /^audio\/[a-z0-9.+-]+$/i;

  function readableContent(item) {
    if (item.type === 'text') return readableText(String(item.text || ''), null, 'Text');
    if (item.type === 'image' && IMAGE_MIME.test(item.mimeType || '') && BASE64.test(item.data || '')) {
      return ritem('Image · ' + item.mimeType, [{ id: 'image', text: 'Image', build: function () {
        return el('img', { className: 'rr-image', src: 'data:' + item.mimeType + ';base64,' + String(item.data).replace(/\s/g, ''), alt: 'Image returned by the tool' });
      } }], null);
    }
    if (item.type === 'audio' && AUDIO_MIME.test(item.mimeType || '') && BASE64.test(item.data || '')) {
      return ritem('Audio · ' + item.mimeType, [{ id: 'audio', text: 'Audio', build: function () {
        return el('audio', { controls: true, src: 'data:' + item.mimeType + ';base64,' + String(item.data).replace(/\s/g, '') });
      } }], null);
    }
    if (item.type === 'resource' && item.resource) return readableResource(item.resource, 'Embedded resource');
    if (item.type === 'resource_link') return linkCard(item);
    return dataItem(item, null, 'Content · ' + (item.type || 'unknown'));
  }

  function readableResource(item, label) {
    const head = el('div', { className: 'rr-resource-head' }, [icon('file'), el('span', { className: 'content-kind', text: label }),
      el('span', { className: 'mono grow', text: item.uri || '' })]);
    let body;
    if (typeof item.text === 'string') body = readableText(item.text, item.mimeType, 'Text');
    else if (typeof item.blob === 'string' && IMAGE_MIME.test(item.mimeType || '') && BASE64.test(item.blob)) {
      body = ritem('Image · ' + item.mimeType, [{ id: 'image', text: 'Image', build: function () {
        return el('img', { className: 'rr-image', src: 'data:' + item.mimeType + ';base64,' + item.blob.replace(/\s/g, ''), alt: 'Image resource ' + (item.uri || '') });
      } }], null);
    } else if (typeof item.blob === 'string') {
      body = emptyNote('Binary content, about ' + Math.round(item.blob.length * 3 / 4) + ' bytes. Raw JSON-RPC holds it as base64.');
    } else body = emptyNote('No text and no data.');
    return el('div', { className: 'rr-resource' }, [head, body]);
  }

  function linkCard(item) {
    const known = buildModel().resources.filter(function (resource) { return resource.uri === item.uri; })[0];
    const href = safeUrl(item.uri);
    const open = known ? el('button', { type: 'button', className: 'button small', text: 'Open', onclick: function () { go(hashOf('resources', item.uri)); } })
      : href ? el('a', { className: 'button small', href: href, target: '_blank', rel: 'noopener noreferrer', text: 'Open' }) : null;
    return el('div', { className: 'ritem' }, [
      el('div', { className: 'ritem-head' }, [el('span', { className: 'content-kind', text: 'Resource link' }),
        item.mimeType ? el('span', { className: 'tag', text: item.mimeType }) : null]),
      el('div', { className: 'ritem-body rr-link' }, [icon('file', 'row-icon'),
        el('div', { className: 'grow' }, [el('strong', { text: item.title || item.name || item.uri || 'Resource' }),
          el('span', { className: 'mono hint', text: item.uri || '' }), item.description ? el('p', { text: item.description }) : null]),
        open])
    ]);
  }

  // ------------------------------------------------------------------ JSON for people: tables and lists

  const READABLE_ROWS = 200;
  const READABLE_COLUMNS = 12;

  function humanKey(key) {
    const text = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : String(key);
  }

  function isPlainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
  function isScalar(value) { return value === null || typeof value !== 'object'; }

  function scalar(value, unit) {
    if (value === null || value === undefined) return el('span', { className: 'rd-null', text: 'null' });
    if (typeof value === 'boolean') return el('span', { className: 'rd-bool ' + (value ? 'yes' : 'no'), text: String(value) });
    if (typeof value === 'number') return el('span', { className: 'rd-num', text: String(value) + (unit ? ' ' + unit : '') });
    const text = String(value);
    if (!text) return el('span', { className: 'rd-null', text: 'empty' });
    const href = !/\s/.test(text) ? safeUrl(text) : null;
    if (href) return el('a', { className: 'rd-link', href: href, target: '_blank', rel: 'noopener noreferrer', text: text });
    if (text.indexOf('\n') >= 0) return markdown(text);
    return el('span', { className: 'rd-text', text: text + (unit ? ' ' + unit : '') });
  }

  /** The sibling X_units object that some APIs send for X, as { key: unit }. */
  function unitsFor(object, key) {
    const units = object[key + '_units'];
    return isPlainObject(units) ? units : null;
  }

  function readable(value, depth, units) {
    if (isScalar(value)) return scalar(value);
    if (depth > 5) return el('code', { className: 'rd-json', title: JSON.stringify(value), text: shorten(JSON.stringify(value), 300) });
    if (Array.isArray(value)) return readableArray(value, depth);
    const keys = Object.keys(value);
    if (!keys.length) return el('span', { className: 'rd-null', text: 'empty' });
    if (isColumnar(value, keys)) return columnTable(value, keys, units);
    const tbody = el('tbody');
    keys.slice(0, 500).forEach(function (key) {
      const base = key.replace(/_units$/, '');
      if (base !== key && isPlainObject(value[key]) && value[base] !== undefined && !isScalar(value[base])) return;
      const unit = units && typeof units[key] === 'string' ? units[key] : null;
      const item = value[key];
      if (isScalar(item) || (Array.isArray(item) && item.every(isScalar) && item.length <= 24)) {
        tbody.appendChild(el('tr', null, [el('th', { scope: 'row', title: key, text: humanKey(key) }),
          el('td', null, [isScalar(item) ? scalar(item, unit) : readable(item, depth + 1, null)])]));
        return;
      }
      // a nested object or a table gets the full width, under its name
      tbody.appendChild(el('tr', { className: 'rd-group' }, [el('th', { scope: 'rowgroup', colspan: '2', title: key }, [
        el('span', { text: humanKey(key) }),
        el('span', { className: 'rd-count', text: Array.isArray(item) ? item.length + (item.length === 1 ? ' item' : ' items') : '' })])]));
      tbody.appendChild(el('tr', { className: 'rd-block' }, [el('td', { colspan: '2' }, [readable(item, depth + 1, unitsFor(value, key))])]));
    });
    const table = el('table', { className: 'rd-kv' + (depth ? ' nested' : '') }, [tbody]);
    if (keys.length > 500) return el('div', null, [table, el('p', { className: 'rd-more', text: (keys.length - 500) + ' more keys: see JSON' })]);
    return table;
  }

  /** { time: [...], max: [...] } with lists of one length: a table with a column each. */
  function isColumnar(value, keys) {
    if (keys.length < 2) return false;
    let size = -1;
    return keys.every(function (key) {
      const column = value[key];
      if (!Array.isArray(column) || !column.length || !column.every(isScalar)) return false;
      if (size < 0) size = column.length;
      return column.length === size;
    });
  }

  function columnTable(value, keys, units) {
    const shown = keys.slice(0, READABLE_COLUMNS);
    const rows = value[keys[0]].length;
    const head = el('tr', null, shown.map(function (key) {
      const unit = units && typeof units[key] === 'string' ? units[key] : '';
      return el('th', { scope: 'col', title: key, text: humanKey(key) + (unit ? ' (' + unit + ')' : '') });
    }));
    const tbody = el('tbody');
    for (let row = 0; row < Math.min(rows, READABLE_ROWS); row++) {
      tbody.appendChild(el('tr', null, shown.map(function (key) {
        const cell = value[key][row];
        return el('td', { className: typeof cell === 'number' ? 'num' : null }, [scalar(cell)]);
      })));
    }
    return dataTable(head, tbody, rows, keys.length);
  }

  function dataTable(head, tbody, rows, columns) {
    const notes = [];
    if (rows > READABLE_ROWS) notes.push((rows - READABLE_ROWS) + ' more rows');
    if (columns > READABLE_COLUMNS) notes.push((columns - READABLE_COLUMNS) + ' more columns');
    return el('div', { className: 'rd-table' }, [
      el('div', { className: 'rd-scroll', tabindex: '0' }, [el('table', { className: 'rd-grid' }, [el('thead', null, [head]), tbody])]),
      notes.length ? el('p', { className: 'rd-more', text: 'Showing ' + Math.min(rows, READABLE_ROWS) + ' of ' + rows + ' rows · ' + notes.join(', ') + ': see JSON' }) : null
    ]);
  }

  /** A short text for a value inside a table cell. */
  function summary(value) {
    if (Array.isArray(value)) {
      if (value.every(isScalar)) return shorten(value.map(function (item) { return item === null ? 'null' : String(item); }).join(', '), 160);
      return value.length + (value.length === 1 ? ' item' : ' items');
    }
    return shorten(Object.keys(value).map(function (key) {
      const item = value[key];
      return key + ': ' + (isScalar(item) ? String(item) : Array.isArray(item) ? '[' + item.length + ']' : '{…}');
    }).join(' · '), 160);
  }

  function readableArray(list, depth) {
    if (!list.length) return el('span', { className: 'rd-null', text: 'empty list' });
    if (list.every(isScalar)) {
      if (list.length <= 24 && list.every(function (item) { return String(item).length <= 40; })) {
        return el('div', { className: 'rd-chips' }, list.map(function (item) { return el('span', { className: 'rd-chip' }, [scalar(item)]); }));
      }
      return el('ul', { className: 'rd-list' }, list.slice(0, READABLE_ROWS).map(function (item) { return el('li', null, [scalar(item)]); })
        .concat(list.length > READABLE_ROWS ? [el('li', { className: 'rd-more', text: (list.length - READABLE_ROWS) + ' more: see JSON' })] : []));
    }
    if (list.every(isPlainObject)) {
      const columns = [];
      list.forEach(function (item) {
        Object.keys(item).forEach(function (key) { if (columns.indexOf(key) < 0) columns.push(key); });
      });
      const shown = columns.slice(0, READABLE_COLUMNS);
      const head = el('tr', null, shown.map(function (key) { return el('th', { scope: 'col', title: key, text: humanKey(key) }); }));
      const tbody = el('tbody');
      list.slice(0, READABLE_ROWS).forEach(function (item) {
        tbody.appendChild(el('tr', null, shown.map(function (key) {
          const cell = item[key];
          if (cell === undefined) return el('td', { className: 'rd-absent', text: '—' });
          if (isScalar(cell)) return el('td', { className: typeof cell === 'number' ? 'num' : String(cell).length > 40 ? 'long' : null }, [scalar(cell)]);
          return el('td', { className: 'long', title: JSON.stringify(cell) }, [el('span', { className: 'rd-summary', text: summary(cell) })]);
        })));
      });
      return dataTable(head, tbody, list.length, columns.length);
    }
    return el('ol', { className: 'rd-list' }, list.slice(0, READABLE_ROWS).map(function (item) {
      return el('li', null, [readable(item, depth + 1, null)]);
    }));
  }

  // ------------------------------------------------------------------ JSON view

  function jsonTree(value) {
    const tree = el('div', { className: 'json', tabindex: '0' });
    tree.appendChild(jsonNode(value, null, 0, true));
    return tree;
  }

  function treeButtons(tree) {
    function toggleAll(open) {
      Array.prototype.forEach.call(tree.querySelectorAll('details'), function (node) { node.open = open; });
    }
    return [el('button', { type: 'button', className: 'button small ghost', text: 'Expand all', onclick: function () { toggleAll(true); } }),
      el('button', { type: 'button', className: 'button small ghost', text: 'Collapse all', onclick: function () { toggleAll(false); } })];
  }

  function jsonView(value, original) {
    const wrap = el('div', { className: 'content-item' });
    const copySource = original !== undefined ? String(original) : JSON.stringify(value, null, 2);
    const tree = jsonTree(value);
    wrap.appendChild(el('div', { className: 'toolbar' }, [el('span', { className: 'content-kind', text: 'JSON' })].concat(treeButtons(tree), [
      el('button', { type: 'button', className: 'button small ghost', text: 'Copy', onclick: function () { copyText(copySource, 'JSON'); } })])));
    wrap.appendChild(tree);
    return wrap;
  }

  function keyPart(key) {
    if (key === null) return null;
    return el('span', null, [el('span', { className: 'k', text: typeof key === 'number' ? String(key) : JSON.stringify(key) }), ': ']);
  }

  function primitive(value) {
    if (typeof value === 'string') return el('span', { className: 's', text: JSON.stringify(value) });
    if (typeof value === 'number') return el('span', { className: 'num', text: String(value) });
    return el('span', { className: 'lit', text: String(value) });
  }

  function jsonNode(value, key, depth, last) {
    const comma = last ? '' : ',';
    if (value === null || typeof value !== 'object') {
      return el('div', { className: 'line' }, [keyPart(key), primitive(value), comma]);
    }
    const array = Array.isArray(value);
    const keys = array ? null : Object.keys(value);
    const size = array ? value.length : keys.length;
    const open = array ? '[' : '{';
    const close = array ? ']' : '}';
    if (!size) return el('div', { className: 'line' }, [keyPart(key), open + close, comma]);
    const details = el('details');
    details.open = depth < 2 && size <= 100;
    details.appendChild(el('summary', null, [keyPart(key), open,
      el('span', { className: 'muted', text: ' ' + size + (array ? (size === 1 ? ' item ' : ' items ') : (size === 1 ? ' key ' : ' keys ')) })]));
    const limit = 500;
    if (array) {
      value.slice(0, limit).forEach(function (child, index) {
        details.appendChild(jsonNode(child, index, depth + 1, index === Math.min(value.length, limit) - 1 && value.length <= limit));
      });
      if (value.length > limit) details.appendChild(el('div', { className: 'line muted', text: '… ' + (value.length - limit) + ' more items (see Raw JSON-RPC)' }));
    } else {
      keys.slice(0, limit).forEach(function (name, index) {
        details.appendChild(jsonNode(value[name], name, depth + 1, index === keys.length - 1));
      });
      if (keys.length > limit) details.appendChild(el('div', { className: 'line muted', text: '… ' + (keys.length - limit) + ' more keys (see Raw JSON-RPC)' }));
    }
    details.appendChild(el('div', { className: 'line', text: close + comma }));
    return details;
  }

  // ------------------------------------------------------------------ Markdown

  /* markdown:begin
   * Markdown to DOM nodes, for answers people read. Text goes in only as text nodes and textContent, never as HTML,
   * so any HTML in an answer shows as text; links keep http and https only, images only data:image. It uses el(),
   * icon(), copyText() and highlighted() of this file and nothing else, so InspectorPageTest can run it alone.
   */
  const MD_LIMIT = 300000;
  const MD_DEPTH = 8;
  const MD_FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
  const MD_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const MD_RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const MD_QUOTE = /^ {0,3}> ?/;
  const MD_ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
  const MD_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
  const MD_TABLE_RULE = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;
  const MD_AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/y;
  const MD_BREAK = /<br\s*\/?>/iy;
  const MD_BARE = /https?:\/\/[^\s<]+/iy;
  const MD_TITLE = /[ \t]+(?:"([^"]*)"|'([^']*)')/y;
  const MD_TASK = /^\[([ xX])\][ \t]+/;

  /** An absolute http or https address, normalised; anything else (javascript:, data:, relative, ...) is null. */
  function safeUrl(raw) {
    const value = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!/^https?:/i.test(value)) return null;
    let url;
    try { url = new URL(value); } catch (e) { return null; }
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  }

  /** A data:image address in base64, the only image source the page's Content-Security-Policy lets load. */
  function safeImage(raw) {
    const value = String(raw || '').replace(/\s/g, '');
    return /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/i.test(value) ? value : null;
  }

  function markdown(source) {
    const root = el('div', { className: 'md' });
    const text = String(source === undefined || source === null ? '' : source);
    if (text.length > MD_LIMIT) {
      root.appendChild(el('pre', { className: 'code wrap', text: text }));
      return root;
    }
    mdBlocks(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), root, 0, false);
    return root;
  }

  function mdIndent(line) { return /^ */.exec(line)[0].length; }
  function mdBlank(line) { return /^\s*$/.test(line); }

  function mdItem(line) {
    const match = MD_ITEM.exec(line);
    if (!match) return null;
    const spaces = match[3].length > 4 || !match[4] ? 1 : match[3].length;
    const ordered = /\d/.test(match[2]);
    return { indent: match[1].length, ordered: ordered, start: ordered ? parseInt(match[2], 10) : 1,
      content: (match[3].length > 4 ? match[3].slice(1) : '') + match[4], contentIndent: match[1].length + match[2].length + spaces };
  }

  function mdCells(line) {
    let text = line.trim();
    if (text.charAt(0) === '|') text = text.slice(1);
    if (text.charAt(text.length - 1) === '|' && text.charAt(text.length - 2) !== '\\') text = text.slice(0, -1);
    const cells = [];
    let cell = '';
    let code = false;
    for (let at = 0; at < text.length; at++) {
      const ch = text.charAt(at);
      if (ch === '\\' && text.charAt(at + 1) === '|') { cell += '|'; at += 1; continue; }
      if (ch === '`') code = !code;
      if (ch === '|' && !code) { cells.push(cell.trim()); cell = ''; continue; }
      cell += ch;
    }
    cells.push(cell.trim());
    return cells;
  }

  function mdTableStart(lines, i) {
    return i + 1 < lines.length && lines[i].indexOf('|') >= 0 && lines[i + 1].indexOf('-') >= 0
      && MD_TABLE_RULE.test(lines[i + 1]) && mdCells(lines[i]).length === mdCells(lines[i + 1]).length;
  }

  function mdStartsBlock(lines, i) {
    const line = lines[i];
    return MD_FENCE.test(line) || MD_HEADING.test(line) || MD_RULE.test(line) || MD_QUOTE.test(line) || !!mdItem(line)
      || mdTableStart(lines, i);
  }

  /** Block structure. In a tight list item (tight) a paragraph's text goes straight into the item. */
  function mdBlocks(lines, parent, depth, tight) {
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (mdBlank(line)) { i += 1; continue; }
      const fence = MD_FENCE.exec(line);
      if (fence) {
        const closing = new RegExp('^ {0,3}' + (fence[2].charAt(0) === '`' ? '`' : '~') + '{' + fence[2].length + ',}[ \\t]*$');
        const code = [];
        i += 1;
        while (i < lines.length && !closing.test(lines[i])) {
          code.push(lines[i].slice(Math.min(fence[1].length, mdIndent(lines[i]))));
          i += 1;
        }
        i += 1;
        parent.appendChild(mdCode(code.join('\n'), fence[3]));
        continue;
      }
      const heading = MD_HEADING.exec(line);
      if (heading) {
        parent.appendChild(mdHeading(heading[1].length, heading[2] || ''));
        i += 1;
        continue;
      }
      if (MD_RULE.test(line)) {
        parent.appendChild(el('hr'));
        i += 1;
        continue;
      }
      if (MD_QUOTE.test(line)) {
        const quoted = [];
        while (i < lines.length && !mdBlank(lines[i]) && (MD_QUOTE.test(lines[i]) || !mdStartsBlock(lines, i))) {
          quoted.push(lines[i].replace(MD_QUOTE, ''));
          i += 1;
        }
        const quote = el('blockquote');
        if (depth < MD_DEPTH) mdBlocks(quoted, quote, depth + 1, false);
        else quote.textContent = quoted.join('\n');
        parent.appendChild(quote);
        continue;
      }
      if (mdItem(line)) {
        i = mdList(lines, i, parent, depth);
        continue;
      }
      if (mdTableStart(lines, i)) {
        i = mdTable(lines, i, parent);
        continue;
      }
      const paragraph = [line.replace(/^ +/, '')];
      let level = 0;
      i += 1;
      while (i < lines.length && !mdBlank(lines[i])) {
        const setext = MD_SETEXT.exec(lines[i]);
        if (setext) { level = setext[1].charAt(0) === '=' ? 1 : 2; i += 1; break; }
        if (mdStartsBlock(lines, i)) break;
        paragraph.push(lines[i].replace(/^ +/, ''));
        i += 1;
      }
      const text = paragraph.join('\n').replace(/[ \t]+$/, '');
      if (level) parent.appendChild(mdHeading(level, text));
      else if (tight) mdInline(text, parent, 0, false);
      else {
        const p = el('p');
        mdInline(text, p, 0, false);
        parent.appendChild(p);
      }
    }
  }

  /** Markdown # is the page's third level: the result itself is titled with an h2. */
  function mdHeading(level, text) {
    const heading = el('h' + Math.min(6, level + 2), { className: 'md-h md-h' + level });
    mdInline(text, heading, 0, false);
    return heading;
  }

  function mdList(lines, i, parent, depth) {
    const first = mdItem(lines[i]);
    const list = el(first.ordered ? 'ol' : 'ul');
    if (first.ordered && first.start !== 1) list.setAttribute('start', String(first.start));
    const bodies = [];
    let loose = false;
    while (i < lines.length) {
      const item = mdItem(lines[i]);
      if (!item || item.ordered !== first.ordered || MD_RULE.test(lines[i])) break;
      const body = [item.content];
      let gap = false;
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        if (mdBlank(next)) { body.push(''); gap = true; i += 1; continue; }
        const indent = mdIndent(next);
        if (indent >= item.contentIndent) {
          if (gap) loose = true;
          body.push(next.slice(item.contentIndent));
          gap = false;
          i += 1;
          continue;
        }
        if (indent > item.indent && mdItem(next)) {
          body.push(next.slice(indent));
          gap = false;
          i += 1;
          continue;
        }
        if (!gap && !mdStartsBlock(lines, i)) {
          body.push(next.replace(/^ +/, ''));
          i += 1;
          continue;
        }
        break;
      }
      while (body.length > 1 && body[body.length - 1] === '') body.pop();
      const after = i < lines.length ? mdItem(lines[i]) : null;
      if (gap && after && after.ordered === first.ordered) loose = true;
      bodies.push(body);
    }
    bodies.forEach(function (body) {
      const li = el('li');
      const task = MD_TASK.exec(body[0]);
      if (task) {
        const done = task[1] !== ' ';
        body[0] = body[0].slice(task[0].length);
        li.className = 'task';
        li.appendChild(el('span', { className: 'task-box' + (done ? ' done' : ''), 'aria-hidden': 'true', text: done ? '☑' : '☐' }));
        li.appendChild(el('span', { className: 'sr-only', text: done ? 'Done: ' : 'Not done: ' }));
      }
      if (depth < MD_DEPTH) mdBlocks(body, li, depth + 1, !loose);
      else li.appendChild(document.createTextNode(body.join('\n')));
      list.appendChild(li);
    });
    parent.appendChild(list);
    return i;
  }

  function mdTable(lines, i, parent) {
    const head = mdCells(lines[i]);
    const aligns = mdCells(lines[i + 1]).map(function (cell) {
      const left = cell.charAt(0) === ':';
      const right = cell.charAt(cell.length - 1) === ':';
      return left && right ? 'al-center' : right ? 'al-right' : null;
    });
    const headRow = el('tr');
    head.forEach(function (cell, index) {
      const th = el('th', { scope: 'col', className: aligns[index] });
      mdInline(cell, th, 0, false);
      headRow.appendChild(th);
    });
    const table = el('table', null, [el('thead', null, [headRow])]);
    const tbody = el('tbody');
    let rows = 0;
    i += 2;
    while (i < lines.length && !mdBlank(lines[i]) && lines[i].indexOf('|') >= 0) {
      const cells = mdCells(lines[i]);
      const tr = el('tr');
      head.forEach(function (unused, index) {
        const td = el('td', { className: aligns[index] });
        mdInline(cells[index] || '', td, 0, false);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
      rows += 1;
      i += 1;
    }
    if (rows) table.appendChild(tbody);
    parent.appendChild(el('div', { className: 'md-table', tabindex: '0' }, [table]));
    return i;
  }

  function mdCode(code, info) {
    const language = String(info || '').toLowerCase().replace(/[^a-z0-9_+#.-]/g, '');
    const block = el('code', { className: language ? 'language-' + language : null });
    if (language === 'json') block.appendChild(highlighted(code));
    else block.textContent = code;
    return el('div', { className: 'md-code' }, [
      el('div', { className: 'md-code-head' }, [el('span', { text: language || 'code' }),
        el('button', { type: 'button', className: 'card-action', 'aria-label': 'Copy the code', onclick: function () { copyText(code, 'Code'); } }, [icon('copy')])]),
      el('pre', { tabindex: '0' }, [block])
    ]);
  }

  /** The next run of exactly `ticks` backticks from `from`, or -1. */
  function mdTicks(text, ticks, from) {
    let at = text.indexOf(ticks, from);
    while (at >= 0) {
      let end = at + ticks.length;
      if (text.charAt(end) !== '`' && (at === from || text.charAt(at - 1) !== '`')) return at;
      while (text.charAt(end) === '`') end += 1;
      at = text.indexOf(ticks, end);
    }
    return -1;
  }

  /** *em*, **strong**, _em_, __strong__ and ~~del~~ that open at i: { tag, inner, end } or null. */
  function mdEmphasis(text, i) {
    const c = text.charAt(i);
    const double = text.charAt(i + 1) === c;
    if (c === '~' && !double) return null;
    const marker = double ? c + c : c;
    const start = i + marker.length;
    if (!text.charAt(start) || /\s/.test(text.charAt(start))) return null;
    if (c === '_' && /[A-Za-z0-9]/.test(text.charAt(i - 1))) return null;
    let from = start;
    while (from < text.length) {
      let close = text.indexOf(marker, from);
      if (close < 0) return null;
      let end = close + marker.length;
      if (double) {
        while (text.charAt(end) === c) { close += 1; end += 1; }
      } else if (text.charAt(end) === c) {
        while (text.charAt(end) === c) end += 1;
        from = end;
        continue;
      }
      if (close > start && !/\s/.test(text.charAt(close - 1)) && !(c === '_' && /[A-Za-z0-9]/.test(text.charAt(end)))) {
        return { tag: c === '~' ? 'del' : double ? 'strong' : 'em', inner: text.slice(start, close), end: end };
      }
      from = close + 1;
    }
    return null;
  }

  /** [label](address "title") opening at i: { label, href, title, end } or null. */
  function mdLinkAt(text, i) {
    const limit = Math.min(text.length, i + 2000);
    let level = 0;
    let j = i;
    for (; j < limit; j++) {
      const ch = text.charAt(j);
      if (ch === '\\') { j += 1; continue; }
      if (ch === '[') level += 1;
      else if (ch === ']') { level -= 1; if (!level) break; }
    }
    if (j >= limit || text.charAt(j + 1) !== '(') return null;
    let k = j + 2;
    while (text.charAt(k) === ' ') k += 1;
    let href = '';
    if (text.charAt(k) === '<') {
      const angle = text.indexOf('>', k);
      if (angle < 0) return null;
      href = text.slice(k + 1, angle);
      k = angle + 1;
    } else {
      let parens = 0;
      const stop = Math.min(text.length, k + 4000);
      while (k < stop) {
        const d = text.charAt(k);
        if (d === '\\' && k + 1 < text.length) { href += text.charAt(k + 1); k += 2; continue; }
        if (/\s/.test(d)) break;
        if (d === '(') parens += 1;
        else if (d === ')') { if (!parens) break; parens -= 1; }
        href += d;
        k += 1;
      }
    }
    MD_TITLE.lastIndex = k;
    const title = MD_TITLE.exec(text);
    if (title) k += title[0].length;
    while (text.charAt(k) === ' ') k += 1;
    if (text.charAt(k) !== ')') return null;
    return { label: text.slice(i + 1, j), href: href, title: title ? (title[1] !== undefined ? title[1] : title[2]) : null, end: k + 1 };
  }

  /** A link only to http or https, opened apart; any other address leaves just its text. */
  function mdLink(link, depth) {
    const href = safeUrl(link.href);
    const node = href ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', title: link.title || null })
      : el('span', { className: 'md-link-removed', title: link.title || null });
    if (link.plain || depth >= MD_DEPTH) node.textContent = link.label;
    else mdInline(link.label, node, depth + 1, true);
    return node;
  }

  function mdImage(image) {
    const src = safeImage(image.href);
    if (src) return el('img', { className: 'md-img', src: src, alt: image.label, title: image.title || null });
    const href = safeUrl(image.href);
    if (href) return el('a', { className: 'md-image-link', href: href, target: '_blank', rel: 'noopener noreferrer', text: image.label || 'Image' });
    return el('span', { text: image.label });
  }

  /** A bare address ends before trailing punctuation and an unmatched closing parenthesis. */
  function mdTrimUrl(url) {
    let out = url;
    for (;;) {
      let trimmed = out.replace(/[.,;:!?'"*_~]+$/, '');
      if (trimmed.charAt(trimmed.length - 1) === ')' && trimmed.split('(').length < trimmed.split(')').length) trimmed = trimmed.slice(0, -1);
      if (trimmed === out) return out;
      out = trimmed;
    }
  }

  function mdInline(text, parent, depth, inLink) {
    let buffer = '';
    function flush() {
      if (buffer) parent.appendChild(document.createTextNode(buffer));
      buffer = '';
    }
    function add(node) {
      flush();
      parent.appendChild(node);
    }
    let i = 0;
    let match;
    while (i < text.length) {
      const c = text.charAt(i);
      if (c === '\\') {
        const escaped = text.charAt(i + 1);
        if (escaped === '\n') { add(el('br')); i += 2; continue; }
        if (escaped && /[!-\/:-@\[-`{-~]/.test(escaped)) { buffer += escaped; i += 2; continue; }
      }
      if (c === '\n') {
        if (/ {2,}$/.test(buffer)) { buffer = buffer.replace(/ +$/, ''); add(el('br')); }
        else buffer = buffer.replace(/ +$/, '') + '\n';
        i += 1;
        continue;
      }
      if (c === '`') {
        const ticks = /`+/y;
        ticks.lastIndex = i;
        const run = ticks.exec(text)[0];
        const close = mdTicks(text, run, i + run.length);
        if (close >= 0) {
          let code = text.slice(i + run.length, close).replace(/\n/g, ' ');
          if (code.length > 2 && code.charAt(0) === ' ' && code.charAt(code.length - 1) === ' ' && code.trim()) code = code.slice(1, -1);
          add(el('code', { text: code }));
          i = close + run.length;
          continue;
        }
        buffer += run;
        i += run.length;
        continue;
      }
      if (c === '!' && text.charAt(i + 1) === '[') {
        const image = mdLinkAt(text, i + 1);
        if (image) { add(mdImage(image)); i = image.end; continue; }
      }
      if (c === '[' && !inLink) {
        const link = mdLinkAt(text, i);
        if (link) { add(mdLink(link, depth)); i = link.end; continue; }
      }
      if (c === '<') {
        MD_BREAK.lastIndex = i;
        match = MD_BREAK.exec(text);
        if (match) { add(el('br')); i += match[0].length; continue; }
        MD_AUTOLINK.lastIndex = i;
        match = inLink ? null : MD_AUTOLINK.exec(text);
        if (match) { add(mdLink({ label: match[1], href: match[1], plain: true }, depth)); i += match[0].length; continue; }
      }
      if ((c === 'h' || c === 'H') && !inLink && !/[A-Za-z0-9]/.test(text.charAt(i - 1))) {
        MD_BARE.lastIndex = i;
        match = MD_BARE.exec(text);
        if (match) {
          const url = mdTrimUrl(match[0]);
          add(mdLink({ label: url, href: url, plain: true }, depth));
          i += url.length;
          continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        const span = mdEmphasis(text, i);
        if (span) {
          const node = el(span.tag);
          if (depth < MD_DEPTH) mdInline(span.inner, node, depth + 1, inLink);
          else node.textContent = span.inner;
          add(node);
          i = span.end;
          continue;
        }
        if (text.charAt(i + 1) === c) {
          // a run of markers that opens nothing stays text as a whole
          let markers = i;
          while (text.charAt(markers) === c) markers += 1;
          buffer += text.slice(i, markers);
          i = markers;
          continue;
        }
      }
      buffer += c;
      i += 1;
    }
    flush();
  }
  /* markdown:end */

  // ------------------------------------------------------------------ start

  function loadManifest() {
    const options = { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: timeLimit(PAGE_TIME_LIMIT_MS) };
    return fetch(manifestUrl, options).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (manifest) {
      state.manifest = manifest && typeof manifest === 'object' ? manifest : null;
      state.docsHidden = !state.manifest;
    }, function () {
      state.manifest = null;
      state.docsHidden = true;
    });
  }

  function start() {
    byId('endpoint').value = endpoint;
    applyTheme();
    if (themeQuery && themeQuery.addEventListener) themeQuery.addEventListener('change', applyTheme);
    byId('theme-toggle').addEventListener('click', function () {
      themeChosen = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme();
    });

    if (config.auth !== 'none') {
      byId('auth-field').hidden = false;
      byId('auth-label').textContent = config.auth === 'apikey' ? 'API key' : 'Bearer token';
      if (config.auth === 'apikey') {
        byId('auth-hint').textContent = 'Sent as the ' + config.authHeader + ' header. Kept in this tab\'s memory only; never stored, gone when you reload.';
      }
      byId('auth-value').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); connect(); } });
      byId('auth-reveal').addEventListener('click', function () {
        const input = byId('auth-value');
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        this.textContent = show ? 'Hide' : 'Show';
        this.setAttribute('aria-pressed', show ? 'true' : 'false');
      });
    } else {
      byId('auth-none').hidden = false;
    }
    // A page restored from the back-forward cache keeps its fields; the key must not survive that either.
    window.addEventListener('pagehide', function () { const input = byId('auth-value'); if (input) input.value = ''; });

    byId('connect-open').addEventListener('click', openConnect);
    byId('connect').addEventListener('click', connect);
    byId('connect-cancel').addEventListener('click', closeConnect);
    byId('connect-close').addEventListener('click', closeConnect);
    byId('disconnect').addEventListener('click', disconnect);
    byId('endpoint-copy').addEventListener('click', function () { copyText(endpoint, 'Endpoint'); });
    byId('connect-dialog').addEventListener('click', function (event) { if (event.target === this) closeConnect(); });

    const search = byId('search');
    search.addEventListener('input', function () { state.query = this.value; renderNav(); });
    search.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { this.value = ''; state.query = ''; renderNav(); }
      if (event.key === 'Enter') {
        const first = byId('nav').querySelector('.nav-item');
        if (first) go(first.getAttribute('data-hash'));
      }
    });
    document.addEventListener('keydown', function (event) {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if ((event.key === 'k' || event.key === 'K') && (event.ctrlKey || event.metaKey)) { event.preventDefault(); search.focus(); search.select(); }
      else if (event.key === '/' && !typing) { event.preventDefault(); search.focus(); }
    });
    window.addEventListener('hashchange', function () { renderRoute(false); });

    loadManifest().then(function () {
      byId('open-json').hidden = state.docsHidden;
      const server = (state.manifest && state.manifest.server) || {};
      if (server.title) byId('server-title').textContent = server.title;
      setPhase('idle');
      renderRoute(true);
      checkHealth();
    });
  }

  start();
})();
