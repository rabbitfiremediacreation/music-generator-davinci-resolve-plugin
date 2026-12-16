// Minimal MCP client for Streamable HTTP (JSON-RPC over POST, JSON or SSE answers).
// Runs in the Electron main process only: the Music Generator server rejects
// requests that carry a browser Origin header, and the token must never reach the page.
'use strict';

const PROTOCOL_VERSION = '2025-06-18';

class McpError extends Error {}

class McpClient {
  constructor(url, authorization) {
    this.url = url;
    this.authorization = authorization;
    this.sessionId = null;
    this.protocolVersion = null;
    this.nextId = 1;
    this.initialized = false;
  }

  headers() {
    const h = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: this.authorization,
    };
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) h['MCP-Protocol-Version'] = this.protocolVersion;
    return h;
  }

  async post(body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(this.url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (err) {
      if (err.name === 'AbortError') throw new McpError('Zeitüberschreitung bei der Music-Generator-App');
      throw new McpError('Music-Generator-App nicht erreichbar. Läuft sie und ist MCP aktiv?');
    } finally {
      clearTimeout(timer);
    }
  }

  async rpc(method, params, { notification = false, timeoutMs = 60000, retried = false } = {}) {
    const body = { jsonrpc: '2.0', method };
    if (params !== undefined) body.params = params;
    const id = notification ? undefined : this.nextId++;
    if (!notification) body.id = id;

    const res = await this.post(body, timeoutMs);
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;

    if (res.status === 401 || res.status === 403) {
      throw new McpError('Zugang abgelehnt. Bitte die MCP-Konfiguration neu einfügen.');
    }
    if (res.status === 404 && this.sessionId && !retried && method !== 'initialize') {
      // Session expired (e.g. app restarted): start over once.
      this.reset();
      await this.init();
      return this.rpc(method, params, { notification, timeoutMs, retried: true });
    }
    if (notification) return null;
    if (!res.ok) {
      throw new McpError(`MCP-Fehler HTTP ${res.status}`);
    }

    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    let message;
    if (type.includes('text/event-stream')) {
      message = parseSse(text).find((m) => m && m.id === id);
    } else {
      message = text ? JSON.parse(text) : null;
    }
    if (!message) throw new McpError('Leere Antwort der Music-Generator-App');
    if (message.error) throw new McpError(message.error.message || 'MCP-Fehler');
    return message.result;
  }

  reset() {
    this.sessionId = null;
    this.protocolVersion = null;
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    const result = await this.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'music-generator-resolve', version: '0.1.0' },
    }, { timeoutMs: 10000 });
    this.protocolVersion = (result && result.protocolVersion) || PROTOCOL_VERSION;
    this.initialized = true;
    await this.rpc('notifications/initialized', undefined, { notification: true, timeoutMs: 10000 });
  }

  async callTool(name, args = {}, timeoutMs = 60000) {
    await this.init();
    const result = await this.rpc('tools/call', { name, arguments: args }, { timeoutMs });
    const text = (result && Array.isArray(result.content))
      ? result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
      : '';
    if (result && result.isError) {
      throw new McpError(`${name}: ${text || 'Fehler'}`);
    }
    if (result && result.structuredContent) {
      return result.structuredContent.result !== undefined
        ? result.structuredContent.result
        : result.structuredContent;
    }
    try { return JSON.parse(text); } catch { return text; }
  }
}

function parseSse(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* ignore keep-alives */ }
  }
  return out;
}

module.exports = { McpClient, McpError };
