"""The WebSocket client behind `ws.*` and `expect` in python suites — the twin
of runtime/ws.js, with the same contract and the same matching rules:

    sock = ws.connect("ws://localhost:3001/sync", {"headers": {...}})
    ws.send(sock, {"type": "subscribe"})
    snap = ws.expect(sock, {"type": "snapshot"}, 5000)      # `expect sock { … } within 5000`
    ws.expect_none(sock, {"type": "error"}, 500)             # `expect no sock { … } within 500`

gen-python compiles `ws.method(args)` to `_ikt_ws(ctx).method(args)` (snake
case), which is the runner's ctx["ws"] when it supplies one, else `ws` here.
`wrap(send, close)` builds a socket over any transport: call its `push(msg)`
for each message and `closed(info)` when it ends.

Messages are kept in arrival order; a text frame that parses as JSON is the
parsed value, else the string. `expect` takes the first buffered or arriving
message that matches and removes it; a shape matches when every key it names
matches (dicts partially, recursively; lists element by element and of the
same length; anything else ==).

A minimal RFC 6455 client (ws:// and wss://, text and binary frames,
fragmentation, ping/pong, close) on the standard library only, since the
python runtime has no dependencies.
"""

import base64
import hashlib
import json
import os
import socket as _socket
import ssl
import struct
import threading
import time
import urllib.parse

DEFAULT_MS = int(os.environ.get("IKT_WS_TIMEOUT") or 5000)
_GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _j(v):
    try:
        return json.dumps(v)
    except Exception:
        return repr(v)


def matches(msg, shape):
    if isinstance(shape, dict):
        return isinstance(msg, dict) and all(k in msg and matches(msg[k], v) for k, v in shape.items())
    if isinstance(shape, (list, tuple)):
        return isinstance(msg, (list, tuple)) and len(msg) == len(shape) and \
            all(matches(m, s) for m, s in zip(msg, shape))
    if isinstance(shape, bool) or isinstance(msg, bool):
        return type(shape) is type(msg) and shape == msg
    return msg == shape


# ikt_api sets this to its `wrap`, so a message reads like a JSON response
# (`msg.type` compiles to attribute access).
_value = lambda v: v  # noqa: E731


def _decode(data):
    text = data.decode("utf-8", "replace") if isinstance(data, (bytes, bytearray)) else data
    try:
        return _value(json.loads(text))
    except Exception:
        return text


class Socket:
    def __init__(self, label, send, close):
        self.label = label
        self._send = send
        self._close = close
        self.buffer = []
        self.all = []
        self.closed = False
        self.close_info = None
        self._cv = threading.Condition()

    def push(self, msg):
        with self._cv:
            self.all.append(msg)
            self.buffer.append(msg)
            self._cv.notify_all()

    def closed_by_peer(self, info=None):
        with self._cv:
            self.closed = True
            self.close_info = info
            self._cv.notify_all()


_opened = []


def wrap(send, close=None, label="socket"):
    """A socket over any transport: `send(text)` sends, `close()` closes; feed
    it with `sock.push(msg)` and `sock.closed_by_peer(info)`."""
    sock = Socket(label, send, close or (lambda: None))
    _opened.append(sock)
    return sock


