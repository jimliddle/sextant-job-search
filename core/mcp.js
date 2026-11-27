// Minimal MCP client over Streamable HTTP (request/response only).
// Works in browsers and Node 20+ (uses global fetch). Enough for calling tools on
// a remote MCP server such as HasData's Indeed server.

const CLIENT_INFO = { name: 'sextant', version: '1.0.0' };
const PROTOCOL_VERSION = '2025-06-18';
const MAX_RESPONSE_CHARS = 5_000_000; // refuse absurdly large replies

export class McpError extends Error {
  constructor(message, { code, network } = {}) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.network = !!network;
  }
}

function parseSse(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      /* ignore keep-alive or partial events */
    }
  }
  return out;
}

export class McpHttpClient {
  /**
   * @param {string} url      MCP endpoint
   * @param {object} headers  extra headers, e.g. { 'x-api-key': '…' }
   * @param {object} opts     { signal, fetchImpl }
   */
  constructor(url, headers = {}, { signal, fetchImpl } = {}) {
    this.url = url;
    this.headers = headers;
    this.signal = signal;
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
    this.sessionId = null;
    this.protocolVersion = null;
    this.nextId = 1;
  }

  async _post(body) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.headers,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) headers['MCP-Protocol-Version'] = this.protocolVersion;

    let res;
    try {
      res = await this.fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body), signal: this.signal });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new McpError(`Could not reach ${new URL(this.url).host}`, { network: true });
    }
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    return res;
  }

  async request(method, params) {
    const id = this.nextId++;
    const res = await this._post({ jsonrpc: '2.0', id, method, params });
    if (res.status === 401 || res.status === 403) throw new McpError('The MCP server rejected the API key', { code: res.status });
    if (!res.ok) {
      const t = (await res.text()).slice(0, 200);
      throw new McpError(`MCP server returned ${res.status}${t ? `: ${t}` : ''}`, { code: res.status });
    }
    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    if (text.length > MAX_RESPONSE_CHARS) throw new McpError('The MCP server sent an unexpectedly large reply.');
    const messages = type.includes('text/event-stream') ? parseSse(text) : [JSON.parse(text)].flat();
    const reply = messages.find((m) => m && m.id === id);
    if (!reply) throw new McpError(`No reply to ${method} from the MCP server`);
    if (reply.error) throw new McpError(reply.error.message || `MCP error on ${method}`, { code: reply.error.code });
    return reply.result;
  }

  async notify(method, params) {
    const res = await this._post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    await res.text().catch(() => {});
  }

  async connect() {
    const result = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    this.protocolVersion = result?.protocolVersion || PROTOCOL_VERSION;
    await this.notify('notifications/initialized');
    return result;
  }

  async listTools() {
    return (await this.request('tools/list', {}))?.tools || [];
  }

  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args });
  }

  async close() {
    if (!this.sessionId) return;
    try {
      await this.fetch(this.url, { method: 'DELETE', headers: { ...this.headers, 'Mcp-Session-Id': this.sessionId } });
    } catch {
      /* best effort */
    }
  }
}

/** Pull the JSON payload out of a tools/call result (structuredContent or a text block). */
export function toolJson(result) {
  if (result?.isError) {
    const msg = (result.content || []).map((c) => c.text).filter(Boolean).join(' ') || 'tool error';
    throw new McpError(msg.slice(0, 300));
  }
  if (result?.structuredContent) return result.structuredContent.json ?? result.structuredContent;
  const text = (result?.content || []).find((c) => c.type === 'text')?.text;
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed?.json ?? parsed;
}
