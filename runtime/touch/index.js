'use strict';
/**
 * REAL GESTURES — press, hold, move and release through each platform's own input path,
 * in the APP's coordinate space, without taking over the machine's mouse.
 *
 * ⚠️ WHY: a test that calls an app's drop function directly skips the gesture, the
 * recognisers, hit testing and the drop indicator — exactly where drag & drop breaks. A
 * real drag needs a touch held still past the long-press delay and then moved, split into
 * start / move / end so a test can stop MID-DRAG (read state, screenshot) before releasing.
 *
 * ⚠️ NO MAC MOUSE BY DEFAULT. Driving the host pointer (cliclick) takes the machine away from
 * whoever is using it, and a covered window sends the clicks to whatever is on top. Use:
 *   iOS simulator  — idbBackend: HID touches injected by idb (`idb-touch.py`), device points
 *   Android        — adbBackend: `input motionevent` on the device
 *   a webview app  — remotePointerBackend: the app dispatches pointer events at
 *                    elementFromPoint (install `./synthetic-pointer` in the app, expose it
 *                    over your remote-control channel)
 *   cliclickBackend is the last resort (real pointer, needs a visible window).
 *
 * COORDINATES: tests aim in the app's coordinates (what its geometry readbacks report). A
 * backend either knows the mapping (`staticMap`) or the TouchDrag calibrates it: tap probe
 * points and read back where the app saw them (the app answers `lastTouch()` — typically a
 * `ui.last-touch` remote command fed by a root onTouchStart). Each axis is fitted on its own:
 * probes on one row once left the vertical offset resting on a single reading (taps 20pt off).
 *
 * ⚠️ Android gotcha: measureInWindow excludes the status bar under edge-to-edge while touches
 * count from the top of the screen — report geometry with measure()'s page coordinates.
 */

const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Least-squares fit of backend = k * app + off along one axis; null without spread. */
function fitAxis(backendValues, appValues) {
  const n = appValues.length;
  if (n < 2) return null;
  const ma = appValues.reduce((t, v) => t + v, 0) / n;
  const mb = backendValues.reduce((t, v) => t + v, 0) / n;
  let num = 0; let den = 0;
  for (let i = 0; i < n; i++) { num += (appValues[i] - ma) * (backendValues[i] - mb); den += (appValues[i] - ma) ** 2; }
  if (den < 1) return null;
  const k = num / den;
  return { k, off: mb - k * ma };
}

class TouchDrag {
  /**
   * @param {object} backend
   *   down(bx,by) / move(bx,by) / up(bx,by) / tap(bx,by) — one event in backend coordinates
   *     (may return a promise; it is awaited)
   *   burst(points) — optional: moves then release in one go (see flick)
 *   swipe(bx1, by1, bx2, by2, ms) — optional: a native scroll gesture (swipe() uses it)
 *   press(bx, by, holdMs) — optional: down + hold + 2px nudge in ONE call (start() uses it)
 *   path(points, stepMs) — optional: the held touch moves through points in ONE call
 *     (used by move() when present; for backends where each event costs a round-trip)
   *   staticMap() → {scale, scaleY?, offX, offY} | null — a known mapping
   *   probePoints() → [{bx,by}] — where calibration taps may land harmlessly
   *   prepare() — optional async setup awaited by calibrate (e.g. a helper process)
   *   focus() — optional: bring the device window forward
   *   close() — optional cleanup
   */
  /**
   * @param {object} [opts]
   *   tremorMs — while a drag is held and nothing else is sent, move the touch half a point
   *     and back this often (default 4000; 0 = never). A real finger is never perfectly still;
   *     a harness that holds a drag while it reads state or takes a slow screenshot otherwise
   *     looks like a STUCK drag to apps with an inactivity watchdog, which cancel it.
   */
  constructor(backend, { tremorMs = 4000 } = {}) {
    this.backend = backend;
    this.map = null;
    this.pos = null;
    this.down = false;
    this.tremorMs = tremorMs;
    this._chain = Promise.resolve();
    this._lastSent = 0;
    this._tremor = null;
    this._tremorFlip = false;
  }

  /** Run backend work one call at a time — a tremor never lands in the middle of a gesture. */
  _send(fn) {
    const run = this._chain.then(fn);
    this._chain = run.then(() => { this._lastSent = Date.now(); }, () => { this._lastSent = Date.now(); });
    return run;
  }

