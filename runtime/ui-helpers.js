'use strict';
/**
 * UI HELPERS — the verbs every phone / desktop scenario ends up writing by hand,
 * once, on the driver, in the APP's coordinates.
 *
 *   attachUiHelpers(driver, app)
 *
 * adds to `driver` (the scenario's `browser`):
 *   tapRect(rect, {dx, dy})        tap the middle of a rect (or rect + dx/dy). Takes a rect
 *                                  {x, y, width, height} or a remote reply whose
 *                                  .result.data is one
 *   tapKey(key, opts)              read the rect of an on-screen element by its key and tap
 *                                  it; opts.scroll: scroll it into view first (scrollIntoView
 *                                  options apply)
 *   windowSize()                   {width, height} of the app window in app points
 *   scrollIntoView(key, opts)      swipe until the element is inside the visible area, wait
 *                                  for the scroll to stop, return its rect
 *   waitForKeyboard(opts)          wait until the on-screen keyboard is up (or down with
 *                                  {visible: false}); returns its state
 *   dismissKeyboard()              put the keyboard away ONLY when it is up (Android's Back
 *                                  with no keyboard leaves the app); true when it was up
 *
 * WHY: One consumer's scenarios held ~420 lines of "x + width / 2, y + height / 2" taps,
 * dozens of swipe-until-visible loops with fixed coordinates tuned for one phone (wrong
 * in landscape, wrong on Android where swipes are pixels), and keyboard checks written
 * differently in every file. Each loop forgot something: waiting for the fling to stop
 * (the tap landed 22 pt below the box), the keyboard covering the bottom of the screen,
 * or Back with no keyboard up quitting the app.
 *
 * The app side is the app's own remote control; tell the helpers how to read it:
 *   app.rect(key)      → {x, y, width, height} | null   (app points, screen-relative)
 *   app.window()       → {width, height}
 *   app.keyboard()     → {visible, height?, top?} | null   (optional: keyboard helpers)
 *   app.hideKeyboard() → put the keyboard away (optional; e.g. Android Back)
 * and the driver needs
 *   tapPoint(x, y)                 a tap at app points (TouchDrag.tap)
 *   swipePoint(x1, y1, x2, y2, o)  a swipe at app points (TouchDrag.swipe), for scrollIntoView
 *
 * Methods the driver already has are left alone (a driver may specialise one).
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A rect from a rect or a remote reply ({result: {success, data}}); null when there is none. */
function asRect(r) {
  if (!r) return null;
  if (r.result !== undefined) {
    if (r.result && r.result.success === false) return null;
    return asRect(r.result && r.result.data);
  }
  if (r.data !== undefined && r.x === undefined) return asRect(r.data);
  if (typeof r.x !== 'number' || typeof r.y !== 'number') return null;
  return { x: r.x, y: r.y, width: Number(r.width) || 0, height: Number(r.height) || 0 };
}

