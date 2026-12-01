'use strict';
/**
 * ONE implementation of the web-driver contract, using Playwright.
 *
 * ⚠️ Playwright is required LAZILY and is an OPTIONAL dependency. Nothing outside this file
 * imports it, and no scenario or generated file names it — so a second driver is a sibling of
 * this file plus one line in index.js, not a migration. `MISSING` below is how the harness tells
 * "this driver's package is not installed" (skip the tier) apart from "the driver is broken"
 * (fail); conflating the two is how a suite silently stops running and nobody notices.
 */

const path = require('path');
const fs = require('fs');
const { assertConformant, MISSING, chromiumArgs, elementState } = require('./contract');

/**
 * ⚠️ RESOLVE FROM THE CONSUMER, NOT FROM HERE. IKT is usually a `file:` dependency, so this
 * module's real path is the IKT checkout — and a bare `require('playwright')` therefore looks for
 * the library in IKT's node_modules, where it correctly is not, because IKT does not depend on
 * it. The consumer installed it; resolve where the consumer is. Falls back to a plain require
 * so a normally-installed (non-symlinked) IKT still works.
 */
function loadPlaywright(resolveFrom) {
  const paths = [resolveFrom, process.cwd()].filter(Boolean);
  try { return require(require.resolve('playwright', { paths })); } catch { /* try the plain path */ }
  try { return require('playwright'); } catch { return MISSING; }
}

