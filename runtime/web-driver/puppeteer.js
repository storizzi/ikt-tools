'use strict';
/**
 * A SECOND implementation of the web-driver contract, using Puppeteer.
 *
 * ⚠️ ITS REASON FOR EXISTING IS TO FALSIFY THE ABSTRACTION. One driver behind an interface
 * proves nothing — the interface will have quietly grown the shape of its only implementation.
 * Puppeteer was chosen over a hosted Playwright endpoint (Browserless, Browserbase) precisely
 * because those speak the SAME API: swapping to one exercises a connection string, not the seam.
 * This is a different library with a different vocabulary, and the same scenario must run on it
 * unchanged, with no `.ikt` file and no generated file edited.
 *
 * Where the two libraries genuinely differ, the difference is absorbed HERE:
 *   - no `fill()`      → triple-click to select, then type, so React sees real key events
 *   - no `getByText()` → Puppeteer's `text/` pseudo-selector
 *   - console capture and lifecycle differ in detail but not in contract
 */

const path = require('path');
const fs = require('fs');
const { assertConformant, MISSING, chromiumArgs, elementState, nameMatches, normaliseText } = require('./contract');

/**
 * ⚠️ RESOLVE FROM THE CONSUMER, NOT FROM HERE. IKT is usually a `file:` dependency, so this
 * module's real path is the IKT checkout — and a bare `require('puppeteer')` therefore looks for
 * the library in IKT's node_modules, where it correctly is not, because IKT does not depend on
 * it. The consumer installed it; resolve where the consumer is. Falls back to a plain require
 * so a normally-installed (non-symlinked) IKT still works.
 */
function loadPuppeteer(resolveFrom) {
  const paths = [resolveFrom, process.cwd()].filter(Boolean);
  // puppeteer-core too: the same library without a bundled browser (give it executablePath).
  for (const name of ['puppeteer', 'puppeteer-core']) {
    try { return require(require.resolve(name, { paths })); } catch { /* try the plain path */ }
    try { return require(name); } catch { /* next */ }
  }
  return MISSING;
}

/** Contract verbs that take a text, expressed as Puppeteer's text selector. */
const textSel = (t) => `text/${String(t)}`;

/** "Control+Shift+K" → ['Control', 'Shift', 'K']; "+" and a trailing "++" keep the plus key. */
function splitChord(key) {
  if (key === '+') return ['+'];
  const plusKey = key.endsWith('++');
  const parts = (plusKey ? key.slice(0, -2) : key).split('+').filter(Boolean);
  return plusKey ? [...parts, '+'] : parts;
}

/**
 * The editing command a chord stands for on this platform (Meta on macOS, Control elsewhere,
 * no other modifier), as Chromium names them, or null.
 */
function editingCommands(modifiers, key, platform = process.platform) {
  const mod = platform === 'darwin' ? 'Meta' : 'Control';
  if (modifiers.length !== 1 || modifiers[0] !== mod) return null;
  const command = { v: 'Paste', c: 'Copy', x: 'Cut', a: 'SelectAll' }[String(key).toLowerCase()];
  return command ? [command] : null;
}

/** An XPath string literal for any text (XPath 1 has no escapes: split on one kind of quote). */
const xpathLiteral = (t) => (!t.includes('"') ? `"${t}"` : !t.includes("'") ? `'${t}'`
  : `concat(${t.split('"').map((part) => `"${part}"`).join(`, '"', `)})`);

/**
 * An element whose whole visible text is `t` (whitespace collapsed), and the innermost such one:
 * `text/` matches part of a text, and a bare normalize-space(.) test also matches every wrapper.
 */
function exactTextSel(t) {
  const lit = xpathLiteral(normaliseText(t));
  return `::-p-xpath(//*[normalize-space(.)=${lit} and not(*[normalize-space(.)=${lit}])])`;
}

