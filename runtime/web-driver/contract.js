'use strict';
/**
 * THE WEB DRIVER CONTRACT — the verbs a compiled `@ui @web` scenario may call.
 *
 * ⚠️ NO SCENARIO, AND NO GENERATED FILE, MAY EVER NAME PLAYWRIGHT. The .ikt source says
 * `browser.clickText("People")`; the harness binds that verb to whichever driver is configured.
 * Playwright is one implementation of this list, not the definition of it — the same way the
 * iOS tier binds the identical `browser` abstraction to `simctl`, which is not a browser at all.
 * That is what makes the driver swappable later (WebDriver, Puppeteer, a remote grid) without
 * touching a single scenario.
 *
 * The verbs are deliberately COARSE and intent-shaped. A scenario that says
 * `waitForText("Delivery")` still reads as a test plan a year later; one that says
 * `page.locator('div.css-1x2y3z').nth(2)` is a driver script with a CSS selector's lifespan.
 * Where a selector is unavoidable it belongs in the per-app adapter, not in the .ikt.
 */

/**
 * Options every driver must honour at launch.
 *
 * ⚠️ THE HARD BLOCKER FOR MIGRATION. The first version launched with a fixed viewport and no
 * other options, which is fine for one app and impossible for the next: one app needs
 * `hasTouch` (a sidebar test distinguishes a scroll from a drag) and clipboard permissions (it
 * exercises a real paste); another needs `ignoreHTTPSErrors`. Those are not app knowledge —
 * they are browser configuration, and a shared driver that cannot express them forces every
 * consumer to keep its own launcher, which is the fork this module exists to end.
 */
const LAUNCH_OPTIONS = {
  headed: 'boolean — run with a visible window.',
  viewport: '{width, height}',
  hasTouch: 'boolean — emit real touch events.',
  ignoreHTTPSErrors: 'boolean — accept self-signed certificates.',
  permissions: 'string[] — e.g. ["clipboard-read", "clipboard-write"], best-effort per engine.',
  timeout: 'number — default per-operation timeout in ms.',
  slowMo: 'number — pause this many ms between operations. A debugging aid every engine has, '
        + 'and the reason a consumer would otherwise keep its own launcher.',
  args: 'string[] — extra Chromium command-line switches, after the driver\'s own.',
  executablePath: 'string — a Chromium binary to launch instead of the engine\'s own download '
                + '(and the only way puppeteer-core, which downloads none, can launch).',
};

/**
 * The Chromium switches every driver launches with, then the consumer's `args`.
 *
 * Headless Chromium no longer falls back to its software GL (SwiftShader) on its own: without
 * --enable-unsafe-swiftshader, WebGL fails ("A WebGL context could not be created … Error
 * creating WebGL context") and any 3D page (three.js / R3F) never renders. Headed runs use the
 * GPU and need nothing. The flag only permits the software path; it changes nothing for pages
 * without WebGL.
 */
function chromiumArgs({ headed, args } = {}) {
  const base = headed ? [] : ['--enable-unsafe-swiftshader'];
  return [...base, ...(Array.isArray(args) ? args : [])];
}

/**
 * name → what it must do. A driver is conformant when it implements every one of these.
 * Keep the docs here rather than in an implementation: the next driver author reads THIS.
 */
