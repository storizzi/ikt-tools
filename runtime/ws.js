'use strict';
/**
 * ikt-tools/runtime/ws — the WebSocket client behind `ws.*` and `expect`.
 *
 * In a suite, step or scenario:
 *
 *   sock = ws.connect("ws://localhost:3001/sync", { headers: { Authorization: "Bearer " + token } })
 *   ws.send(sock, { type: "subscribe", itemId: rootId })
 *   snap = expect sock { type: "snapshot" } within 5000
 *   expect no sock { type: "error" } within 500
 *
 * gen-node compiles `ws.method(args)` to `await _iktWs(ctx).method(args)` and
 * `expect` to `.expect(sock, shape, ms)` / `.expectNone(…)`. The client is the
 * runner's `ctx.ws` when it supplies one (a socket.io app does: see `wrap`),
 * else this module's: Node's built-in WebSocket (Node 22+), or before that a
 * small RFC 6455 client over http/https (`rawConnect`).
 *
 * The contract a `ctx.ws` must meet: connect(url, opts) → socket,
 * send(sock, msg), expect(sock, shape, ms) → message, expectNone(sock, shape,
 * ms), received(sock) → messages, close(sock), mark() → n, closeSince(n).
 * `wrap(transport)` builds a socket from any transport, so a host need only
 * write connect.
 *
 * Messages are kept in arrival order. A text frame that parses as JSON is the
 * parsed value, else the string. `expect` takes the FIRST buffered or arriving
 * message that matches and removes it, leaving the others for later expects,
 * so a test can wait for a reply without caring what arrived first. A shape
 * matches when every key it names matches (objects partially, recursively;
 * arrays element by element and of the same length; anything else ===).
 *
 * No dependencies — Node built-ins only.
 */

const crypto = require('crypto');
const http = require('http');
const https = require('https');

const DEFAULT_MS = Number(process.env.IKT_WS_TIMEOUT) || 5000;
const j = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

function matches(msg, shape) {
  if (shape === null || typeof shape !== 'object') return msg === shape;
  if (Array.isArray(shape)) {
    return Array.isArray(msg) && msg.length === shape.length && shape.every((s, i) => matches(msg[i], s));
  }
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return false;
  return Object.keys(shape).every(k => matches(msg[k], shape[k]));
}

function decode(data) {
  const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
  try { return JSON.parse(text); } catch { return text; }
}

class Socket {
  constructor(label) {
    this.label = label;
    this.buffer = [];      // not yet taken by an expect
    this.all = [];         // everything received, for received() and failure messages
    this.waiters = new Set();
    this.closed = false;
    this.closeInfo = null;
  }
  _push(msg) {
    this.all.push(msg);
    this.buffer.push(msg);
    for (const w of [...this.waiters]) w();
  }
  _closed(info) {
    this.closed = true;
    this.closeInfo = info;
    for (const w of [...this.waiters]) w();
  }
  _take(shape) {
    const i = this.buffer.findIndex(m => matches(m, shape));
    return i < 0 ? undefined : this.buffer.splice(i, 1)[0];
  }
  _wait(ms) {
    return new Promise(resolve => {
      const done = () => { clearTimeout(t); this.waiters.delete(done); resolve(); };
      const t = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }
}

const opened = [];

/**
 * A socket over any transport: `send(text)` sends, `close()` closes, and the
 * transport calls the `onMessage(data)` / `onClose(info)` it is given. For
 * socket.io: wrap({ send: s => io.emit('message', JSON.parse(s)),
 *   subscribe: (on) => io.on('message', on), close: () => io.close() }).
 */
function wrap(transport, label) {
  const sock = new Socket(label || 'socket');
  sock.transport = transport;
  if (transport.subscribe) {
    transport.subscribe((data) => sock._push(typeof data === 'object' && data !== null && !ArrayBuffer.isView(data)
      && !(data instanceof ArrayBuffer) ? data : decode(data)),
    (info) => sock._closed(info));
  }
  opened.push(sock);
  return sock;
}

// --- a client for Node without a built-in WebSocket (before 22) -------------

/** One client frame: FIN set, masked as RFC 6455 requires of a client. */
function clientFrame(opcode, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, 0x80 | n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 0x80 | 126, n >> 8, n & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  const mask = crypto.randomBytes(4);
  const body = Buffer.from(payload).map((b, i) => b ^ mask[i % 4]);
  return Buffer.concat([head, mask, body]);
}

/**
 * Splits server frames off the front of `buf`: { frames, rest }. Server frames are unmasked;
 * a frame still arriving stays in `rest`.
 */
function parseFrames(buf) {
  const frames = [];
  for (;;) {
    if (buf.length < 2) break;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 15;
    const masked = (buf[1] & 0x80) !== 0;
    let n = buf[1] & 127, at = 2;
    if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); at = 4; }
    else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); at = 10; }
    const maskAt = at;
    if (masked) at += 4;
    if (buf.length < at + n) break;
    let data = buf.slice(at, at + n);
    if (masked) { const m = buf.slice(maskAt, maskAt + 4); data = Buffer.from(data).map((b, i) => b ^ m[i % 4]); }
    frames.push({ fin, opcode, data: Buffer.from(data) });
    buf = buf.slice(at + n);
  }
  return { frames, rest: buf };
}

