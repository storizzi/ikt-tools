'use strict';
// The web-driver contract, and every implementation of it.
//
// ⚠️ ONE IMPLEMENTATION BEHIND AN INTERFACE PROVES NOTHING — the interface quietly becomes a
// description of its only implementation, and the day you swap it you find the abstraction
// leaked. So two ship here, Playwright and Puppeteer, and a consumer's compiled `@ui` scenario
// runs on either with no scenario, no generated file and no page object edited. Puppeteer was
// chosen over a hosted Playwright endpoint (Browserless, Browserbase) precisely because those
// speak the SAME API: swapping to one exercises a connection string, not the seam.
//
// This test launches no browser and reaches no network — it is the cheap continuous half.
// Neither library is a dependency of IKT, so a driver whose package is absent is reported as
// unchecked, never as a pass.

const { VERBS, VERB_NAMES, assertConformant, MISSING, chromiumArgs } = require('../runtime/web-driver/contract');
const { createDriver, DRIVER_NAMES, DEFAULT_DRIVER } = require('../runtime/web-driver');

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('  ✓ ' + name); }
  else { failures++; console.log('  ✗ ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}

console.log('\n[contract]');
check('declares verbs', VERB_NAMES.length > 10, VERB_NAMES.length);
check('every verb says what it must do',
  VERB_NAMES.every((v) => typeof VERBS[v] === 'string' && VERBS[v].length > 12),
  VERB_NAMES.filter((v) => !VERBS[v] || VERBS[v].length <= 12));
check('assertConformant rejects an incomplete driver', (() => {
  try { assertConformant({ navigateTo() {} }, 'stub'); return false; } catch (e) { return /missing:/.test(e.message); }
})());
check('…and names what is missing, so the gap is actionable', (() => {
  try { assertConformant({}, 'stub'); return false; } catch (e) { return e.message.includes('clickText'); }
})());
// ⚠️ ONE shared sentinel. Each driver used to define its own Symbol(), so `driver === MISSING`
// compared symbols from different modules and was always false — an absent package then looked
// like a live driver and failed with a confusing stack instead of skipping.
check('MISSING is a single shared symbol', MISSING === Symbol.for('ikt.web-driver.missing'));
check('…and every driver module reports the same one',
  require('../runtime/web-driver/playwright').MISSING === require('../runtime/web-driver/puppeteer').MISSING);

console.log('\n[implementations]');
check('more than one driver ships', DRIVER_NAMES.length >= 2, DRIVER_NAMES);
check('the default is one of them', DRIVER_NAMES.includes(DEFAULT_DRIVER), DEFAULT_DRIVER);
// ⚠️ CHECK THE CLASS, NOT A CONSTRUCTED INSTANCE. `createDriver()` returns MISSING when the
// library is absent, and neither is a dependency of IKT — so going through it meant IKT never
// verified the drivers IKT ships. The prototype needs no browser and no package.
const CLASSES = {
  playwright: require('../runtime/web-driver/playwright').PlaywrightDriver,
  puppeteer: require('../runtime/web-driver/puppeteer').PuppeteerDriver,
};
for (const name of DRIVER_NAMES) {
  const Cls = CLASSES[name];
  check(`${name} exports its class for verification`, typeof Cls === 'function');
  if (typeof Cls !== 'function') continue;
  const missing = VERB_NAMES.filter((v) => typeof Cls.prototype[v] !== 'function');
  check(`${name} implements the whole contract`, missing.length === 0, missing);
}
// And the runtime path still behaves when a package genuinely is absent.
for (const name of DRIVER_NAMES) {
  const made = createDriver({ driver: name, baseUrl: 'http://example.invalid' });
  const ok = made.driver === MISSING || VERB_NAMES.every((v) => typeof made.driver[v] === 'function');
  check(`${name}: createDriver returns either MISSING or a conformant driver`, ok);
}

console.log('\n[chords]');
const { splitChord } = require('../runtime/web-driver/puppeteer');
check('a chord splits into modifiers and a key', JSON.stringify(splitChord('Control+Shift+K')) === '["Control","Shift","K"]');
check('a single key is itself', JSON.stringify(splitChord('Enter')) === '["Enter"]');
const { editingCommands } = require('../runtime/web-driver/puppeteer');
check('the platform paste chord carries the Paste command',
  JSON.stringify(editingCommands(['Meta'], 'V', 'darwin')) === '["Paste"]' && JSON.stringify(editingCommands(['Control'], 'v', 'linux')) === '["Paste"]');
check('…and nothing else does (Control+C stays an interrupt on macOS, Shift+Meta+V is not a paste)',
  editingCommands(['Control'], 'C', 'darwin') === null && editingCommands(['Shift', 'Meta'], 'V', 'darwin') === null && editingCommands([], 'v', 'darwin') === null);
check('the plus key alone, and last in a chord', JSON.stringify(splitChord('+')) === '["+"]' && JSON.stringify(splitChord('Shift++')) === '["Shift","+"]');

console.log('\n[selection]');
check('an unknown driver throws rather than falling back', (() => {
  try { createDriver({ driver: 'nope' }); return false; } catch (e) { return /unknown web driver/.test(e.message); }
})());
// The env var is a PARAMETER so a consuming app can keep its own conventional name.
process.env.__IKT_TEST_DRIVER = 'puppeteer';
check('the env var naming the driver is configurable',
  createDriver({ envVar: '__IKT_TEST_DRIVER', baseUrl: 'http://x' }).name === 'puppeteer');
delete process.env.__IKT_TEST_DRIVER;
check('an explicit name beats the environment', (() => {
  process.env.IKT_WEB_DRIVER = 'puppeteer';
  const n = createDriver({ driver: 'playwright', baseUrl: 'http://x' }).name;
  delete process.env.IKT_WEB_DRIVER;
  return n === 'playwright';
})());

console.log('\n[launch args]');
// Headless Chromium no longer falls back to software GL by itself, so every 3D page failed to
// get a WebGL context. Headless launches permit it; headed ones use the GPU and add nothing.
check('headless permits software WebGL', chromiumArgs({ headed: false }).includes('--enable-unsafe-swiftshader'));
check('headed adds no switch of its own', chromiumArgs({ headed: true }).length === 0);
check("the consumer's args follow the driver's",
  JSON.stringify(chromiumArgs({ headed: false, args: ['--x'] })) === JSON.stringify(['--enable-unsafe-swiftshader', '--x']));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: the web-driver contract holds across every shipped implementation.');
