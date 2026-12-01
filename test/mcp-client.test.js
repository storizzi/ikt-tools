'use strict';
// runtime/mcp.js — the MCP test client, against a local stub server.
//
// The client exists so a consumer can prove its MCP tools WORK end to end, not
// just that their metadata looks right. So it has to handle what a real
// Streamable HTTP server does: answer over SSE or plain JSON, hand out a session
// id on initialize and expect it back, page tools/list, and report a tool's own
// failure (isError) differently from a protocol failure (a JSON-RPC error).
const http = require('http');
const { createMcpClient } = require('../runtime/mcp');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const seen = [];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    seen.push({ method: req.method, session: req.headers['mcp-session-id'] || null, auth: req.headers.authorization || null, body: raw ? JSON.parse(raw) : null });
    if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
    const msg = JSON.parse(raw);
    if (!msg.id) { res.writeHead(202); return res.end(); } // a notification
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    if (msg.method === 'initialize') {
      // SSE, the way the MCP SDK's server answers by default.
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
      return res.end(`event: message\ndata: ${JSON.stringify(reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } }))}\n\n`);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (msg.method === 'tools/list') {
      const page = msg.params && msg.params.cursor
        ? { tools: [{ name: 'b', inputSchema: { type: 'object', properties: { y: {}, x: {} } } }] }
        : { tools: [{ name: 'a', inputSchema: { type: 'object', properties: {} } }], nextCursor: 'p2' };
      return res.end(JSON.stringify(reply(page)));
    }
    if (msg.method === 'tools/call') {
      const { name, arguments: args } = msg.params;
      if (name === 'missing') return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Tool missing not found' } }));
      if (name === 'refuse') return res.end(JSON.stringify(reply({ isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 403, code: 'NOPE', error: 'no' }) }] })));
      return res.end(JSON.stringify(reply({ content: [{ type: 'text', text: JSON.stringify({ echo: args }) }] })));
    }
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no method' } }));
  });
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const mcp = createMcpClient({ url, token: 'tok' });

  const tools = await mcp.tools();
  check('initialize over SSE yields a session', mcp.sessionId === 'sess-1');
  check('tools/list follows nextCursor across pages', tools.map((t) => t.name).join(',') === 'a,b', tools.map((t) => t.name).join(','));
  check('the session id is sent on every request after initialize', seen.slice(1).every((s) => s.session === 'sess-1'));
  check('the initialized notification is sent', seen.some((s) => s.body && s.body.method === 'notifications/initialized'));
  check('the bearer token is sent', seen.every((s) => s.auth === 'Bearer tok'));
  check('toolInputs lists a tool\'s input names, sorted', JSON.stringify(await mcp.toolInputs('b')) === '["x","y"]');

  const ok = await mcp.call('echo', { n: 1 });
  check('a successful call parses its JSON text into data', !ok.isError && ok.data && ok.data.echo.n === 1);

  const refused = await mcp.call('refuse', {});
  check('a tool failure is returned, not thrown', refused.isError === true);
  check('...with the error body parsed', refused.data && refused.data.code === 'NOPE');

  let rpcErr = null;
  try { await mcp.call('missing', {}); } catch (e) { rpcErr = e; }
  check('a JSON-RPC error is thrown with rpcError attached', rpcErr && rpcErr.rpcError && rpcErr.rpcError.code === -32602);

  const initsBefore = seen.filter((s) => s.body && s.body.method === 'initialize').length;
  await mcp.tools();
  check('the session and tool list are reused', seen.filter((s) => s.body && s.body.method === 'initialize').length === initsBefore);

  await mcp.close();
  check('close() ends the session with DELETE', seen[seen.length - 1].method === 'DELETE' && mcp.sessionId === null);

  server.close();
  if (failures) { console.error(`\nmcp-client: ${failures} failed`); process.exit(1); }
  console.log('\nmcp-client: all passed');
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