/** The same socket as the built-in WebSocket gives, over an HTTP upgrade. */
function rawConnect(url, opts, ms) {
  const u = new URL(url);
  const secure = u.protocol === 'wss:';
  const key = crypto.randomBytes(16).toString('base64');
  const headers = {
    ...(opts.headers || {}),
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key,
  };
  if (opts.protocols) headers['Sec-WebSocket-Protocol'] = [].concat(opts.protocols).join(', ');
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request({
      hostname: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, headers,
      // Its own connection: a keep-alive agent could hand back one the server has just closed
      // (after a refused handshake), and the upgrade would hang up.
      agent: false,
      ...(secure && opts.rejectUnauthorized === false ? { rejectUnauthorized: false } : {}),
    });
    const t = setTimeout(() => { req.destroy(); reject(new Error(`ws.connect: ${url} did not open within ${ms}ms`)); }, ms);
    req.on('response', (res) => {
      clearTimeout(t);
      res.resume();
      reject(new Error(`ws.connect: ${url} refused the connection: HTTP ${res.statusCode}`));
    });
    req.on('error', (err) => { clearTimeout(t); reject(new Error(`ws.connect: ${url} refused the connection: ${err.message}`)); });
    req.on('upgrade', (res, socket, head) => {
      clearTimeout(t);
      const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (res.headers['sec-websocket-accept'] !== accept) {
        socket.destroy();
        reject(new Error(`ws.connect: ${url} answered the upgrade with a wrong Sec-WebSocket-Accept`));
        return;
      }
      let onMessage = () => {}, onClose = () => {};
      let buf = Buffer.alloc(0);
      let parts = null;        // a fragmented message's frames so far
      let closed = false;
      const finish = (info) => { if (closed) return; closed = true; onClose(info); };
      const take = (chunk) => {
        const { frames, rest } = parseFrames(Buffer.concat([buf, chunk]));
        buf = rest;
        for (const f of frames) {
          if (f.opcode === 8) {
            const info = f.data.length >= 2 ? { code: f.data.readUInt16BE(0), reason: f.data.slice(2).toString('utf8') } : { code: 1005, reason: '' };
            if (!socket.destroyed) socket.end(clientFrame(8, f.data.slice(0, 2)));
            finish(info);
          } else if (f.opcode === 9) {
            socket.write(clientFrame(10, f.data));
          } else if (f.opcode === 1 || f.opcode === 2 || f.opcode === 0) {
            parts = f.opcode === 0 ? [...(parts || []), f.data] : [f.data];
            if (f.fin) { onMessage(Buffer.concat(parts)); parts = null; }
          }
        }
      };
      socket.on('data', take);
      socket.on('close', () => finish({ code: 1006, reason: '' }));
      socket.on('error', () => finish({ code: 1006, reason: '' }));
      resolve(wrap({
        send: (text) => { socket.write(clientFrame(1, Buffer.from(text))); },
        close: () => { if (!closed && !socket.destroyed) socket.end(clientFrame(8, Buffer.from([3, 232]))); },
        subscribe: (m, c) => { onMessage = m; onClose = c; },
      }, url));
      // What the server sent with its 101 (a greeting, often) arrived with the upgrade.
      if (head && head.length) take(head);
    });
    req.end();
  });
}

