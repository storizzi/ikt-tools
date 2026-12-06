// The to-do app: an in-memory JSON API plus one web page (public/index.html)
// that uses the same API. Node built-ins only.
//
//   node server.js [port]     start it on its own and open the printed address
//
// Every test kind in this folder runs against this one server (run.js starts it).
//
//   GET    /api/todos                 every todo
//   POST   /api/todos                 { title, due? }  -> 201 the new todo (400 if the title is bad)
//   GET    /api/todos/{id}            one todo         (404 if there is no such id)
//   POST   /api/todos/{id}/complete   mark it done     (404 ...)
//   DELETE /api/todos/{id}            remove it        (404 ...)
//   GET    /api/summary               { total, done, open }
//   POST   /api/tidy                  202, then removes done todos a moment later
//                                     (something a test has to wait for)
const fs = require('fs');
const http = require('http');
const path = require('path');
const rules = require('./rules/todo_rules');

const PAGE = path.join(__dirname, 'public', 'index.html');

function createServer() {
  const todos = new Map();
  let next = 1;
  // What a client sees: the stored todo plus its label, worked out now.
  const view = (t) => ({ ...t, label: rules.dueLabel(t.due, t.done) });

  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const url = req.url.split('?')[0];

      if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(PAGE));
      }
      if (url === '/api/summary' && req.method === 'GET') return send(200, rules.summary([...todos.values()]));
      if (url === '/api/tidy' && req.method === 'POST') {
        setTimeout(() => { for (const [id, t] of todos) if (t.done) todos.delete(id); }, 300);
        return send(202, { tidying: true });
      }
      if (url === '/api/todos') {
        if (req.method === 'GET') return send(200, [...todos.values()].map(view));
        if (req.method === 'POST') {
          let input;
          try { input = JSON.parse(body || '{}'); } catch { return send(400, { error: 'body is not JSON' }); }
          let title;
          try { title = rules.cleanTitle(input.title); } catch (e) { return send(400, { error: e.message }); }
          const due = input.due ? String(input.due).slice(0, 10) : null;
          const todo = { id: String(next++), title, done: false, due };
          todos.set(todo.id, todo);
          return send(201, view(todo));
        }
      }
      const m = url.match(/^\/api\/todos\/([^/]+)(\/complete)?$/);
      if (m) {
        const todo = todos.get(decodeURIComponent(m[1]));
        if (!todo) return send(404, { error: 'no such todo' });
        if (m[2] && req.method === 'POST') { todo.done = true; return send(200, view(todo)); }
        if (!m[2] && req.method === 'GET') return send(200, view(todo));
        if (!m[2] && req.method === 'DELETE') { todos.delete(todo.id); return send(200, { deleted: todo.id }); }
      }
      send(404, { error: 'no such route' });
    });
  });
}

module.exports = { createServer };

if (require.main === module) {
  const server = createServer().listen(Number(process.argv[2]) || 3000, () => {
    console.log(`to-do app on http://localhost:${server.address().port}/`);
  });
}
