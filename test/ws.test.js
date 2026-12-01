'use strict';
// WebSocket tests: `ws.connect/send/close/received` and `expect [no] sock
// { shape } [within ms]` in a suite compile to the runner's ctx.ws, else IKT's
// own client (runtime/ws.js; runtime/python/ikt_ws.py), awaited in node. Run
// here, node and python alike, against a small RFC 6455 server in this process:
// a reply is found by shape past other messages, a test's sockets are closed
// when it ends and a before hook's when the suite does, a refused handshake
// throws, a socket the server closes fails an expect saying so, and the two
// failures say what arrived. Bash cannot reach a socket and says so.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

const ACTIONS = [{ id: 'sync', version: '1.0.0', method: 'GET', path: '/sync', pathParams: [], hasBody: false }];
const SUITE = `
suite live {
  state sock

  before {
    state.sock = ws.connect(ctx.url, { headers: { Authorization: "Bearer good" } })
    hello = expect state.sock { type: "hello" } within 2000
  }

  test "a reply is found by its shape, past other messages" [sync] {
    ws.send(state.sock, { type: "subscribe", itemId: "A" })
    snap = expect state.sock { type: "snapshot", itemId: "A" } within 2000
    assert.equal(snap.rows, [1, 2])
    noise = expect state.sock { type: "noise" }
    assert.equal(noise.n, 1)
    assert.equal(len(ws.received(state.sock)), 3)
  }

  test "expect no passes when nothing matches in the window" [sync] {
    ws.send(state.sock, { type: "ping" })
    expect no state.sock { type: "error" } within 200
    expect state.sock { type: "pong" } within 1000
  }

  test "a socket the test opens" [sync] {
    s = ws.connect(ctx.url, { headers: { Authorization: "Bearer good" } })
    ws.send(s, { type: "ping" })
    expect s { type: "pong" } within 1000
  }

  test "a refused handshake throws" [sync] {
    assert.throws "a bad token must be refused" {
      ws.connect(ctx.url, { headers: { Authorization: "Bearer bad" } })
    }
  }

  test "a closed socket fails an expect" [sync] {
    s = ws.connect(ctx.url, { headers: { Authorization: "Bearer good" } })
    ws.send(s, { type: "bye" })
    expect s { type: "never" } within 3000
  }

  test "no match fails" [sync] {
    ws.send(state.sock, { type: "ping" })
    expect state.sock { type: "missing" } within 300
  }

  test "expect no fails on a match" [sync] {
    ws.send(state.sock, { type: "ping" })
    expect no state.sock { type: "pong" } within 1000
  }
}
`;
const PASS = ['a reply is found by its shape, past other messages', 'expect no passes when nothing matches in the window',
  'a socket the test opens', 'a refused handshake throws'];
const compile = (src, lang) => ikt.compile(src, { lang, actions: ACTIONS });