  _startTremor() {
    this._stopTremor();
    if (!this.tremorMs || !this.backend.move) return;
    const tick = Math.max(10, Math.floor(this.tremorMs / 4));
    this._lastSent = Date.now();
    this._tremor = setInterval(() => {
      if (!this.down || Date.now() - this._lastSent < this.tremorMs) return;
      this._lastSent = Date.now();
      this._tremorFlip = !this._tremorFlip;
      // Half a point off and back on alternate ticks: the touch stays where the test put it.
      // The point is read when the tremor's turn comes, not when it is queued: one
      // queued behind a move must not send the touch back to where it was before it.
      const flip = this._tremorFlip;
      this._send(() => {
        if (!this.down) return undefined;
        const { bx, by } = this.toBackend(this.pos.x, this.pos.y + (flip ? 0.5 : 0));
        return this.backend.move(bx, by);
      }).catch(() => { /* the next real call reports */ });
    }, tick);
    if (this._tremor.unref) this._tremor.unref();
  }

  _stopTremor() {
    if (this._tremor) clearInterval(this._tremor);
    this._tremor = null;
  }

  /** app coordinates → backend coordinates */
  toBackend(x, y) {
    if (!this.map) throw new Error('TouchDrag: not calibrated — call calibrate() first');
    const sy = this.map.scaleY ?? this.map.scale;
    return { bx: this.map.offX + x * this.map.scale, by: this.map.offY + y * sy };
  }

  /**
   * @param {object} [app] how to read the app's view of a touch (only for probe calibration):
   *   lastTouch() → {x, y, seq} | null
   *   probe(on) — optional: switch on a layer that swallows the probe taps
   */
  async calibrate(app = {}) {
    if (this.backend.prepare) await this.backend.prepare();
    const known = this.backend.staticMap && this.backend.staticMap();
    if (known) { this.map = known; return { ...known, method: 'static' }; }
    if (!app.lastTouch || !this.backend.probePoints) {
      throw new Error('TouchDrag.calibrate: this backend needs probe calibration — pass { lastTouch, probe }');
    }
    this.backend.focus && this.backend.focus();
    const probe = async (on) => { if (app.probe) { try { await app.probe(on); } catch { /* optional */ } } };
    await probe(true);
    await sleep(300);
    const pairs = [];
    try {
      for (const p of this.backend.probePoints()) {
        const before = await app.lastTouch();
        await this.backend.tap(p.bx, p.by);
        await sleep(350);
        const after = await app.lastTouch();
        if (after && (!before || after.seq !== before.seq)) pairs.push({ b: p, d: after });
        const xs = pairs.map((q) => q.d.x); const ys = pairs.map((q) => q.d.y);
        if (pairs.length >= 2 && Math.max(...xs) - Math.min(...xs) > 50 && Math.max(...ys) - Math.min(...ys) > 50) break;
      }
    } finally {
      await probe(false);
    }
    if (pairs.length < 2) {
      throw new Error(`TouchDrag.calibrate: only ${pairs.length} probe tap(s) reached the app — is the device window visible?`);
    }
    const fx = fitAxis(pairs.map((q) => q.b.bx), pairs.map((q) => q.d.x));
    if (!fx || !Number.isFinite(fx.k) || fx.k <= 0) throw new Error('TouchDrag.calibrate: bad horizontal fit');
    const fy = fitAxis(pairs.map((q) => q.b.by), pairs.map((q) => q.d.y))
      || { k: fx.k, off: pairs[0].b.by - pairs[0].d.y * fx.k }; // one probe row: same scale as x
    this.map = { scale: fx.k, scaleY: fy.k, offX: fx.off, offY: fy.off };
    return { ...this.map, method: 'probe', probes: pairs.length };
  }

  /** Tap at app coordinates. */
  async tap(x, y) {
    const { bx, by } = this.toBackend(x, y);
    await this._send(() => this.backend.tap(bx, by));
    await sleep(200);
  }