const VERBS = {
  launch: 'Start the browser/session. Called once, before any scenario.',
  close: 'Tear it down. Must be safe to call twice and after a failed launch.',
  navigateTo: '(pathOrUrl, opts) Go to a path on the configured base URL, or an absolute URL. opts.waitUntil "load" waits for every resource (default "domcontentloaded"), opts.timeout overrides the default.',
  getUrl: '() → the current URL as a string.',
  reload: '() Reload the current page and wait for it to settle.',
  fillField: '(selector, value) Type into a field, firing whatever events the framework needs.',
  clickSelector: '(selector) Click the first match.',
  clickText: '(text, opts) Click the first element whose visible text contains this. Intent, not CSS. ⚠ AMBIGUOUS BY NATURE — a heading and its button often share a word ("Sign In"), and first-match wins, so use a selector in the app adapter when the target is a specific control.',
  pressKey: '(key) Send a key to the focused element. A chord names its modifiers first, joined by "+": "Control+U", "Meta+V", "Shift+Tab" ("+" alone, or last as in "Shift++", is the plus key).',
  waitForText: '(text, opts) Resolve once the text is visible; throw on timeout. opts.exact matches the whole text of an element instead of part of it (for clickText and isTextVisible too).',
  waitForSelector: '(selector, opts) Resolve once the selector is visible; throw on timeout.',
  isTextVisible: '(text, opts) → boolean, without throwing.',
  isVisible: '(selector) → boolean, without throwing.',
  textContent: '() → the page\'s visible text. Used for "the screen is not blank" assertions.',
  evalInPage: '(fn|string) Run something in page context and return the result.',
  screenshot: '(name) Best-effort capture. Must never throw — a failed screenshot must not turn a passing test red.',
  consoleErrors: '() → array of console errors seen since the last clearConsole().',
  clearConsole: '() Reset the console-error buffer.',

  // ── capabilities added when the first consumers migrated ──────────────────
  // ⚠️ NOT SPECULATIVE. Every verb below was already implemented, by hand, in at least one
  // consumer's private driver — this is the union of what they actually do, not a guess at what
  // an app might want. Anything only ONE app needs stayed in that app.
  dragTo: '(fromSelector, toSelector) Drag one element onto another. HTML5 drag and pointer '
        + 'drags differ; a driver must do whichever its engine supports.',
  dragToPoint: '(fromSelector, x, y) Drag an element to a viewport coordinate.',
  setInputFiles: '(selector, paths) Attach files to a file input without opening a real dialog.',
  setClipboard: '(text) Put text on the system clipboard so a real paste can be exercised.',
  paste: '(selector) Paste into an element the way a user does, not by setting .value.',
  setOffline: '(offline) Cut or restore the page\'s network. Offline-first apps are mostly '
            + 'untestable without it.',
  isOffline: '() → boolean, the state setOffline last put the page in.',

  // ── controls by role, the pointer and the window (a consumer's migration, 2026-11) ──────────
  // What was still left on nativePage() in one consumer's page objects when it went to zero: finding
  // a control the way assistive tech does (role + accessible name) rather than by CSS, the mouse
  // at a point, and the window size. Every one is engine-neutral; none is app knowledge.
  //
  // A ROLE QUERY is (role, name, opts). `name` is a string, matched against the whole accessible
  // name (whitespace collapsed, case kept) unless opts.exact is false (then: contains, any case),
  // or a RegExp tested against it, or null for any name. opts.within is a CSS selector whose
  // first match the search is confined to (a menu, a dialog). Only visible elements match, and
  // the first in document order wins.
  clickRole: '(role, name, opts) Click the first visible control with this role and accessible name, waiting for it up to opts.timeout.',
  waitForRole: '(role, name, opts) Resolve once such a control is visible, or with opts.state "gone" once none is; throw on timeout.',
  isRoleVisible: '(role, name, opts) → boolean, without throwing or waiting.',
  roleState: '(role, name, opts) → {checked, expanded, selected, disabled} of the first match (checked from the element for a native checkbox/radio, else aria-checked), or null when none is visible.',
  roleBox: '(role, name, opts) → {x, y, width, height} of the first match in viewport pixels (where to aim a gesture at a control), or null when none is visible.',
  autoDismiss: '(role, name, opts) From now on, whenever such a control shows (a prompt that can open at any time, e.g. a "keep your data?" dialog), click it so it cannot block the next action.',
  waitForGone: '(selector, opts) Resolve once nothing matching the selector is visible (absent or hidden); throw on timeout.',
  focus: '(selector) Focus the first match.',
  typeText: '(text) Type into the focused element key by key, as a person does (pressKey sends one key).',
  selectOption: '(selector, value) Choose the option with this value in a <select>, firing its change event.',
  boundingBox: '(selector, opts) → {x, y, width, height} of the first match in viewport pixels, or null when there is none. opts.scroll scrolls it into view first.',
  clickAt: '(x, y) A real mouse click at a viewport point (what lands there is the browser\'s hit test, not a chosen element).',
  wheelAt: '(x, y, deltaX, deltaY) Move the mouse to a point and turn the wheel there.',
  getViewport: '() → {width, height} of the page\'s window.',
  setViewport: '({width, height}) Resize the page\'s window; the page re-lays out as it would for a person resizing it.',
  bringToFront: '() Make this page the focused tab, which clipboard access needs.',
};

const VERB_NAMES = Object.keys(VERBS);

/**
 * Assert a driver implements the whole contract — called by the harness at startup.
 *
 * ⚠️ FAIL AT LOAD, NOT MID-SCENARIO. A missing verb otherwise surfaces as
 * `browser.clickText is not a function` twenty steps into a run, which reads as a broken test
 * rather than an incomplete driver — and only for the scenarios that happen to use that verb.
 */
function assertConformant(driver, name) {
  const missing = VERB_NAMES.filter((v) => typeof driver[v] !== 'function');
  if (missing.length) {
    throw new Error(
      `web driver "${name}" does not implement the contract — missing: ${missing.join(', ')}.\n`
      + `See tools/ikt/functional-tests/lib/web-driver/contract.js for what each verb must do.`);
  }
  return driver;
}

/**
 * The single sentinel meaning "this driver's package is not installed here".
 *
 * ⚠️ ONE symbol, shared. Each driver used to export its own, so `driver === MISSING` compared
 * symbols from different modules and was always false — the harness would then treat an absent
 * package as a live driver and fail with a confusing stack instead of skipping.
 */
const MISSING = Symbol.for('ikt.web-driver.missing');

/**
 * The state roleState() reports, read in the page. One function for every engine, so a checkbox
 * reads the same everywhere: a native input's own `checked`, else `aria-checked`.
 */
function elementState(el) {
  const aria = (n) => el.getAttribute(n);
  const native = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
  return {
    checked: native ? el.checked : aria('aria-checked') === 'true',
    expanded: aria('aria-expanded') === 'true',
    selected: aria('aria-selected') === 'true' || (el instanceof HTMLOptionElement && el.selected),
    disabled: !!el.disabled || aria('aria-disabled') === 'true',
  };
}

/** Whitespace collapsed and trimmed, the way accessible names and visible text are compared. */
const normaliseText = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();

/**
 * Does an accessible name match a role query's `name` (see the ROLE QUERY note above)? For a
 * driver whose engine has no name matching of its own.
 */
function nameMatches(actual, name, opts = {}) {
  if (name == null) return true;
  const got = normaliseText(actual);
  if (name instanceof RegExp) return name.test(got);
  const want = normaliseText(name);
  return opts.exact === false ? got.toLowerCase().includes(want.toLowerCase()) : got === want;
}

module.exports = { VERBS, VERB_NAMES, LAUNCH_OPTIONS, assertConformant, MISSING, chromiumArgs, elementState, normaliseText, nameMatches };