// --- a tiny RFC 6455 server -------------------------------------------------
const live = new Set();
function frame(opcode, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n])
    : Buffer.concat([Buffer.from([0x80 | opcode, 126]), Buffer.from([n >> 8, n & 255])]);
  return Buffer.concat([head, payload]);
}
function serve() {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on('upgrade', (req, sock) => {
    if (req.headers.authorization !== 'Bearer good') {
      sock.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    live.add(sock);
    const send = (obj) => sock.write(frame(1, Buffer.from(JSON.stringify(obj))));
    send({ type: 'hello' });
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        const opcode = buf[0] & 15;
        let n = buf[1] & 127, at = 2;
        if (n === 126) { n = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + n) return;
        const mask = buf.slice(at, at + 4);
        const data = Buffer.from(buf.slice(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i % 4]);
        buf = buf.slice(at + 4 + n);
        if (opcode === 8) { sock.end(frame(8, Buffer.from([3, 232]))); live.delete(sock); return; }
        if (opcode !== 1) continue;
        const msg = JSON.parse(data.toString());
        if (msg.type === 'subscribe') { send({ type: 'noise', n: 1 }); send({ type: 'snapshot', itemId: msg.itemId, rows: [1, 2] }); }
        if (msg.type === 'ping') send({ type: 'pong' });
        if (msg.type === 'bye') {
          const reason = Buffer.from('bye');
          sock.end(frame(8, Buffer.concat([Buffer.from([15, 160]), reason])));   // 4000
          live.delete(sock);
        }
      }
    });
    sock.on('close', () => live.delete(sock));
    sock.on('error', () => live.delete(sock));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const settle = async () => { for (let i = 0; i < 40 && live.size; i++) await new Promise(r => setTimeout(r, 50)); };

console.log('ws: compile');
{
  const node = compile(SUITE, 'node');
  check('node compiles, awaiting the client', node.errors.length === 0
    && /await _iktWs\(ctx\)\.expect\(state\.sock, \{ type: 'snapshot', itemId: 'A' \}, 2000\)/.test(node.code)
    && /await _iktWs\(ctx\)\.expectNone\(state\.sock, \{ type: 'error' \}, 200\)/.test(node.code)
    && /function _iktWs\(ctx\)/.test(node.code), node.errors.map(e => e.message).join('; ') || node.code.slice(0, 0));
  check('node closes a test\'s sockets in a finally', /finally \{\n\s+await _iktWs\(ctx\)\.closeSince\(_iktWsMark\);/.test(node.code));
  const py = compile(SUITE, 'python');
  check('python compiles, snake-casing', py.errors.length === 0 && /_ikt_ws\(ctx\)\.expect_none\(/.test(py.code)
    && /def _ikt_ws\(ctx\)/.test(py.code), py.errors.map(e => e.message).join('; '));
  const plain = compile('suite s {\n  test "t" [sync] {\n    assert.ok(true)\n  }\n}\n', 'node');
  check('no helper and no try when nothing uses ws', !/_iktWs/.test(plain.code));
  const bash = compile(SUITE, 'bash');
  check('bash says it cannot', bash.errors.length === 0 && /unsupported in bash: ws\.send/.test(bash.code));
  const bad = compile('suite s {\n  test "t" [sync] {\n    expect s within 10\n  }\n}\n', 'node');
  check('a missing shape is a compile error', bad.errors.length > 0 && /message shape/.test(bad.errors[0].message));
  const scen = compile('scenario "s" {\n  then {\n    m = expect sock { a: 1 }\n  }\n}\n', 'node');
  check('a scenario can expect too', scen.errors.length === 0 && /await _iktWs\(ctx\)\.expect\(sock, \{ a: 1 \}\)/.test(scen.code),
    scen.errors.map(e => e.message).join('; '));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-ws-'));
fs.mkdirSync(path.join(tmp, 'helpers'));
fs.mkdirSync(path.join(tmp, 'generated'));

function verdicts(label, byName) {
  for (const t of PASS) check(`${label}: ${t}`, byName(t).ok, byName(t).detail);
  const closed = byName('a closed socket fails an expect');
  check(`${label}: a socket the server closed fails an expect, saying so`, closed.ok === false
    && /closed/.test(closed.detail) && /4000/.test(closed.detail), closed.detail);
  const none = byName('no match fails');
  check(`${label}: no match fails, listing what arrived`, none.ok === false
    && /no message matching/.test(none.detail) && /"pong"/.test(none.detail), none.detail);
  const hit = byName('expect no fails on a match');
  check(`${label}: expect no fails on a match`, hit.ok === false && /matches/.test(hit.detail), hit.detail);
}

(async () => {
  const server = await serve();
  const url = `ws://127.0.0.1:${server.address().port}/sync`;

  console.log('ws: node');
  {
    fs.writeFileSync(path.join(tmp, 'helpers', 'test-framework.js'),
      `module.exports = require(${JSON.stringify(path.join(__dirname, '..', 'runtime', 'node'))});\n`);
    fs.writeFileSync(path.join(tmp, 'generated', 'live.js'), compile(SUITE, 'node').code);
    const fw = require(path.join(__dirname, '..', 'runtime', 'node'));
    fw.reset();
    require(path.join(tmp, 'generated', 'live.js'));
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    const res = await fw.runSuites(['live'], { url });
    console.log = log; console.error = err;
    // A test passed only if the runner says it ran and passed: one missing from the errors
    // is not a pass (a failed before hook runs none of them, and used to read as 4 passes).
    const ran = new Map(res.tests.map(t => [t.name, t]));
    const hook = res.errors.find(e => e.test === '(before)');
    const byName = (t) => {
      const r = ran.get(t);
      if (r) return { ok: r.status === 'pass', detail: r.error || '' };
      return { ok: false, detail: hook ? `not run: before failed: ${hook.error}` : 'not run' };
    };
    if (!res.errors.length || !('test' in res.errors[0])) check('node: errors name their test', false, JSON.stringify(res.errors));
    verdicts('node', byName);
    await settle();
    check('node: every socket is closed when the suite ends', live.size === 0, `${live.size} still open`);
  }

  // Node before 22 has no built-in WebSocket, so ws.connect falls back to rawConnect; on a
  // newer Node the suite above uses the built-in one, so the fallback is checked directly.
  console.log('ws: node fallback client');
  {
    const wsrt = require(path.join(__dirname, '..', 'runtime', 'ws'));
    const auth = { headers: { Authorization: 'Bearer good' } };
    const s = await wsrt.rawConnect(url, auth, 2000);
    const hello = await wsrt.expect(s, { type: 'hello' }, 1000).catch(e => e);
    check('fallback: the greeting sent with the 101 arrives', hello && hello.type === 'hello', String(hello));
    await wsrt.send(s, { type: 'ping' });
    const pong = await wsrt.expect(s, { type: 'pong' }, 1000).catch(e => e);
    check('fallback: a reply arrives', pong && pong.type === 'pong', String(pong));
    const refused = await wsrt.rawConnect(url, { headers: { Authorization: 'Bearer bad' } }, 2000).then(() => null, e => e);
    check('fallback: a refused handshake rejects with its status', refused && /HTTP 401/.test(refused.message), String(refused));
    const again = await wsrt.rawConnect(url, auth, 2000).catch(e => e);
    check('fallback: a connect after a refusal opens (no reused connection)', again instanceof wsrt.Socket, String(again));
    if (again instanceof wsrt.Socket) {
      await wsrt.send(again, { type: 'bye' });
      const closedErr = await wsrt.expect(again, { type: 'never' }, 2000).then(() => null, e => e);
      check('fallback: a server close is reported with its code', closedErr && /4000/.test(closedErr.message), String(closedErr));
    }
    const big = Buffer.alloc(70000, 120);
    const parsed = wsrt.parseFrames(Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(70000n); return b; })(), big]));
    check('fallback: a 64-bit length frame parses', parsed.frames.length === 1 && parsed.frames[0].data.length === 70000 && parsed.rest.length === 0);
    const partial = wsrt.parseFrames(Buffer.from([0x81, 5, 104, 105]));
    check('fallback: a frame still arriving waits', partial.frames.length === 0 && partial.rest.length === 4);
    await wsrt.close(s);
    await settle();
  }

  console.log('ws: python');
  const py = await new Promise(resolve => {
    const p = spawn('python3', ['--version']);
    p.on('error', () => resolve(false));
    p.on('exit', (code) => resolve(code === 0));
  });
  if (!py) {
    console.log('  python3 not on PATH — skipped');
  } else {
    const runtime = path.join(__dirname, '..', 'runtime', 'python');
    fs.writeFileSync(path.join(tmp, 'helpers', 'test_framework.py'),
      `import sys\nsys.path.insert(0, ${JSON.stringify(runtime)})\nfrom ikt_api import *  # noqa\n`);
    fs.writeFileSync(path.join(tmp, 'helpers', '__init__.py'), '');
    fs.writeFileSync(path.join(tmp, 'generated', 'live.py'), compile(SUITE, 'python').code);
    fs.writeFileSync(path.join(tmp, 'host.py'), `
import contextlib, json, sys, time
sys.path.insert(0, ${JSON.stringify(runtime)})
import ikt_api

@contextlib.contextmanager
def context(name):
    yield {"url": ${JSON.stringify(url)}}

results = ikt_api.run_modules(sys.argv[1:], context)
time.sleep(0.3)
print(json.dumps([r._asdict() for r in results]))
`);
    const run = await new Promise(resolve => {
      const p = spawn('python3', [path.join(tmp, 'host.py'), path.join(tmp, 'generated', 'live.py')]);
      let stdout = '', stderr = '';
      p.stdout.on('data', d => { stdout += d; });
      p.stderr.on('data', d => { stderr += d; });
      p.on('exit', () => resolve({ stdout, stderr }));
    });
    let out;
    try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch (e) {
      check('python: the host produced results', false, run.stdout + run.stderr);
    }
    if (out) {
      const byName = (t) => { const r = out.find(x => x.test === t) || { ok: false, detail: 'not run: ' + JSON.stringify(out) }; return { ok: r.ok, detail: String(r.detail) }; };
      verdicts('python', byName);
      await settle();
      check('python: every socket is closed when the suite ends', live.size === 0, `${live.size} still open`);
    }
  }

  server.close();
  for (const s of live) s.destroy();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.error(`ws: ${failures} failed`); process.exit(1); }
  console.log('ws: ok');
  process.exit(0);
})();