  /**
   * Swipe from (x1,y1) to (x2,y2) in app coordinates and release — a scroll, not a
   * held drag (no long-press hold first). One calibrated verb on every backend, so a
   * test never converts points to device pixels itself. Uses backend.swipe when the
   * platform has a native one (adb `input swipe`), else down → path / moves → up.
   */
  async swipe(x1, y1, x2, y2, { durationMs = 300, steps = 10, settleMs = 300 } = {}) {
    if (this.down) await this.end();
    const a = this.toBackend(x1, y1);
    const b = this.toBackend(x2, y2);
    if (this.backend.swipe) {
      await this._send(() => this.backend.swipe(a.bx, a.by, b.bx, b.by, durationMs));
    } else {
      const stepMs = Math.max(1, Math.round(durationMs / steps));
      const pts = [];
      for (let i = 1; i <= steps; i++) pts.push({ bx: a.bx + ((b.bx - a.bx) * i) / steps, by: a.by + ((b.by - a.by) * i) / steps });
      await this._send(() => this.backend.down(a.bx, a.by));
      if (this.backend.path) {
        await this._send(() => this.backend.path(pts, stepMs));
      } else {
        for (const p of pts) { await this._send(() => this.backend.move(p.bx, p.by)); await sleep(stepMs); }
      }
      await this._send(() => this.backend.up(b.bx, b.by));
    }
    this.pos = { x: x2, y: y2 };
    await sleep(settleMs);
  }

  /** Press and hold at (x,y) long enough to start a drag. */
  async start(x, y, { holdMs = 700 } = {}) {
    if (this.down) await this.end();
    const { bx, by } = this.toBackend(x, y);
    this.backend.focus && this.backend.focus();
    if (this.backend.press) {
      // Down + hold + nudge timed by the backend itself (one round-trip).
      await this._send(() => this.backend.press(bx, by, holdMs));
      this.down = true;
      this.pos = { x, y: y + 2 };
      await sleep(holdMs + 60);
      this._startTremor();
      return;
    }
    await this._send(() => this.backend.down(bx, by));
    this.down = true;
    this.pos = { x, y };
    await sleep(holdMs);
    // A tiny nudge wakes recognisers that wait for movement after the hold.
    const n = this.toBackend(x, y + 2);
    await this._send(() => this.backend.move(n.bx, n.by));
    this.pos = { x, y: y + 2 };
    await sleep(60);
    this._startTremor();
  }

  /** Move the held touch to (x,y) in `steps` increments. */
  async move(x, y, { steps = 12, stepMs = 35, settleMs = 250 } = {}) {
    if (!this.down) throw new Error('TouchDrag.move without start');
    const from = this.pos;
    const logical = [];
    for (let i = 1; i <= steps; i++) {
      logical.push({ x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps });
    }
    const pts = logical.map((q) => this.toBackend(q.x, q.y));
    if (this.backend.path) {
      // One round-trip for the whole move (backends where each event is costly).
      this.pos = { x, y };
      await this._send(() => this.backend.path(pts, stepMs));
    } else {
      // pos follows each point as it is queued, so a tremor queued meanwhile
      // repeats the latest point, never an older one.
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        this.pos = logical[i];
        await this._send(() => this.backend.move(p.bx, p.by));
        await sleep(stepMs);
      }
    }
    this.pos = { x, y };
    await sleep(settleMs);
  }

  /**
   * Move to (x,y) and release in ONE burst — how a quick real drop looks, and what exposes a
   * drop that trusts the last move callback instead of the final pointer. Needs backend.burst.
   */
  async flick(x, y, { steps = 8, settleMs = 600 } = {}) {
    if (!this.down) throw new Error('TouchDrag.flick without start');
    if (!this.backend.burst) throw new Error('TouchDrag.flick: this backend has no burst support');
    const from = this.pos;
    const pts = [];
    for (let i = 1; i <= steps; i++) {
      pts.push(this.toBackend(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps));
    }
    this._stopTremor();
    await this._send(() => this.backend.burst(pts));
    this.down = false;
    this.pos = { x, y };
    await sleep(settleMs);
  }

  /** Release where the touch is. */
  async end({ settleMs = 600 } = {}) {
    if (!this.down) return;
    this._stopTremor();
    const { bx, by } = this.toBackend(this.pos.x, this.pos.y);
    await this._send(() => this.backend.up(bx, by));
    this.down = false;
    await sleep(settleMs);
  }

  async close() {
    this._stopTremor();
    await this._chain.catch(() => {});
    if (this.backend.close) await this.backend.close();
  }
}

/** Probe points spread across both axes of a w×h area (calibration fits x and y apart). */
function spreadProbePoints(x0, y0, w, h) {
  return [[0.3, 0.4], [0.7, 0.6], [0.35, 0.6], [0.65, 0.4]].map(([fx, fy]) => ({ bx: x0 + w * fx, by: y0 + h * fy }));
}

// ── Android: adb input motionevent ─────────────────────────────────────────

/**
 * @param {object} opts
 *   run(args) — execute `adb [-s serial] <args>` synchronously and return stdout (string)
 * Probe-calibrated (device pixels ↔ app points), so give the app a lastTouch() at calibrate.
 */
