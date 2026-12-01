'use strict';
/**
 * SCREEN TEXT — read, find and tap text on a native device's screen, including system UI
 * the app under test cannot see (an iOS "Open in “App”?" prompt, the share sheet, a
 * permission dialog). Backs the IKT verbs `screen.texts / findText / waitForText /
 * tapText` and `device.acceptSystemAlert / dismissSystemAlert` (docs/IKT-REFERENCE.md).
 *
 * ⚠️ WHY OCR ON iOS: from iOS 26/27 the system alerts and the share sheet are drawn out of
 * the app's process and never reach the accessibility tree idb reads (`idb ui describe-all`
 * returns the app's frame and nothing of the alert). The screenshot does show them, so the
 * iOS backend reads the screen with Apple Vision (ocr-text.swift, compiled once) and taps
 * through idb HID. Android's uiautomator sees system dialogs, so its backend reads the
 * hierarchy dump instead: no OCR.
 *
 * COORDINATES: every box a backend returns is in its TAP space, so a found box can be
 * tapped as is. iOS: screenshot pixels / the screen's scale = points (idb taps points).
 * Android: pixels (`input tap` takes pixels).
 *
 * A backend is { name, texts() → [{text,x,y,w,h}], tap(x, y) } (both may be async).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync, execFileSync } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Pure helpers (unit-tested with fixture OCR output) ────────────────────────────────────

/** Curly quotes → straight, runs of whitespace → one space, trimmed. OCR reads either quote. */
function normaliseText(s) {
  return String(s == null ? '' : s)
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Does an on-screen line match `want`? A RegExp is tested as is. A string matches the whole
 * line (`exact`, the default) or any part of it (`exact: false`); `ignoreCase` folds case.
 */
function textMatches(line, want, { exact = true, ignoreCase = false } = {}) {
  if (want instanceof RegExp) return want.test(String(line == null ? '' : line));
  let a = normaliseText(line);
  let b = normaliseText(want);
  if (!b) return false;
  if (ignoreCase) { a = a.toLowerCase(); b = b.toLowerCase(); }
  return exact ? a === b : a.includes(b);
}

const centreOf = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const distance = (a, b) => { const p = centreOf(a); const q = centreOf(b); return Math.hypot(p.x - q.x, p.y - q.y); };
const isBox = (v) => v && typeof v === 'object' && !(v instanceof RegExp) && typeof v.x === 'number' && typeof v.w === 'number';
const centreInside = (b, r) => { const c = centreOf(b); return c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h; };
const sameBox = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.text === b.text;

/** Reading order: top to bottom, then left to right (lines within half a line share a row). */
function readingOrder(a, b) {
  const rowTol = Math.min(a.h, b.h) / 2;
  if (Math.abs(a.y - b.y) > rowTol) return a.y - b.y;
  return a.x - b.x;
}

/** A box with its centre: what findText / tapText hand back. */
function withCentre(b) {
  const c = centreOf(b);
  return { text: b.text, x: b.x, y: b.y, w: b.w, h: b.h, cx: c.x, cy: c.y };
}

/**
 * Pick the line on screen that is `want`.
 *   exact, ignoreCase — see textMatches
 *   within — a box {x,y,w,h} (e.g. one findText returned): only lines whose centre is inside
 *   near — a box, or text (a line CONTAINING it, the anchor): the candidate closest to it,
 *          never the anchor itself. Text that is not on screen → null (the constraint fails).
 *   maxDistance — with near: centre to centre at most this far (tap units)
 *   index — the n-th match (reading order, or by distance with near); default 0
 * Returns the box (with cx, cy) or null.
 */
function selectText(boxes, want, opts = {}) {
  const list = Array.isArray(boxes) ? boxes : [];
  let found = list.filter((b) => textMatches(b.text, want, opts));
  if (opts.within) {
    if (!isBox(opts.within)) throw new Error('screen text: `within` takes a box {x, y, w, h} (e.g. one findText returned)');
    found = found.filter((b) => centreInside(b, opts.within));
  }
  if (opts.near != null) {
    let anchor = opts.near;
    if (!isBox(anchor)) {
      anchor = list.filter((b) => textMatches(b.text, opts.near, { exact: false, ignoreCase: opts.ignoreCase })).sort(readingOrder)[0];
      if (!anchor) return null;
    }
    found = found.filter((b) => !sameBox(b, anchor));
    if (opts.maxDistance != null) found = found.filter((b) => distance(b, anchor) <= opts.maxDistance);
    found.sort((a, b) => distance(a, anchor) - distance(b, anchor));
  } else {
    found.sort(readingOrder);
  }
  const hit = found[opts.index || 0];
  return hit ? withCentre(hit) : null;
}

/** Width and height of a PNG from its IHDR chunk. */
function pngSize(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) throw new Error('pngSize: not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Screenshot pixels per tap point: the device's own density when known, else the
 * screenshot's width over the screen's width in points, else `fallback`.
 */
function scaleFor({ density, pixelWidth, pointWidth, fallback = 3 } = {}) {
  if (Number(density) > 0) return Number(density);
  if (Number(pixelWidth) > 0 && Number(pointWidth) > 0) return Number(pixelWidth) / Number(pointWidth);
  return fallback;
}

/** OCR boxes in pixels → the same boxes in points. */
function pixelsToPoints(boxes, scale) {
  const s = Number(scale) > 0 ? Number(scale) : 1;
  return (boxes || []).map((b) => ({ text: b.text, x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s }));
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return XML_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Lines of a `uiautomator dump`: every node with text or a content description, in pixels.
 * Android draws system dialogs in the same hierarchy, so no OCR is needed there.
 */
function parseUiautomatorXml(xml) {
  const out = [];
  const nodeRe = /<node\b[^>]*>/g;
  let m;
  while ((m = nodeRe.exec(String(xml || '')))) {
    const tag = m[0];
    const attr = (name) => { const a = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return a ? decodeXml(a[1]) : ''; };
    const bounds = attr('bounds').match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    if (!bounds) continue;
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
    if (x2 <= x1 || y2 <= y1) continue;
    for (const text of new Set([attr('text'), attr('content-desc')].filter((t) => t.trim()))) {
      out.push({ text, x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    }
  }
  return out;
}

// ── OCR (macOS Vision) ─────────────────────────────────────────────────────────────────────

const OCR_SOURCE = path.join(__dirname, 'ocr-text.swift');

/** The compiled OCR tool, built once per source (atomic rename, so parallel runs never race). */
function ocrBinary({ source = OCR_SOURCE, dir = os.tmpdir() } = {}) {
  const hash = crypto.createHash('sha1').update(fs.readFileSync(source)).digest('hex').slice(0, 12);
  const bin = path.join(dir, `ikt-ocr-text-${hash}`);
  if (fs.existsSync(bin)) return bin;
  const tmp = `${bin}.${process.pid}.tmp`;
  try {
    execFileSync('swiftc', ['-O', source, '-o', tmp], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 300000 });
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`screen text: could not compile ${path.basename(source)} with swiftc (Xcode command line tools needed): ${String(err.stderr || err.message).slice(0, 400)}`);
  }
  fs.renameSync(tmp, bin);
  return bin;
}

/** Text lines on an image file, in image pixels (origin top-left). */
function ocrImage(file, opts = {}) {
  const out = execFileSync(ocrBinary(opts), [file], { encoding: 'utf8', timeout: 120000 });
  return JSON.parse(out);
}

// ── Backends ───────────────────────────────────────────────────────────────────────────────

/**
 * iOS simulator: `simctl io screenshot` → Vision OCR → points; taps through idb.
 *   udid — the booted simulator (required)
 *   tap(x, y) — override the tap (e.g. a harness idb wrapper that recovers a stale companion)
 *   scale — pixels per point when known; else `idb describe` density, else width / points
 *   screenshot(file), ocr(file) — injectable for tests
 */
function iosSimulatorBackend({ udid, tap, scale, screenshot, ocr } = {}) {
  if (!udid) throw new Error('iosSimulatorBackend: udid is required');
  let known = Number(scale) > 0 ? Number(scale) : null;
  const shoot = screenshot || ((file) => execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', file], { stdio: 'ignore', timeout: 60000 }));
  const read = ocr || ((file) => ocrImage(file));
  const scaleOf = (file) => {
    if (known) return known;
    let density = null; let pointWidth = null;
    try {
      const d = JSON.parse(execFileSync('idb', ['describe', '--json', '--udid', udid], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }));
      density = d.screen_dimensions && d.screen_dimensions.density;
      pointWidth = d.screen_dimensions && d.screen_dimensions.width_points;
    } catch { /* idb missing or companion down: fall back on the image */ }
    let pixelWidth = null;
    try { pixelWidth = pngSize(fs.readFileSync(file)).width; } catch { /* not a PNG */ }
    known = scaleFor({ density, pixelWidth, pointWidth });
    return known;
  };
  return {
    name: 'ios',
    async texts() {
      const file = path.join(os.tmpdir(), `ikt-screen-${process.pid}-${Date.now()}.png`);
      try {
        await shoot(file);
        const found = await read(file);
        return pixelsToPoints(found, scaleOf(file));
      } finally {
        fs.rmSync(file, { force: true });
      }
    },
    tap: tap || ((x, y) => execFileSync('idb', ['ui', 'tap', '--udid', udid, String(Math.round(x)), String(Math.round(y))], { stdio: 'ignore', timeout: 30000 })),
  };
}

/**
 * Android: the uiautomator hierarchy (system dialogs included), in pixels; `input tap`.
 *   run(adbArgs) — runs `adb [-s serial] <adbArgs>` and returns stdout (as runtime/touch adbBackend)
 *   dump() — optional: returns the hierarchy XML (default: dump to the device and cat it)
 */
function androidBackend({ run, dump } = {}) {
  if (!run && !dump) throw new Error('androidBackend: run (adb) or dump is required');
  const readXml = dump || (() => String(run('shell "uiautomator dump /sdcard/ikt-screen.xml >/dev/null 2>&1; cat /sdcard/ikt-screen.xml"') || ''));
  return {
    name: 'android',
    async texts() { return parseUiautomatorXml(await readXml()); },
    tap: (x, y) => run(`shell input tap ${Math.round(x)} ${Math.round(y)}`),
  };
}

// ── The verbs ──────────────────────────────────────────────────────────────────────────────

const ACCEPT_BUTTONS = ['Open', 'Allow', 'OK', 'Continue'];
const DISMISS_BUTTONS = ['Cancel', "Don't Allow", 'Not Now', 'Close'];

class ScreenText {
  /**
   * @param {object} backend — { name, texts(), tap(x, y) }
   * @param {object} [opts] — pollMs: between looks while waiting (default 700); log(msg)
   */
  constructor(backend, { pollMs = 700, log = null } = {}) {
    this.backend = backend;
    this.pollMs = pollMs;
    this.log = log || ((msg) => console.log(`[screen] ${msg}`));
  }

  /** Every line of text on screen: [{ text, x, y, w, h }] in tap units. */
  async texts() {
    return (await this.backend.texts()) || [];
  }

  /**
   * Look for `want` (string or RegExp; options as selectText), polling up to `timeout` ms
   * (default 0: one look). Returns the box { text, x, y, w, h, cx, cy } or null.
   */
  async findText(want, opts = {}) {
    const r = await this._poll(want, opts, opts.timeout || 0);
    return r.hit;
  }

  /** As findText, but `timeout` defaults to 10 s and a miss throws, naming what was on screen. */
  async waitForText(want, opts = {}) {
    const timeout = opts.timeout != null ? opts.timeout : 10000;
    const r = await this._poll(want, opts, timeout);
    if (!r.hit) throw new Error(`screen.waitForText: ${describe(want)} not on screen after ${timeout} ms; saw ${JSON.stringify(r.seen.map((t) => t.text))}`);
    return r.hit;
  }

  /**
   * Wait for `want` (timeout default 10 s) and tap its centre. Returns
   * { found: true, text, at: {x, y}, box }. A miss throws, unless `optional: true`, which
   * returns { found: false, text, seen }.
   */
  async tapText(want, opts = {}) {
    const timeout = opts.timeout != null ? opts.timeout : 10000;
    const r = await this._poll(want, opts, timeout);
    if (!r.hit) {
      if (opts.optional) return { found: false, text: describe(want), seen: r.seen.map((t) => t.text) };
      throw new Error(`screen.tapText: ${describe(want)} not on screen after ${timeout} ms; saw ${JSON.stringify(r.seen.map((t) => t.text))}`);
    }
    const at = { x: Math.round(r.hit.cx), y: Math.round(r.hit.cy) };
    await this.backend.tap(at.x, at.y);
    return { found: true, text: r.hit.text, at, box: r.hit };
  }

  /**
   * Press a button on a system alert, when one shows up within `timeout` ms (default 3000):
   * harmless when none does ({ found: false }).
   *   button — text, RegExp or a list tried in order (default Open / Allow / OK / Continue)
   *   title — the alert's title (a line CONTAINING it, or a RegExp). The button must then be
   *           the one nearest the title, within `maxDistance` (default 8 title-line heights),
   *           so other text with the same words elsewhere on screen is never pressed.
   * After the tap it looks again: `dismissed` says whether the title (or button) is gone.
   * Returns { found, tapped, button, at, title, dismissed }.
   */
  async acceptSystemAlert(button, opts = {}) {
    return this._pressAlert(button == null ? ACCEPT_BUTTONS : button, opts, 'acceptSystemAlert');
  }

  /** As acceptSystemAlert; the default buttons are Cancel / Don't Allow / Not Now / Close. */
  async dismissSystemAlert(button, opts = {}) {
    return this._pressAlert(button == null ? DISMISS_BUTTONS : button, opts, 'dismissSystemAlert');
  }

  async _pressAlert(button, opts, verb) {
    const buttons = Array.isArray(button) ? button : [button];
    const timeout = opts.timeout != null ? opts.timeout : 3000;
    const deadline = Date.now() + timeout;
    let seen = [];
    for (;;) {
      seen = await this.texts();
      const pick = findAlertButton(seen, buttons, opts);
      if (pick) {
        const at = { x: Math.round(pick.button.cx), y: Math.round(pick.button.cy) };
        await this.backend.tap(at.x, at.y);
        this.log(`${verb}: pressed "${pick.button.text}"${pick.title ? ` on "${pick.title.text}"` : ''} at ${at.x},${at.y}`);
        const dismissed = await this._gone(pick.title || pick.button, opts.settleMs != null ? opts.settleMs : 2500);
        return { found: true, tapped: true, button: pick.button.text, at, title: pick.title ? pick.title.text : null, dismissed };
      }
      if (Date.now() >= deadline) break;
      await sleep(this.pollMs);
    }
    return { found: false, tapped: false, seen: seen.map((t) => t.text) };
  }

  /** Wait until a line like `box` (same text, about the same place) is no longer on screen. */
  async _gone(box, ms) {
    const deadline = Date.now() + ms;
    for (;;) {
      await sleep(Math.min(this.pollMs, 500));
      const now = await this.texts();
      if (!now.some((t) => normaliseText(t.text) === normaliseText(box.text) && distance(t, box) < Math.max(box.h, 1) * 2)) return true;
      if (Date.now() >= deadline) return false;
    }
  }

  async _poll(want, opts, timeout) {
    const deadline = Date.now() + (timeout || 0);
    let seen = [];
    for (;;) {
      seen = await this.texts();
      const hit = selectText(seen, want, opts);
      if (hit) return { hit, seen };
      if (Date.now() >= deadline) return { hit: null, seen };
      await sleep(this.pollMs);
    }
  }
}

/**
 * The alert button to press on this screen, or null: with a title, the button nearest that
 * title (within maxDistance, default 8 title heights); without, the first exact match.
 */
function findAlertButton(boxes, buttons, opts = {}) {
  let title = null;
  if (opts.title != null) {
    title = selectText(boxes, opts.title, { exact: false, ignoreCase: opts.ignoreCase });
    if (!title) return null;
  }
  for (const b of buttons) {
    const sel = { exact: opts.exact !== false, ignoreCase: opts.ignoreCase };
    if (title) {
      sel.near = title;
      sel.maxDistance = opts.maxDistance != null ? opts.maxDistance : title.h * 8;
    }
    const hit = selectText(boxes, b, sel);
    if (hit) return { button: hit, title };
  }
  return null;
}

function describe(want) {
  return want instanceof RegExp ? String(want) : JSON.stringify(String(want));
}

/** For drivers without a screen: every verb throws, naming the verb and the platform. */
function unsupportedScreen(platform, why) {
  const fail = (verb) => async () => {
    throw new Error(`${verb} is not supported on the ${platform} driver${why ? ` (${why})` : ''}`);
  };
  return {
    unsupported: true,
    texts: fail('screen.texts'),
    findText: fail('screen.findText'),
    waitForText: fail('screen.waitForText'),
    tapText: fail('screen.tapText'),
    acceptSystemAlert: fail('device.acceptSystemAlert'),
    dismissSystemAlert: fail('device.dismissSystemAlert'),
  };
}

module.exports = {
  ScreenText,
  iosSimulatorBackend,
  androidBackend,
  unsupportedScreen,
  selectText,
  findAlertButton,
  textMatches,
  normaliseText,
  pixelsToPoints,
  scaleFor,
  pngSize,
  parseUiautomatorXml,
  ocrBinary,
  ocrImage,
  OCR_SOURCE,
};