class PuppeteerDriver {
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || '').replace(/\/$/, '');
    this.headed = !!opts.headed;
    this.timeout = opts.timeout || 15000;
    this.outDir = opts.outDir || null;
    // Where the CONSUMER lives, so its node_modules is searched (see the loader above).
    this.resolveFrom = opts.resolveFrom || null;
    this.viewport = opts.viewport || { width: 1280, height: 900 };
    this.hasTouch = !!opts.hasTouch;
    this.ignoreHTTPSErrors = !!opts.ignoreHTTPSErrors;
    this.permissions = opts.permissions || null;
    this.slowMo = opts.slowMo || 0;
    this.args = Array.isArray(opts.args) ? opts.args : [];
    this.executablePath = opts.executablePath || null;
    this.errors = [];
    this.browser = null;
    this.page = null;
  }

  async launch() {
    const pptr = loadPuppeteer(this.resolveFrom);
    if (pptr === MISSING) throw Object.assign(new Error('puppeteer is not installed'), { code: 'DRIVER_MISSING' });
    this.browser = await pptr.launch({
      headless: !this.headed,
      slowMo: this.slowMo,
      args: chromiumArgs(this),
      defaultViewport: { ...this.viewport, hasTouch: !!this.hasTouch },
      acceptInsecureCerts: !!this.ignoreHTTPSErrors,
      ...(this.executablePath ? { executablePath: this.executablePath } : {}),
    });
    this.page = await this.browser.newPage();
    if (this.permissions && this.permissions.length && this.baseUrl) {
      // ⚠️ Puppeteer's 'clipboard-write' is CDP clipboardReadWrite, which Chromium no longer counts
      // for navigator.clipboard.writeText(): that needs clipboardSanitizedWrite ("Write permission
      // denied" without it). Playwright grants both under the one name, so this does too.
      const perms = this.permissions.includes('clipboard-write') && !this.permissions.includes('clipboard-sanitized-write')
        ? [...this.permissions, 'clipboard-sanitized-write'] : this.permissions;
      try { await this.browser.defaultBrowserContext().overridePermissions(this.baseUrl, perms); }
      catch { /* unsupported — non-fatal, same as the other driver */ }
    }
    this.page.setDefaultTimeout(this.timeout);
    this.page.on('console', (m) => { if (m.type() === 'error') this.errors.push(m.text()); });
    this.page.on('pageerror', (e) => this.errors.push(String(e && e.message ? e.message : e)));
  }

  async close() {
    if (this._dismissTimer) { clearInterval(this._dismissTimer); this._dismissTimer = null; }
    try { if (this.browser) await this.browser.close(); } catch { /* teardown must not fail a run */ }
    this.browser = null; this.page = null;
  }

  _url(p) {
    const s = String(p || '');
    return /^https?:\/\//.test(s) ? s : this.baseUrl + (s.startsWith('/') ? s : `/${s}`);
  }

  async navigateTo(p, opts = {}) { await this.page.goto(this._url(p), { waitUntil: opts.waitUntil || 'domcontentloaded', timeout: opts.timeout || this.timeout }); }
  async getUrl() { return this.page.url(); }
  async reload() { await this.page.reload({ waitUntil: 'domcontentloaded', timeout: this.timeout }); }

  /**
   * ⚠️ Puppeteer has no `fill()`. Typing alone APPENDS, so an existing value must be cleared —
   * and it must be cleared the way a user does it (select-all, then type), because a React
   * controlled input ignores a value written straight onto the element.
   */
  async fillField(selector, value) {
    await this.page.waitForSelector(selector, { visible: true, timeout: this.timeout });
    await this.page.click(selector, { clickCount: 3 });
    await this.page.type(selector, String(value));
  }

  async clickSelector(selector) {
    await this.page.waitForSelector(selector, { visible: true, timeout: this.timeout });
    await this.page.click(selector);
  }

  async clickText(text, opts = {}) {
    const sel = opts.exact ? exactTextSel(text) : textSel(text);
    await this.page.waitForSelector(sel, { visible: true, timeout: this.timeout });
    await this.page.click(sel);
  }

  /**
   * ⚠️ Puppeteer presses ONE key: a chord ("Meta+V") is held down modifier by modifier here.
   * ⚠️ And a key event alone edits nothing: Chromium pastes, copies or selects all only for an
   * editing command sent with it, which Playwright adds for the platform's shortcuts. Without it
   * Meta+V in a terminal pasted nothing (every scenario of one consumer that types a line, 4 Nov 2026).
   */
  async pressKey(key) {
    const parts = splitChord(String(key));
    const main = parts.pop();
    const commands = editingCommands(parts, main);
    for (const m of parts) await this.page.keyboard.down(m);
    try { await this.page.keyboard.press(main, commands ? { commands } : undefined); }
    finally { for (const m of parts.reverse()) await this.page.keyboard.up(m); }
  }

  async waitForText(text, opts = {}) {
    await this.page.waitForSelector(opts.exact ? exactTextSel(text) : textSel(text), { visible: true, timeout: opts.timeout || this.timeout });
  }

  async waitForSelector(selector, opts = {}) {
    await this.page.waitForSelector(selector, { visible: true, timeout: opts.timeout || this.timeout });
  }

  async isTextVisible(text, opts = {}) {
    try { return !!(await this.page.$(opts.exact ? exactTextSel(text) : textSel(text))); } catch { return false; }
  }

  async isVisible(selector) {
    try {
      const el = await this.page.$(selector);
      if (!el) return false;
      const box = await el.boundingBox();
      return !!box;
    } catch { return false; }
  }

  async textContent() {
    try { return await this.page.evaluate(() => document.body.innerText || ''); } catch { return ''; }
  }

  async evalInPage(fn) { return this.page.evaluate(fn); }

  async screenshot(name) {
    if (!this.outDir) return null;
    try {
      fs.mkdirSync(this.outDir, { recursive: true });
      const file = path.join(this.outDir, `${String(name).replace(/[^\w.-]+/g, '-')}.png`);
      await this.page.screenshot({ path: file, fullPage: true });
      return file;
    } catch { return null; }
  }


  // ── launch-option-driven capabilities ─────────────────────────────────────
  // ⚠️ Puppeteer has no dragAndDrop(); both drags are done with the mouse, which is also the
  // only way either engine drives a POINTER drag rather than an HTML5 one.
  async dragTo(fromSelector, toSelector) {
    const a = await this.page.$(fromSelector);
    const b = await this.page.$(toSelector);
    if (!a || !b) throw new Error(`dragTo: missing ${!a ? fromSelector : toSelector}`);
    const ba = await a.boundingBox(); const bb = await b.boundingBox();
    await this.page.mouse.move(ba.x + ba.width / 2, ba.y + ba.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 12 });
    await this.page.mouse.up();
  }

  async dragToPoint(fromSelector, x, y) {
    const el = await this.page.$(fromSelector);
    if (!el) throw new Error(`dragToPoint: ${fromSelector} not found`);
    const box = await el.boundingBox();
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(x, y, { steps: 12 });
    await this.page.mouse.up();
  }

  async setInputFiles(selector, paths) {
    const el = await this.page.$(selector);
    if (!el) throw new Error(`setInputFiles: ${selector} not found`);
    await el.uploadFile(...(Array.isArray(paths) ? paths : [paths]));
  }

  async setClipboard(text) {
    await this.page.evaluate((t) => navigator.clipboard.writeText(t), String(text));
  }

  async paste(selector) {
    await this.page.click(selector);
    await this.pressKey(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  }

  async setOffline(offline) {
    await this.page.setOfflineMode(!!offline);
    this._offline = !!offline;
  }

  async isOffline() { return !!this._offline; }


  // ── controls by role, the pointer and the window ──────────────────────────
  /**
   * The visible elements a role query (see contract.js) matches, in document order.
   *
   * ⚠️ Puppeteer's `aria/` selector matches a name EXACTLY and knows no RegExp, so the elements
   * are found by role alone and each one's accessible name is read from the accessibility tree
   * (the same name assistive tech gets), then matched here.
   */
  async _roleMatches(role, name, opts = {}) {
    const root = opts.within ? await this.page.$(opts.within) : this.page;
    if (!root) return [];
    const found = [];
    for (const el of await root.$$(`aria/[role="${role}"]`)) {
      if (!(await el.boundingBox())) continue;
      if (name != null) {
        const node = await this.page.accessibility.snapshot({ root: el, interestingOnly: false });
        if (!nameMatches(node && node.name, name, opts)) continue;
      }
      found.push(el);
      if (opts.one) break;
    }
    return found;
  }

  async _roleFirst(role, name, opts = {}) {
    return (await this._roleMatches(role, name, { ...opts, one: true }))[0] || null;
  }

  async _poll(what, test, timeout) {
    const deadline = Date.now() + (timeout || this.timeout);
    for (;;) {
      const v = await test();
      if (v) return v;
      if (Date.now() >= deadline) throw new Error(`timed out after ${timeout || this.timeout}ms waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  _describe(role, name) { return `${role}${name == null ? '' : ` "${name}"`}`; }

  async clickRole(role, name, opts = {}) {
    const el = await this._poll(this._describe(role, name), () => this._roleFirst(role, name, opts), opts.timeout);
    await el.click();
  }

  async waitForRole(role, name, opts = {}) {
    const gone = opts.state === 'gone';
    await this._poll(`${this._describe(role, name)} to ${gone ? 'go' : 'show'}`,
      async () => (gone ? !(await this._roleFirst(role, name, opts)) : !!(await this._roleFirst(role, name, opts))), opts.timeout);
  }

  async isRoleVisible(role, name, opts = {}) {
    try { return !!(await this._roleFirst(role, name, opts)); } catch { return false; }
  }

  async roleState(role, name, opts = {}) {
    const el = await this._roleFirst(role, name, opts);
    return el ? el.evaluate(elementState) : null;
  }

  async roleBox(role, name, opts = {}) {
    const el = await this._roleFirst(role, name, opts);
    return el ? el.boundingBox() : null;
  }

  /**
   * ⚠️ Puppeteer has no locator handler (Playwright's addLocatorHandler), so this looks every
   * quarter second. A prompt can therefore show for up to that long before it goes: an action
   * in that window waits for it the way it waits for any covered element.
   */
  async autoDismiss(role, name, opts = {}) {
    this._dismiss = (this._dismiss || []).concat([{ role, name, opts }]);
    if (this._dismissTimer) return;
    let busy = false;
    this._dismissTimer = setInterval(async () => {
      if (busy || !this.page) return;
      busy = true;
      try {
        for (const d of this._dismiss) {
          const el = await this._roleFirst(d.role, d.name, d.opts).catch(() => null);
          if (el) await el.click().catch(() => {});
        }
      } finally { busy = false; }
    }, 250);
    this._dismissTimer.unref?.();
  }

  async waitForGone(selector, opts = {}) {
    await this._poll(`${selector} to go`, async () => {
      for (const el of await this.page.$$(selector)) if (await el.boundingBox()) return false;
      return true;
    }, opts.timeout);
  }

  async focus(selector) {
    await this.page.waitForSelector(selector, { timeout: this.timeout });
    await this.page.focus(selector);
  }

  async typeText(text) { await this.page.keyboard.type(String(text)); }

  async selectOption(selector, value) {
    await this.page.waitForSelector(selector, { visible: true, timeout: this.timeout });
    await this.page.select(selector, String(value));
  }

  async boundingBox(selector, opts = {}) {
    const el = await this.page.$(selector);
    if (!el) return null;
    if (opts.scroll) await el.evaluate((e) => e.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return el.boundingBox();
  }

  async clickAt(x, y) { await this.page.mouse.click(x, y); }

  async wheelAt(x, y, deltaX, deltaY) {
    await this.page.mouse.move(x, y);
    await this.page.mouse.wheel({ deltaX: deltaX || 0, deltaY: deltaY || 0 });
  }

  async getViewport() {
    const v = this.page.viewport() || this.viewport;
    return { width: v.width, height: v.height };
  }

  // Puppeteer's viewport also carries touch and scale: keep them, change only the size.
  async setViewport({ width, height }) {
    await this.page.setViewport({ ...(this.page.viewport() || {}), hasTouch: !!this.hasTouch, width, height });
  }

  async bringToFront() { await this.page.bringToFront(); }


  /**
   * ⚠️ MIGRATION AID, AND A DEBT. Returns the underlying page object of whatever library this
   * driver wraps. It exists because a consumer moving off a private driver has app verbs written
   * directly against that library — one consumer had 66 such calls, another 218 (none since 2026-11-04) — and rewriting them
   * all before anything can move is how a migration never starts.
   *
   * Every call to this is a line of app code still bound to one library: an app that uses it
   * CANNOT swap drivers, which is the whole benefit. Treat the count as the migration's
   * remaining work, and delete this usage as verbs are ported.
   */
  nativePage() { return this.page; }

  async consoleErrors() { return this.errors.slice(); }
  async clearConsole() { this.errors.length = 0; }
}

function create(opts = {}) {
  if (loadPuppeteer(opts.resolveFrom) === MISSING) return MISSING;
  return assertConformant(new PuppeteerDriver(opts), 'puppeteer');
}

// ⚠️ The CLASS is exported so conformance can be checked WITHOUT the library installed.
// `create()` guards on the package, so a contract test that goes through it can only ever
// report "not installed" here — and IKT ships these drivers without depending on either
// library, so that would mean the code IKT ships is never verified by IKT.
module.exports = { create, MISSING, PuppeteerDriver, splitChord, editingCommands };
