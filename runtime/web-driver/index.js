'use strict';
/**
 * WEB DRIVER SELECTION — pick an implementation of the contract by name.
 *
 * ⚠️ THE POINT OF THIS MODULE is that swapping the browser-automation library is a config
 * change, not a rewrite. A compiled `@ui` scenario calls contract verbs (`browser.clickText`);
 * the consumer's harness binds those verbs to whatever this returns; nothing in a scenario, a
 * generated file, or an app's page objects ever names a library.
 *
 * That claim is FALSIFIABLE rather than asserted: two implementations ship here, Playwright and
 * Puppeteer, and the same compiled scenario runs on either with nothing edited. A hosted
 * Playwright endpoint (Browserless, Browserbase) would NOT have proved it — those speak the same
 * API, so swapping to one exercises a connection string, not the seam.
 *
 * ⚠️ NEITHER LIBRARY IS A DEPENDENCY OF IKT. Each driver requires its package lazily and returns
 * MISSING when it is absent, so a consumer installs only what it uses and a harness can report
 * "not installed" as a SKIP rather than a failure. Conflating those two is how a suite silently
 * stops running and nobody notices.
 *
 * Add an implementation: a sibling module exporting `create(opts)`, plus one line in DRIVERS.
 */

const { MISSING } = require('./contract');

const DRIVERS = {
  playwright: () => require('./playwright').create,
  puppeteer: () => require('./puppeteer').create,
};

const DEFAULT_DRIVER = 'playwright';

/**
 * @param {object} [opts]
 *   driver   explicit name; else `opts.envVar` in the environment; else 'playwright'
 *   envVar   which environment variable names the driver (default IKT_WEB_DRIVER) — a
 *            parameter, not a constant, so an app may keep its own conventional name
 *   baseUrl, headed, timeout, outDir  passed straight to the driver
 * @returns {{name: string, driver: object|Symbol}} driver is MISSING when its package is absent.
 */
function createDriver(opts = {}) {
  const envVar = opts.envVar || 'IKT_WEB_DRIVER';
  const name = String(opts.driver || process.env[envVar] || DEFAULT_DRIVER).toLowerCase();
  const factory = DRIVERS[name];
  if (!factory) {
    // Loudly, never a silent fallback: falling back would run the suite on a driver nobody
    // asked for and report a pass for a configuration that was never exercised.
    throw new Error(`unknown web driver "${name}". Known: ${Object.keys(DRIVERS).join(', ')}`);
  }
  return { name, driver: factory()(opts) };
}

module.exports = { createDriver, DRIVER_NAMES: Object.keys(DRIVERS), DEFAULT_DRIVER, MISSING };
