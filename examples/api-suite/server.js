// A tiny in-memory todo API — stands in for your real server.
const http = require('http');
const todos = new Map();
let next = 1;
module.exports = () => http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const m = req.url.match(/^\/todos(?:\/(\w+))?$/);
    if (!m) return send(404, { error: 'not found' });
    if (req.method === 'POST' && !m[1]) {
      const t = { id: String(next++), title: JSON.parse(body).title, done: false };
      todos.set(t.id, t);
      return send(201, t);
    }
    if (req.method === 'GET' && m[1]) return todos.has(m[1]) ? send(200, todos.get(m[1])) : send(404, { error: 'no such todo' });
    send(405, { error: 'method not allowed' });
  });
});