class PlaywrightDriver {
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
    const pw = loadPlaywright(this.resolveFrom);
    if (pw === MISSING) throw Object.assign(new Error('playwright is not installed'), { code: 'DRIVER_MISSING' });
    this.browser = await pw.chromium.launch({ headless: !this.headed, slowMo: this.slowMo, args: chromiumArgs(this), ...(this.executablePath ? { executablePath: this.executablePath } : {}) });
    const ctx = await this.browser.newContext({
      viewport: this.viewport,
      hasTouch: !!this.hasTouch,
      ignoreHTTPSErrors: !!this.ignoreHTTPSErrors,
    });
    // Best-effort by contract: engines and channels disagree about which permissions they
    // grant, and a refused grant must not stop a suite that does not depend on it.
    if (this.permissions && this.permissions.length) {
      try { await ctx.grantPermissions(this.permissions, this.baseUrl ? { origin: this.baseUrl } : undefined); }
      catch { /* unsupported on this channel — non-fatal */ }
    }
    this.page = await ctx.newPage();
    this.page.setDefaultTimeout(this.timeout);
    // Console errors are collected continuously. A React ReferenceError unmounts the tree and
    // leaves a BLANK page — the console is where the reason is, and the only place it exists.
    this.page.on('console', (m) => { if (m.type() === 'error') this.errors.push(m.text()); });
    this.page.on('pageerror', (e) => this.errors.push(String(e && e.message ? e.message : e)));
  }

  async close() {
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

  async fillField(selector, value) { await this.page.fill(selector, value, { timeout: this.timeout }); }
  async clickSelector(selector) { await this.page.click(selector, { timeout: this.timeout }); }

  /** Click by visible text — the intent-shaped verb scenarios should prefer over a CSS path. */
  async clickText(text, opts = {}) {
    const el = this.page.getByText(text, { exact: !!opts.exact }).first();
    await el.click({ timeout: opts.timeout || this.timeout });
  }

  async pressKey(key) { await this.page.keyboard.press(key); }

  async waitForText(text, opts = {}) {
    await this.page.getByText(text, { exact: !!opts.exact }).first()
      .waitFor({ state: 'visible', timeout: opts.timeout || this.timeout });
  }

  async waitForSelector(selector, opts = {}) {
    await this.page.waitForSelector(selector, { state: 'visible', timeout: opts.timeout || this.timeout });
  }

  async isTextVisible(text, opts = {}) {
    try { return await this.page.getByText(text, { exact: !!opts.exact }).first().isVisible(); }
    catch { return false; }
  }

  async isVisible(selector) {
    try { return await this.page.locator(selector).first().isVisible(); } catch { return false; }
  }

  async textContent() {
    try { return await this.page.evaluate(() => document.body.innerText || ''); } catch { return ''; }
  }

  async evalInPage(fn) { return this.page.evaluate(fn); }

  /** Best-effort by contract: a failed capture must never turn a passing test red. */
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
  async dragTo(fromSelector, toSelector) {
    await this.page.dragAndDrop(fromSelector, toSelector, { timeout: this.timeout });
  }

  async dragToPoint(fromSelector, x, y) {
    const el = this.page.locator(fromSelector).first();
    const box = await el.boundingBox();
    if (!box) throw new Error(`dragToPoint: ${fromSelector} has no box`);
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(x, y, { steps: 12 });   // steps: a single jump is often ignored
    await this.page.mouse.up();
  }

  async setInputFiles(selector, paths) {
    await this.page.setInputFiles(selector, paths);
  }

  async setClipboard(text) {
    await this.page.evaluate((t) => navigator.clipboard.writeText(t), String(text));
  }

  async paste(selector) {
    await this.page.click(selector);
    // A real paste, not a value assignment: frameworks listen for the event, not the property.
    await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  }

  async setOffline(offline) {
    await this.page.context().setOffline(!!offline);
    this._offline = !!offline;
  }

  async isOffline() { return !!this._offline; }


  // ── controls by role, the pointer and the window ──────────────────────────
  /** A role query (see contract.js) as a locator: Playwright matches accessible names itself. */
  _role(role, name, opts = {}) {
    const root = opts.within ? this.page.locator(opts.within).first() : this.page;
    const o = {};
    if (name != null) {
      o.name = name;
      if (!(name instanceof RegExp)) o.exact = opts.exact !== false;
    }
    return root.getByRole(role, o).filter({ visible: true }).first();
  }

  async clickRole(role, name, opts = {}) {
    await this._role(role, name, opts).click({ timeout: opts.timeout || this.timeout });
  }

  async waitForRole(role, name, opts = {}) {
    await this._role(role, name, opts)
      .waitFor({ state: opts.state === 'gone' ? 'hidden' : 'visible', timeout: opts.timeout || this.timeout });
  }

  async isRoleVisible(role, name, opts = {}) {
    try { return (await this._role(role, name, opts).count()) > 0; } catch { return false; }
  }

  async roleState(role, name, opts = {}) {
    const el = this._role(role, name, opts);
    if (!(await el.count())) return null;
    return el.evaluate(elementState);
  }

  async roleBox(role, name, opts = {}) {
    const el = this._role(role, name, opts);
    return (await el.count()) ? el.boundingBox() : null;
  }

  async autoDismiss(role, name, opts = {}) {
    await this.page.addLocatorHandler(this._role(role, name, opts), async (el) => { await el.click(); });
  }

  async waitForGone(selector, opts = {}) {
    await this.page.locator(selector).filter({ visible: true })
      .first().waitFor({ state: 'hidden', timeout: opts.timeout || this.timeout });
  }

  async focus(selector) { await this.page.locator(selector).first().focus({ timeout: this.timeout }); }
  async typeText(text) { await this.page.keyboard.type(String(text)); }

  async selectOption(selector, value) {
    await this.page.locator(selector).first().selectOption(String(value), { timeout: this.timeout });
  }

  async boundingBox(selector, opts = {}) {
    const el = this.page.locator(selector).first();
    if (!(await el.count())) return null;
    if (opts.scroll) await el.scrollIntoViewIfNeeded({ timeout: this.timeout });
    return el.boundingBox();
  }

  async clickAt(x, y) { await this.page.mouse.click(x, y); }

  async wheelAt(x, y, deltaX, deltaY) {
    await this.page.mouse.move(x, y);
    await this.page.mouse.wheel(deltaX || 0, deltaY || 0);
  }

  async getViewport() {
    const v = this.page.viewportSize() || this.viewport;
    return { width: v.width, height: v.height };
  }

  async setViewport({ width, height }) { await this.page.setViewportSize({ width, height }); }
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

/** @returns a conformant driver, or MISSING when playwright itself is not installed. */
function create(opts = {}) {
  if (loadPlaywright(opts.resolveFrom) === MISSING) return MISSING;
  return assertConformant(new PlaywrightDriver(opts), 'playwright');
}

// ⚠️ The CLASS is exported so conformance can be checked WITHOUT the library installed.
// `create()` guards on the package, so a contract test that goes through it can only ever
// report "not installed" here — and IKT ships these drivers without depending on either
// library, so that would mean the code IKT ships is never verified by IKT.
module.exports = { create, MISSING, PlaywrightDriver };
