'use strict';
/**
 * waitUntil(read, cond?, opts?) — read something again and again until it is what
 * the test wants, then return it; give up with a message that says what was last seen.
 *
 *   saved = waitUntil(() => remote.execute(s, "item.read", { id: id }, 15000),
 *                     (r) => r.result.data.title == "New", { tries: 10, intervalMs: 1000, message: "the title was saved" })
 *
 * Replaces the hand-written loop every UI and API suite grows:
 *   tries = 0; r = read(); while (!ok(r) && tries < 10) { sleep(1000); r = read(); tries = tries + 1 }
 * whose failure is the NEXT assertion's, far from the cause, and which forgets to
 * say what the value was.
 *
 *   read()        — sync or async; its result is what waitUntil returns
 *   cond(value)   — optional (default: the value is truthy); may be async. A throw in
 *                   read or cond counts as "not yet" (a rect that is not on screen yet)
 *   opts.tries        — attempts (default 10; or timeoutMs / intervalMs when timeoutMs is set)
 *   opts.intervalMs   — pause between attempts (default 500)
 *   opts.timeoutMs    — alternative to tries
 *   opts.message      — what was being waited for, for the failure
 *   opts.soft         — return the last value instead of throwing
 *
 * SELF-CONTAINED ON PURPOSE: the node generator emits this function's own source
 * inline (Function.prototype.toString), so a compiled test needs no dependency on
 * ikt-tools at run time. Nothing outside the function body may be used.
 */
async function waitUntil(read, cond, opts) {
  if (cond && typeof cond === 'object' && opts === undefined) { opts = cond; cond = undefined; }
  opts = opts || {};
  const intervalMs = opts.intervalMs != null ? Number(opts.intervalMs) : 500;
  const tries = opts.tries != null ? Math.max(1, Number(opts.tries))
    : opts.timeoutMs != null ? Math.max(1, Math.ceil(Number(opts.timeoutMs) / Math.max(1, intervalMs)) + 1)
      : 10;
  let last;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      last = await read();
      lastErr = undefined;
      if (cond ? await cond(last) : last) return last;
    } catch (e) {
      lastErr = e;
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (opts.soft) return last;
  let shown;
  try { shown = JSON.stringify(last); } catch { shown = String(last); }
  if (shown && shown.length > 400) shown = `${shown.slice(0, 400)}…`;
  const what = opts.message ? `${opts.message}: ` : '';
  const err = new Error(`waitUntil: ${what}not true after ${tries} tries ${intervalMs} ms apart; last value ${shown}${lastErr ? `; last error ${lastErr.message}` : ''}`);
  err.lastValue = last;
  throw err;
}

module.exports = { waitUntil };
