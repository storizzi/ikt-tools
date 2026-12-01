'use strict';
/**
 * A minimal MCP (Model Context Protocol) client for tests, over Streamable HTTP.
 *
 * WHY: a check on an MCP server's tool METADATA says nothing about whether a
 * tool call works. A server can advertise a parameter it never sends, send a
 * body its API rejects, or drop the error code an agent needs — and every
 * manifest test still passes. The only proof is to connect the way an agent
 * does, list the tools, and call them. This is that client, small enough to
 * need no SDK, so any IKT consumer can put one on its test context.
 *
 * USE (node runtime): the consumer attaches one to `ctx`, and suites call it
 * through `ctx.mcp`, exactly like `ctx.probe`:
 *
 *   const { createMcpClient } = require('ikt-tools/runtime/mcp');
 *   ctx.mcp = createMcpClient({ url: `${baseUrl}/mcp`, token: apiKey, insecure: true });
 *
 *   # in .ikt
 *   tools = ctx.mcp.tools()
 *   r = ctx.mcp.call("delete_item", { id: itemId })
 *   assert.strictEqual(r.isError, true)
 *   assert.strictEqual(r.data.code, "AGENT_PERMANENT_DELETE_REFUSED")
 *
 * The session opens lazily on first use (initialize, then the `initialized`
 * notification) and is reused; close() ends it. Responses may be plain JSON or
 * an SSE stream (`text/event-stream`) — both are handled, since a Streamable
 * HTTP server may answer either way.
 *
 * call() never throws for a TOOL failure: an MCP tool reports failure inside a
 * successful response (`isError: true`), and that is the thing a test asserts
 * on. It throws only for a protocol failure (HTTP error, JSON-RPC error such as
 * an unknown tool or arguments the tool's schema rejects), with the JSON-RPC
 * error attached as `err.rpcError`.
 */
const http = require('http');
const https = require('https');

const DEFAULT_PROTOCOL = '2025-03-26';

/**
 * @param {object} options
 * @param {string} options.url            The server's MCP endpoint, e.g. https://localhost:3213/mcp
 * @param {string} [options.token]        Sent as `Authorization: Bearer <token>`
 * @param {object} [options.headers]      Extra request headers
 * @param {boolean} [options.insecure]    Accept a self-signed / local CA certificate
 * @param {number} [options.timeoutMs]    Per-request timeout (default 30000)
 * @param {string} [options.protocolVersion]
 * @param {{name: string, version: string}} [options.clientInfo]
 */
function createMcpClient(options = {}) {
  if (!options.url) throw new Error('createMcpClient: url is required');
  const endpoint = new URL(options.url);
  const transport = endpoint.protocol === 'https:' ? https : http;
  const agent = endpoint.protocol === 'https:' && options.insecure
    ? new https.Agent({ rejectUnauthorized: false })
    : undefined;
  const timeoutMs = options.timeoutMs || 30000;
  const protocolVersion = options.protocolVersion || DEFAULT_PROTOCOL;
  const clientInfo = options.clientInfo || { name: 'ikt', version: '1.0.0' };

  let sessionId = null;
  let connecting = null;
  let nextId = 1;
  let toolCache = null;

  function request(method, payload) {
    const body = payload === undefined ? null : JSON.stringify(payload);
    const headers = {
      Accept: 'application/json, text/event-stream',
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      ...(options.headers || {}),
    };
    return new Promise((resolve, reject) => {
      const req = transport.request({
        hostname: endpoint.hostname,
        port: endpoint.port,
        path: `${endpoint.pathname}${endpoint.search}`,
        method,
        headers,
        agent,
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`MCP ${method} timed out after ${timeoutMs}ms`)));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  /** JSON-RPC messages in a response body, whether JSON or an SSE stream. */
  function parseMessages(res) {
    const type = String(res.headers['content-type'] || '');
    if (!res.text.trim()) return [];
    if (type.includes('text/event-stream')) {
      const messages = [];
      for (const event of res.text.split(/\r?\n\r?\n/)) {
        const data = event.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) messages.push(JSON.parse(data));
      }
      return messages;
    }
    const parsed = JSON.parse(res.text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  async function rpc(method, params) {
    const id = nextId++;
    const res = await request('POST', { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    if (res.status >= 400) {
      const err = new Error(`MCP ${method} failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    if (!sessionId && res.headers['mcp-session-id']) sessionId = res.headers['mcp-session-id'];
    const reply = parseMessages(res).find((m) => m && m.id === id);
    if (!reply) throw new Error(`MCP ${method}: no response to request ${id}`);
    if (reply.error) {
      const err = new Error(`MCP ${method} error ${reply.error.code}: ${reply.error.message}`);
      err.rpcError = reply.error;
      throw err;
    }
    return reply.result;
  }

  async function connect() {
    if (sessionId) return;
    if (!connecting) {
      connecting = (async () => {
        await rpc('initialize', { protocolVersion, capabilities: {}, clientInfo });
        const note = await request('POST', { jsonrpc: '2.0', method: 'notifications/initialized' });
        if (note.status >= 400) throw new Error(`MCP initialized notification failed: HTTP ${note.status}`);
      })().catch((err) => { connecting = null; throw err; });
    }
    await connecting;
  }

  return {
    get sessionId() { return sessionId; },

    connect,

    /** Every tool the server lists (all pages), cached for the session. */
    async tools() {
      await connect();
      if (!toolCache) {
        const all = [];
        let cursor;
        do {
          const page = await rpc('tools/list', cursor ? { cursor } : {});
          all.push(...(page.tools || []));
          cursor = page.nextCursor;
        } while (cursor);
        toolCache = all;
      }
      return toolCache;
    },

    /** One tool by name, or null. */
    async tool(name) {
      return (await this.tools()).find((t) => t.name === name) || null;
    },

    /** The input property names a tool advertises (its inputSchema), sorted. */
    async toolInputs(name) {
      const tool = await this.tool(name);
      if (!tool) throw new Error(`MCP tool not listed: ${name}`);
      return Object.keys((tool.inputSchema && tool.inputSchema.properties) || {}).sort();
    },

    /**
     * Call a tool. Returns { isError, text, data, content, result }: `text` joins
     * the text content, `data` is that text parsed as JSON when it is JSON.
     */
    async call(name, args = {}) {
      await connect();
      const result = await rpc('tools/call', { name, arguments: args });
      const content = result.content || [];
      const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return { isError: result.isError === true, text, data, content, result };
    },

    /** End the session (best effort). */
    async close() {
      if (!sessionId) return;
      try { await request('DELETE'); } catch { /* the session expires anyway */ }
      sessionId = null;
      connecting = null;
      toolCache = null;
    },
  };
}

module.exports = { createMcpClient };