class _Conn:
    """One RFC 6455 client connection; a reader thread feeds the Socket."""

    def __init__(self, url, headers, protocols, timeout):
        u = urllib.parse.urlsplit(url)
        if u.scheme not in ("ws", "wss"):
            raise ValueError(f"ws.connect: {url} is not a ws:// or wss:// URL")
        port = u.port or (443 if u.scheme == "wss" else 80)
        raw = _socket.create_connection((u.hostname, port), timeout=timeout)
        if u.scheme == "wss":
            raw = ssl.create_default_context().wrap_socket(raw, server_hostname=u.hostname)
        self.sock = raw
        self.lock = threading.Lock()
        key = base64.b64encode(os.urandom(16)).decode()
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        lines = [f"GET {path} HTTP/1.1", f"Host: {u.hostname}:{port}", "Upgrade: websocket",
                 "Connection: Upgrade", f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"]
        if protocols:
            lines.append("Sec-WebSocket-Protocol: " + (protocols if isinstance(protocols, str) else ", ".join(protocols)))
        for k, v in (headers or {}).items():
            lines.append(f"{k}: {v}")
        raw.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = raw.recv(4096)
            if not chunk:
                raise ConnectionError(f"ws.connect: {url} closed during the handshake")
            buf += chunk
        head, self.rest = buf.split(b"\r\n\r\n", 1)
        status_line, *hdrs = head.decode("latin-1").split("\r\n")
        parts = status_line.split(" ", 2)
        status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        if status != 101:
            raw.close()
            raise ConnectionError(f"ws.connect: {url} refused the connection: {status_line}")
        got = {h.split(":", 1)[0].strip().lower(): h.split(":", 1)[1].strip() for h in hdrs if ":" in h}
        want = base64.b64encode(hashlib.sha1(key.encode() + _GUID).digest()).decode()
        if got.get("sec-websocket-accept") != want:
            raw.close()
            raise ConnectionError(f"ws.connect: {url} answered with the wrong Sec-WebSocket-Accept")
        raw.settimeout(None)

    def _recv(self, n):
        out = b""
        while len(out) < n:
            if self.rest:
                take, self.rest = self.rest[:n - len(out)], self.rest[n - len(out):]
                out += take
                continue
            chunk = self.sock.recv(max(4096, n - len(out)))
            if not chunk:
                raise ConnectionError("closed")
            self.rest = chunk
        return out

    def frame(self, opcode, payload):
        head = bytes([0x80 | opcode])
        n = len(payload)
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        mask = os.urandom(4)
        body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        with self.lock:
            self.sock.sendall(head + mask + body)

    def read_loop(self, sock):
        parts, first = [], None
        info = None
        try:
            while True:
                b0, b1 = self._recv(2)
                opcode, n = b0 & 0x0F, b1 & 0x7F
                if n == 126:
                    n = struct.unpack(">H", self._recv(2))[0]
                elif n == 127:
                    n = struct.unpack(">Q", self._recv(8))[0]
                mask = self._recv(4) if b1 & 0x80 else None
                data = self._recv(n) if n else b""
                if mask:
                    data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
                if opcode == 8:
                    code = struct.unpack(">H", data[:2])[0] if len(data) >= 2 else None
                    info = {"code": code, "reason": data[2:].decode("utf-8", "replace")}
                    try:
                        self.frame(8, data[:2])
                    except OSError:
                        pass
                    break
                if opcode == 9:
                    self.frame(10, data)
                    continue
                if opcode == 10:
                    continue
                if opcode in (1, 2):
                    first, parts = opcode, [data]
                elif opcode == 0:
                    parts.append(data)
                if b0 & 0x80:
                    whole = b"".join(parts)
                    sock.push(_decode(whole) if first == 1 else whole)
                    parts = []
        except (OSError, ConnectionError, ValueError):
            pass
        finally:
            try:
                self.sock.close()
            except OSError:
                pass
            sock.closed_by_peer(info)


def _check(sock, what):
    if not isinstance(sock, Socket):
        raise TypeError(f"{what}: expected a socket from ws.connect, got {sock!r}")


class _Client:
    def connect(self, url, opts=None):
        opts = opts or {}
        timeout = (opts.get("within") or DEFAULT_MS) / 1000
        try:
            conn = _Conn(url, opts.get("headers"), opts.get("protocols"), timeout)
        except _socket.timeout:
            raise ConnectionError(f"ws.connect: {url} did not open within {int(timeout * 1000)}ms")

        def close():
            try:
                conn.frame(8, struct.pack(">H", 1000))
            except OSError:
                pass

        sock = wrap(lambda text: conn.frame(1, text.encode()), close, url)
        threading.Thread(target=conn.read_loop, args=(sock,), daemon=True).start()
        return sock

    def send(self, sock, msg):
        _check(sock, "ws.send")
        if sock.closed:
            raise ConnectionError(f"ws.send: {sock.label} is closed ({_j(sock.close_info)})")
        sock._send(msg if isinstance(msg, str) else json.dumps(msg))

    def _take(self, sock, shape):
        for i, m in enumerate(sock.buffer):
            if matches(m, shape):
                return True, sock.buffer.pop(i)
        return False, None

    def expect(self, sock, shape, ms=None):
        _check(sock, "expect")
        ms = DEFAULT_MS if ms is None else ms
        end = time.time() + ms / 1000
        with sock._cv:
            while True:
                found, msg = self._take(sock, shape)
                if found:
                    return msg
                left = end - time.time()
                if left <= 0 or sock.closed:
                    break
                sock._cv.wait(left)
        why = f"the socket closed {_j(sock.close_info)}" if sock.closed else f"{ms}ms passed"
        raise AssertionError(f"expect {sock.label}: no message matching {_j(shape)} — {why}; received {_j(sock.all)}")

    def expect_none(self, sock, shape, ms=None):
        _check(sock, "expect no")
        ms = DEFAULT_MS if ms is None else ms
        end = time.time() + ms / 1000
        with sock._cv:
            while True:
                hits = [m for m in sock.buffer if matches(m, shape)]
                if hits:
                    hit = hits[0]
                    raise AssertionError(f"expect no {sock.label}: {_j(hit)} matches {_j(shape)}")
                left = end - time.time()
                if left <= 0 or sock.closed:
                    return
                sock._cv.wait(left)

    def received(self, sock):
        _check(sock, "ws.received")
        return list(sock.all)

    def close(self, sock):
        _check(sock, "ws.close")
        if not sock.closed:
            sock._close()
        sock.closed = True

    def mark(self):
        return len(_opened)

    def close_since(self, n):
        mine = _opened[n:]
        del _opened[n:]
        for s in mine:
            try:
                self.close(s)
            except Exception:
                pass

    def close_all(self):
        self.close_since(0)

    wrap = staticmethod(wrap)
    matches = staticmethod(matches)


ws = _Client()