async function connect(url, opts = {}) {
  if (typeof WebSocket !== 'function') return rawConnect(url, opts, opts.within || DEFAULT_MS);
  const init = {};
  if (opts.protocols) init.protocols = opts.protocols;
  if (opts.headers) init.headers = opts.headers;
  const raw = new WebSocket(url, Object.keys(init).length ? init : undefined);
  raw.binaryType = 'arraybuffer';
  const sock = wrap({
    send: (text) => raw.send(text),
    close: () => { try { raw.close(); } catch { /* already closing */ } },
    subscribe: (onMessage, onClose) => {
      raw.addEventListener('message', (ev) => onMessage(ev.data));
      raw.addEventListener('close', (ev) => onClose({ code: ev.code, reason: ev.reason }));
    },
  }, url);
  const ms = opts.within || DEFAULT_MS;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => { raw.close(); reject(new Error(`ws.connect: ${url} did not open within ${ms}ms`)); }, ms);
    raw.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
    raw.addEventListener('error', (ev) => {
      clearTimeout(t);
      reject(new Error(`ws.connect: ${url} refused the connection${ev && ev.message ? ': ' + ev.message : ''}`));
    }, { once: true });
  });
  return sock;
}

function check(sock, what) {
  if (!(sock instanceof Socket)) throw new Error(`${what}: expected a socket from ws.connect, got ${j(sock)}`);
}

async function send(sock, msg) {
  check(sock, 'ws.send');
  if (sock.closed) throw new Error(`ws.send: ${sock.label} is closed${sock.closeInfo ? ' (' + j(sock.closeInfo) + ')' : ''}`);
  await sock.transport.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}

async function expect(sock, shape, ms) {
  check(sock, 'expect');
  ms = ms == null ? DEFAULT_MS : ms;
  const end = Date.now() + ms;
  for (;;) {
    const got = sock._take(shape);
    if (got !== undefined) return got;
    const left = end - Date.now();
    if (left <= 0 || sock.closed) break;
    await sock._wait(left);
  }
  const why = sock.closed ? `the socket closed${sock.closeInfo ? ' ' + j(sock.closeInfo) : ''}` : `${ms}ms passed`;
  throw new Error(`expect ${sock.label}: no message matching ${j(shape)} — ${why}; received ${j(sock.all)}`);
}

async function expectNone(sock, shape, ms) {
  check(sock, 'expect no');
  ms = ms == null ? DEFAULT_MS : ms;
  const end = Date.now() + ms;
  for (;;) {
    const hit = sock.buffer.find(m => matches(m, shape));
    if (hit !== undefined) throw new Error(`expect no ${sock.label}: ${j(hit)} matches ${j(shape)}`);
    const left = end - Date.now();
    if (left <= 0 || sock.closed) return;
    await sock._wait(left);
  }
}

function received(sock) {
  check(sock, 'ws.received');
  return sock.all.slice();
}

async function close(sock) {
  check(sock, 'ws.close');
  if (!sock.closed && sock.transport.close) await sock.transport.close();
  sock.closed = true;
}

// Per-test cleanup: gen-node marks before a test and closes what the test
// opened after it, so a failing expect never leaves a socket holding the
// process open. A socket opened in `before` is the suite's, closed by closeAll.
function mark() { return opened.length; }
async function closeSince(n) {
  const mine = opened.splice(n);
  for (const s of mine) { try { await close(s); } catch { /* best effort */ } }
}
async function closeAll() { await closeSince(0); }

module.exports = { connect, rawConnect, parseFrames, clientFrame, send, expect, expectNone, received, close, wrap, matches, mark, closeSince, closeAll, Socket };