function adbBackend({ run }) {
  const ev = (kind, bx, by) => run(`shell input motionevent ${kind} ${Math.round(bx)} ${Math.round(by)}`);
  return {
    probePoints: () => {
      const out = String(run('shell wm size') || '');
      const m = out.match(/Override size:\s*(\d+)x(\d+)/) || out.match(/Physical size:\s*(\d+)x(\d+)/);
      if (!m) throw new Error(`adbBackend: cannot read display size: ${out}`);
      return spreadProbePoints(0, 0, Number(m[1]), Number(m[2]));
    },
    tap: (bx, by) => run(`shell input tap ${Math.round(bx)} ${Math.round(by)}`),
    swipe: (x1, y1, x2, y2, ms) => run(`shell input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.max(1, Math.round(ms))}`),
    down: (bx, by) => ev('DOWN', bx, by),
    move: (bx, by) => ev('MOVE', bx, by),
    up: (bx, by) => ev('UP', bx, by),
  };
}

// ── iOS simulator: idb HID ──────────────────────────────────────────────────

/**
 * Where idb's python and companion live, or null when idb is not installed.
 * The python is read from the `idb` launcher's shebang (pipx installs idb in its own venv).
 */
function findIdbTouch() {
  try {
    const idbBin = execSync('command -v idb', { encoding: 'utf8', shell: '/bin/zsh' }).trim();
    const python = fs.readFileSync(idbBin, 'utf8').split('\n')[0].replace(/^#!/, '').split(/\s+/)[0];
    const companion = execSync('command -v idb_companion', { encoding: 'utf8', shell: '/bin/zsh' }).trim();
    if (!python || !fs.existsSync(python) || !companion) return null;
    return { python, companion };
  } catch {
    return null;
  }
}

/**
 * Forget a companion idb still has registered for *udid* — left behind when the simulator
 * shut down or rebooted, it answers every connection with "Failed to connect to companion".
 * `idb list-targets` lets idb start a fresh one. The idb CLI sits beside its python.
 */
function pruneIdbCompanion(udid, python) {
  const idb = path.join(path.dirname(python), 'idb');
  try { execSync(`"${idb}" disconnect ${udid}`, { stdio: 'ignore' }); } catch { /* not registered */ }
  try { execSync(`"${idb}" list-targets`, { stdio: 'ignore' }); } catch { /* best effort */ }
}

/**
 * @param {object} opts
 *   udid — the booted simulator
 *   python, companion — default findIdbTouch()
 *   spawnFn — injectable for tests (default child_process.spawn)
 *   pruneFn(udid, python) — injectable for tests (default pruneIdbCompanion)
 * Device points are the app's points on a full-screen simulator, so the map is static.
 * If idb-touch cannot reach the simulator's companion before it is ready, the stale
 * companion is pruned and idb-touch started once more.
 */
function idbBackend({ udid, python, companion, spawnFn = spawn, pruneFn = pruneIdbCompanion } = {}) {
  if (!python || !companion) {
    const found = findIdbTouch();
    if (!found) throw new Error('idbBackend: idb / idb_companion not found (pipx install fb-idb; brew install idb-companion)');
    python = python || found.python;
    companion = companion || found.companion;
  }
  const script = path.join(__dirname, 'idb-touch.py');
  let proc;
  let ready = false;
  const waiting = [];
  // Start idb-touch; resolves once it says ready.
  const start = (retry) => new Promise((resolve, reject) => {
    proc = spawnFn(python, [script, udid, companion], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    let buf = '';
    const t = setTimeout(() => reject(new Error(`idb-touch did not start: ${stderr.slice(-400)}`)), 30000);
    proc.stdout.on('data', (d) => {
      buf += String(d);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        if (line === 'ready') { if (!ready) { ready = true; clearTimeout(t); resolve(); } continue; }
        // One ack per command, in order.
        const w = waiting.shift();
        if (!w) continue;
        if (line === 'ok') w.resolve(); else w.reject(new Error(`idb-touch: ${line}`));
      }
    });
    proc.stderr.on('data', (d) => { stderr += String(d); });
    proc.on('exit', (code) => {
      if (!ready) {
        clearTimeout(t);
        if (retry && /companion/i.test(stderr)) {
          console.warn('[touch] idb companion unreachable: pruning the stale one and retrying');
          pruneFn(udid, python);
          start(false).then(resolve, reject);
          return;
        }
        reject(new Error(`idb-touch exited ${code}: ${stderr.slice(-400)}`));
      }
      while (waiting.length) waiting.shift().reject(new Error(`idb-touch exited ${code}`));
    });
  });
  const readyP = start(true);
  readyP.catch(() => {}); // surfaced through prepare()
  const sendLine = (line) => new Promise((resolve, reject) => {
    waiting.push({ resolve, reject });
    proc.stdin.write(`${line}\n`);
  });
  const send = (cmd, bx, by) => sendLine(`${cmd} ${bx.toFixed(1)} ${by.toFixed(1)}`);
  return {
    staticMap: () => ({ scale: 1, offX: 0, offY: 0 }),
    prepare: () => readyP,
    tap: (bx, by) => send('tap', bx, by),
    down: (bx, by) => send('down', bx, by),
    move: (bx, by) => send('move', bx, by),
    up: (bx, by) => send('up', bx, by),
    // The companion performs a stream's events (with their delays) when the stream ends and
    // acks at once, so timing that matters — the long-press hold, a move's pace — is sent
    // INSIDE one stream rather than spread across round-trips.
    press: (bx, by, holdMs) => sendLine(`press ${bx.toFixed(1)} ${by.toFixed(1)} ${Math.max(0, Math.round(holdMs))}`),
    path: (pts, stepMs) => sendLine(`path ${Math.max(0, Math.round(stepMs))} ${pts.map((p) => `${p.bx.toFixed(1)} ${p.by.toFixed(1)}`).join(' ')}`),
    burst: async (pts) => { await sendLine(`path 0 ${pts.map((p) => `${p.bx.toFixed(1)} ${p.by.toFixed(1)}`).join(' ')}`); const l = pts[pts.length - 1]; await send('up', l.bx, l.by); },
    close: () => {
      try { proc.stdin.write('quit\n'); proc.stdin.end(); } catch { /* gone */ }
      try { proc.kill('SIGTERM'); } catch { /* gone */ }
    },
    get process() { return proc; },
  };
}

// ── Webview apps: the app dispatches the pointer itself ─────────────────────

/**
 * @param {object} opts
 *   send(type, x, y) — async; deliver one of 'down' | 'move' | 'up' | 'tap' to the app, which
 *   runs synthetic-pointer's syntheticPointer(type, x, y) (e.g. a `ui.pointer` remote command).
 * Coordinates are the page's CSS pixels, the space element rects report — the map is static.
 */
function remotePointerBackend({ send }) {
  const ptr = (type) => (x, y) => send(type, x, y);
  return {
    staticMap: () => ({ scale: 1, offX: 0, offY: 0 }),
    tap: ptr('tap'), down: ptr('down'), move: ptr('move'), up: ptr('up'),
    burst: async (pts) => { for (const p of pts) await send('move', p.bx, p.by); const l = pts[pts.length - 1]; await send('up', l.bx, l.by); },
  };
}

// ── Last resort: the host's real pointer ────────────────────────────────────

/**
 * @param {object} opts
 *   windowRect() → {x, y, w, h} in screen points of the window under test (probe area)
 *   focus() — optional: raise the window first
 *   probePoints() — optional override (e.g. empty toolbar space when the app has no layer
 *     that swallows probe taps); default: spread across windowRect()
 * Moves the REAL mouse: only when nobody is using the machine. Probe-calibrated.
 */
function cliclickBackend({ windowRect, focus, probePoints } = {}) {
  const c = (args) => execSync(`cliclick ${args}`, { stdio: 'ignore' });
  const at = (bx, by) => `${Math.round(bx)},${Math.round(by)}`;
  return {
    focus,
    probePoints: probePoints || (() => { const r = windowRect(); return spreadProbePoints(r.x, r.y, r.w, r.h); }),
    tap: (bx, by) => c(`c:${at(bx, by)}`),
    down: (bx, by) => c(`dd:${at(bx, by)}`),
    move: (bx, by) => c(`dm:${at(bx, by)}`),
    up: (bx, by) => c(`du:${at(bx, by)}`),
    burst: (pts) => c(`${pts.map((p) => `dm:${at(p.bx, p.by)}`).join(' ')} du:${at(pts[pts.length - 1].bx, pts[pts.length - 1].by)}`),
  };
}

module.exports = {
  TouchDrag,
  fitAxis,
  spreadProbePoints,
  adbBackend,
  idbBackend,
  findIdbTouch,
  remotePointerBackend,
  cliclickBackend,
};
