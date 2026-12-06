'use strict';
// Python API suites: `suite` files compiled with lang 'python' and EXECUTED on
// runtime/python/ikt_api.py against a real (stdlib) HTTP server — the
// generated module's `from helpers.test_framework import …` contract, the
// before/after semantics of runtime/node.js, attribute access on JSON
// responses and assert.statusError on an HttpError.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ikt = require('../src');

const RUNTIME = path.join(__dirname, '..', 'runtime', 'python');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

if (spawnSync('python3', ['--version']).error) {
  console.log('api-python: python3 not on PATH — skipped');
  process.exit(0);
}

const ACTIONS = [
  { id: 'notes-list', version: '1.0.0', method: 'GET', path: '/notes', pathParams: [], hasBody: false },
  { id: 'notes-create', version: '1.0.0', method: 'POST', path: '/notes', pathParams: [], hasBody: true },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-api-py-'));
fs.mkdirSync(path.join(tmp, 'helpers'));
fs.mkdirSync(path.join(tmp, 'generated'));
// The consumer's half of the contract: a re-export.
fs.writeFileSync(path.join(tmp, 'helpers', 'test_framework.py'),
  `import sys\nsys.path.insert(0, ${JSON.stringify(RUNTIME)})\nfrom ikt_api import *  # noqa\n`);
fs.writeFileSync(path.join(tmp, 'helpers', '__init__.py'), '');
// The host: a tiny JSON server, one per suite, behind run_modules' context.
fs.writeFileSync(path.join(tmp, 'host.py'), `
import contextlib, json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
sys.path.insert(0, ${JSON.stringify(RUNTIME)})
import ikt_api

class Events(list):
    push = list.append   # what the .ikt source calls

EVENTS = Events()

class H(BaseHTTPRequestHandler):
    notes = []
    def log_message(self, *a): pass
    def _send(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_GET(self):
        self._send(200, {"notes": H.notes, "items": len(H.notes), "values": ["v"]}) if self.path == "/notes" else self._send(404, {"error": "no such route"})
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if not body.get("text"):
            return self._send(400, {"error": "text is required"})
        H.notes.append({"text": body["text"]}); self._send(200, {"ok": True, "count": len(H.notes)})

@contextlib.contextmanager
def context(name):
    H.notes = []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    EVENTS.append("up " + name)
    try:
        yield {"client": ikt_api.JsonClient(f"http://127.0.0.1:{srv.server_port}"), "events": EVENTS}
    finally:
        srv.shutdown(); EVENTS.append("down " + name)

results = ikt_api.run_modules(sys.argv[1:], context)
print(json.dumps({"results": [r._asdict() for r in results], "events": EVENTS}))
`);

function compile(name, src) {
  const r = ikt.compile(src, { lang: 'python', actions: ACTIONS });
  if (r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
  const out = path.join(tmp, 'generated', `${name}.py`);
  fs.writeFileSync(out, r.code);
  return out;
}

const good = compile('notes', `
suite notes {
  state made

  before {
    ctx.events.push("before")
    res = client.post("/notes", { text: "first" })
    state.made = res.count
  }

  after {
    ctx.events.push("after")
  }

  test "a created note is listed" [notes-list] {
    list = client.get("/notes")
    assert.equal(state.made, 1, "the before hook ran once")
    assert.equal(list.notes[0].text, "first")
  }

  test "dict-method keys and array methods read as in node" [notes-list] {
    list = client.get("/notes")
    assert.equal(list.items, 1, "items is the JSON field, not dict.items")
    assert.equal(list.values[0], "v")
    assert.equal(list.notes.map(n => n.text)[0], "first")
    assert.equal(list.notes.find(n => n.text == "first").text, "first")
    assert.equal(list.notes.find(n => n.text == "nope"), null)
    assert.equal(len(list.notes.filter(n => n.text == "nope")), 0)
    assert.ok(list.notes.some(n => n.text == "first"))
    assert.ok(list.notes.map(n => n.text).includes("first"))
    again = client.post("/notes", list.notes[0])
    assert.equal(again.count, 2, "a response object posts back as JSON")
  }

  test "a missing field is a 400" [notes-create] {
    assert.throws "an empty note is refused" {
      client.post("/notes", {})
    } catch (err) { assert.statusError(err, 400) }
  }

  test "an unknown route is a 404 through the generic call" [notes-list] {
    assert.throws {
      client.http("GET", "/nowhere", null)
    } catch (err) { assert.statusError(err, 404) }
  }

  test "a failing assertion is reported, not raised" [notes-list] {
    assert.equal(len(client.get("/notes").notes), 99, "deliberately wrong")
  }
}
`);

const broken = compile('broken', `
suite broken {
  before {
    client.get("/nowhere")
  }

  after {
    ctx.events.push("broken after")
  }

  test "never runs" [notes-list] {
    assert.ok(true)
  }
}
`);

console.log('api-python: suites run on runtime/python/ikt_api.py');
const run = spawnSync('python3', [path.join(tmp, 'host.py'), good, broken], { encoding: 'utf8' });
let out;
try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch (e) {
  check('the host produced results', false, run.stdout + run.stderr);
  process.exit(1);
}
const by = Object.fromEntries(out.results.map(r => [`${r.unit} › ${r.test}`, r]));
check('a created note is listed (before ran once, JSON reads as attributes)',
  by['notes › a created note is listed']?.ok, JSON.stringify(by['notes › a created note is listed']));
check('dict-method keys read as JSON fields; arrays have map/filter/find/some/includes; an Obj posts back',
  by['notes › dict-method keys and array methods read as in node']?.ok,
  JSON.stringify(by['notes › dict-method keys and array methods read as in node']));
check('assert.statusError matches an HttpError status (400)',
  by['notes › a missing field is a 400']?.ok, JSON.stringify(by['notes › a missing field is a 400']));
check('the generic client.http raises for a 404',
  by['notes › an unknown route is a 404 through the generic call']?.ok);
const wrong = by['notes › a failing assertion is reported, not raised'];
check('a failing assertion is a failed result with its message',
  wrong && !wrong.ok && wrong.detail.startsWith('deliberately wrong'), JSON.stringify(wrong));
check('a failed before hook is reported once and skips the suite',
  by['broken › (before)'] && !by['broken › (before)'].ok && !by['broken › never runs'],
  JSON.stringify(out.results.filter(r => r.unit === 'broken')));
check('the before hook error names the status', (by['broken › (before)']?.detail || '').includes('404'));
check('each suite gets its own context, set up and torn down, after hooks always run',
  JSON.stringify(out.events) === JSON.stringify(
    ['up notes', 'before', 'after', 'down notes', 'up broken', 'broken after', 'down broken']),
  JSON.stringify(out.events));

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`api-python: ${failures} failed`); process.exit(1); }
console.log('api-python: ok');