function attachUiHelpers(driver, app) {
  if (!driver) throw new Error('attachUiHelpers: no driver');
  if (!app || typeof app.rect !== 'function' || typeof app.window !== 'function') {
    throw new Error('attachUiHelpers: app needs rect(key) and window()');
  }
  const define = (name, fn) => { if (typeof driver[name] !== 'function') driver[name] = fn; };

  const readRect = async (key) => { try { return asRect(await app.rect(key)); } catch { return null; } };

  define('windowSize', async function windowSize() {
    const w = await app.window();
    if (!w || !(w.width > 0) || !(w.height > 0)) throw new Error(`windowSize: the app reported no window size (${JSON.stringify(w)})`);
    return { width: w.width, height: w.height };
  });

  define('tapRect', async function tapRect(rect, opts = {}) {
    const r = asRect(rect);
    if (!r) throw new Error(`tapRect: not a rect: ${JSON.stringify(rect)?.slice(0, 200)}`);
    const x = r.x + r.width / 2 + (opts.dx || 0);
    const y = r.y + r.height / 2 + (opts.dy || 0);
    await this.tapPoint(x, y);
    return { x, y };
  });

  define('waitForKeyboard', async function waitForKeyboard(opts = {}) {
    if (typeof app.keyboard !== 'function') throw new Error('waitForKeyboard: the app has no keyboard() reader');
    const want = opts.visible !== false;
    const timeoutMs = opts.timeoutMs ?? 5000;
    const intervalMs = opts.intervalMs ?? 250;
    const until = Date.now() + timeoutMs;
    let kb = null;
    for (;;) {
      try { kb = await app.keyboard(); } catch { kb = null; }
      if (!!(kb && kb.visible) === want) {
        // The keyboard's animation moves the layout for a moment after "shown".
        if (opts.settleMs !== 0) await sleep(opts.settleMs ?? 300);
        return kb || { visible: false };
      }
      if (Date.now() >= until) break;
      await sleep(intervalMs);
    }
    if (opts.soft) return kb || { visible: false };
    throw new Error(`waitForKeyboard: the keyboard did not ${want ? 'come up' : 'go away'} within ${timeoutMs} ms (last ${JSON.stringify(kb)})`);
  });

  define('dismissKeyboard', async function dismissKeyboard(opts = {}) {
    if (typeof app.keyboard !== 'function') throw new Error('dismissKeyboard: the app has no keyboard() reader');
    let kb = null;
    try { kb = await app.keyboard(); } catch { kb = null; }
    if (!kb || !kb.visible) return false;
    if (typeof app.hideKeyboard !== 'function') throw new Error('dismissKeyboard: the app has no hideKeyboard()');
    await app.hideKeyboard();
    await this.waitForKeyboard({ visible: false, timeoutMs: opts.timeoutMs ?? 3000, soft: true });
    return true;
  });

  define('scrollIntoView', async function scrollIntoView(key, opts = {}) {
    const read = opts.rect ? async () => asRect(await opts.rect()) : () => readRect(key);
    const maxSwipes = opts.maxSwipes ?? 8;
    const margin = opts.margin ?? 40;
    // How much of the element must show: its whole height, capped (a tall text box only
    // needs its first lines to take a tap).
    const need = (r) => Math.min(r.height, opts.visibleHeight ?? 60);
    let r = await read();
    if (!r) {
      if (opts.soft) return null;
      throw new Error(`scrollIntoView: no on-screen rect for ${key}`);
    }
    const win = await this.windowSize();
    const area = async () => {
      let bottom = win.height - margin;
      if (opts.keyboard !== false && typeof app.keyboard === 'function') {
        let kb = null;
        try { kb = await app.keyboard(); } catch { kb = null; }
        if (kb && kb.visible) bottom = Math.min(bottom, (kb.top ?? (win.height - (kb.height || 0))) - margin);
      }
      return { top: (opts.top ?? 0) + margin / 2, bottom };
    };
    let a = await area();
    let swipes = 0;
    const below = (q) => q.y + need(q) > a.bottom;
    const above = (q) => q.y < a.top;
    while ((below(r) || above(r)) && swipes < maxSwipes) {
      const span = Math.max(40, a.bottom - a.top);
      const x = opts.x ?? Math.min(win.width - 8, Math.max(8, r.x + Math.min(r.width, win.width) / 2));
      const far = a.top + span * 0.85;
      const near = a.top + span * 0.15;
      // Small moves for small distances: an element just below the edge should not be
      // flung past the top.
      const dist = below(r) ? (r.y + need(r)) - a.bottom : a.top - r.y;
      const travel = Math.min(far - near, Math.max(60, dist + margin));
      if (below(r)) await this.swipePoint(x, far, x, far - travel, { durationMs: opts.durationMs ?? 400 });
      else await this.swipePoint(x, near, x, near + travel, { durationMs: opts.durationMs ?? 400 });
      swipes++;
      await sleep(opts.pauseMs ?? 500);
      r = (await read()) || r;
      a = await area();
    }
    // A swipe's fling keeps scrolling after the read: read until the element stops moving.
    if (swipes > 0) {
      let prevY = null;
      for (let i = 0; i < 8 && (prevY === null || Math.abs(r.y - prevY) > 0.5); i++) {
        prevY = r.y;
        await sleep(400);
        r = (await read()) || r;
      }
    }
    if (below(r) || above(r)) {
      if (opts.soft) return r;
      throw new Error(`scrollIntoView: ${key} still outside the visible area after ${swipes} swipes (rect ${JSON.stringify(r)}, visible ${a.top}–${a.bottom})`);
    }
    return r;
  });

  define('tapKey', async function tapKey(key, opts = {}) {
    const r = opts.scroll ? await this.scrollIntoView(key, opts) : await readRect(key);
    if (!r) throw new Error(`tapKey: no on-screen rect for ${key}`);
    return this.tapRect(r, opts);
  });

  return driver;
}

module.exports = { attachUiHelpers, asRect };
