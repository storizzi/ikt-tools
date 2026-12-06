'use strict';
/**
 * ikt-tools/runtime/node — THE node runtime for IKT-generated API suites.
 *
 * gen-node emits suites that require `../helpers/test-framework` and call:
 *
 *   const { suite, test, before, after, assert } = require('../helpers/test-framework');
 *   suite(name, ACTIONS, VERSIONS, async (ctx, { test, assert, before, after }) => { ... });
 *
 * Each consumer app's `helpers/test-framework.js` is a one-line re-export of
 * this module (the relative path is the generator's output contract; the
 * implementation lives here so the assert vocabulary and runner semantics
 * cannot drift per app — they had). If gen-node's emitted vocabulary grows,
 * grow it HERE, never in a consumer.
 *
 * Exports (union of every consumer's runner contract):
 *   suite/test/before/after  registration (multiple before/after hooks allowed;
 *                            test's actionIds argument is optional)
 *   assert                   the full assert vocabulary gen-node compiles against
 *   registry                 live suite list — entries carry both `fn` and `defFn`
 *                            (alias) so external runners can execute themselves
 *   runSuites(names, ctx)    filtering runner with per-action tracking; returns
 *                            { passed, failed, skipped, errors, tests[] }
 *                            (tests[] carries durationMs — metrics recorders rely on it —
 *                            and `ids`, a test's [ids], when it has any)
 *   run(ctx)                 run-everything runner; before-hook failure skips that
 *                            suite's tests; returns { passed, failed, failures }
 *   getTestedActions/getSuiteNames/printResults/reset
 *   skip(reason)             a test (or, from a before hook, the suite) is SKIPPED —
 *                            counted apart by both runners, never as a pass
 *   patch(obj, key, value)   replace a property until the current scope ends;
 *   onCleanup(fn)            run fn then (LIFO with patches). Scopes are opened by
 *   unitScope()/runEach()    the code gen-node emits for a `unit` with hooks
 *                            (runtime 'shared'): one per unit, one per test
 *
 * assert.equal is strict for primitives and JSON-deep for objects (a superset
 * of strict — anything strictly equal also passes). Use strictEqual to demand
 * identity, deepEqual to demand structural equality explicitly.
 *
 * No dependencies — Node built-ins only.
 */

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const colors = {
  green: (s) => paint('32', s),
  red: (s) => paint('31', s),
  yellow: (s) => paint('33', s),
  cyan: (s) => paint('36', s),
  bold: (s) => paint('1', s),
  dim: (s) => paint('2', s),
};

class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

const { makeShapeAsserts } = require('./assert-shape');
const { applyOverrides, restoreOverrides } = require('./overrides');
const { isDeepStrictEqual } = require('util');

const j = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

// --- skip / patch / scopes (unit suites) ---------------------------------------
//
// The python unit runtime (runtime/python/ikt_unit.py) has the same contract:
// skip() is a result of its own, and patch()/onCleanup() are undone when the
// innermost open scope closes — the test's, or the unit's when called from a
// `before all` — newest first, every undo run even when one throws.

class SkipError extends Error {
  constructor(reason) {
    super(reason ? String(reason) : 'skipped');
    this.name = 'IktSkip';
    this.iktSkip = true;
    this.reason = this.message;
  }
}

/** Stop here: this test (or, from a before hook, the whole suite) is skipped. */
function skip(reason) { throw new SkipError(reason); }

const isSkip = (e) => !!(e && e.iktSkip);

const scopes = [];

function currentScope(what) {
  if (!scopes.length) {
    throw new Error(`${what}() called outside a test or hook — nothing would ever undo it`);
  }
  return scopes[scopes.length - 1];
}

/** Run `fn` when the current test (or, from `before all`, the unit) ends. */
function onCleanup(fn) { currentScope('onCleanup').push(fn); return fn; }

/**
 * Set `target[key] = value` until the current scope closes. A key the target
 * does not have is refused unless `create` — a misspelt name would patch
 * nothing and the test would pass against the real code. Returns the value it
 * replaced, so a fake can call through.
 */
function patch(target, key, value, create = false) {
  const scope = currentScope('patch');
  if (target == null) throw new TypeError(`patch: cannot patch ${key} of ${target}`);
  if (!create && !(key in Object(target))) {
    throw new Error(`patch: the target has no property ${JSON.stringify(key)} (pass create = true to add one)`);
  }
  const own = Object.prototype.hasOwnProperty.call(target, key);
  const desc = own ? Object.getOwnPropertyDescriptor(target, key) : null;
  const previous = target[key];
  target[key] = value;
  scope.push(() => {
    if (own) Object.defineProperty(target, key, desc);
    else delete target[key];
  });
  return previous;
}

async function closeScope(scope) {
  const errors = [];
  while (scope.length) {
    const undo = scope.pop();
    try { await undo(); } catch (e) { errors.push(e); }
  }
  return errors;
}

/**
 * A unit's own scope: open() in its first before hook, close() in its last
 * after hook. close() undoes what `before all` patched and throws the first
 * undo error (the runners report a throwing after hook).
 */
function unitScope() {
  let scope = null;
  return {
    open() { scope = []; scopes.push(scope); },
    async close() {
      if (!scope) return;
      const i = scopes.lastIndexOf(scope);
      if (i >= 0) scopes.splice(i, 1);
      const errors = await closeScope(scope);
      scope = null;
      if (errors.length) throw errors[0];
    },
  };
}

/**
 * One test inside its own scope: before-each hooks, the body, then — however
 * those ended — the after-each hooks and the scope's undo. Rethrows the first
 * failure; a skip stands unless teardown then fails.
 */
async function runEach(hooks, body) {
  const scope = [];
  scopes.push(scope);
  let failure = null;
  let skipped = null;
  try {
    for (const h of (hooks && hooks.before) || []) await h();
    await body();
  } catch (e) {
    if (isSkip(e)) skipped = e; else failure = e;
  }
  for (const h of (hooks && hooks.after) || []) {
    try { await h(); } catch (e) {
      if (!isSkip(e) && !failure) failure = new Error(`after each: ${e.message}`);
    }
  }
  const i = scopes.lastIndexOf(scope);
  if (i >= 0) scopes.splice(i, 1);
  const undoErrors = await closeScope(scope);
  if (!failure && undoErrors.length) failure = new Error(`undoing a patch/cleanup: ${undoErrors[0].message}`);
  if (failure) throw failure;
  if (skipped) throw skipped;
}
function fail(msg, fallback) {
  throw new AssertionError(msg || fallback || 'assertion failed');
}

// --- assert vocabulary (the contract gen-node compiles against) --------------

const assert = {
  // Unconditional failure. NB: historically ABSENT from consumer runtimes, which made
  // the hand-rolled `try { call; assert.fail(msg) } catch (e) { assert.ok(e) }` pattern
  // pass vacuously (the catch swallowed the TypeError). Prefer the `assert.throws { }`
  // language construct for expected failures.
  fail(msg) {
    fail(msg, 'assert.fail called');
  },
  ok(value, msg) {
    if (!value) fail(msg, `Expected truthy, got ${j(value)}`);
  },
  // Strict for primitives; JSON-deep for objects/arrays (a forgiving superset:
  // anything strictly equal is also JSON-equal).
  equal(actual, expected, msg) {
    const same = (typeof actual === 'object' && actual !== null)
      ? j(actual) === j(expected)
      : actual === expected;
    if (!same) fail(msg, `Expected ${j(expected)}, got ${j(actual)}`);
  },
  notEqual(actual, expected, msg) {
    if (actual === expected) fail(msg, `Expected value to differ from ${j(expected)}`);
  },
  strictEqual(actual, expected, msg) {
    if (actual !== expected) fail(msg, `Expected ${j(actual)} === ${j(expected)}`);
  },
  notStrictEqual(actual, expected, msg) {
    if (actual === expected) fail(msg, `Expected values to differ, both ${j(actual)}`);
  },
  deepEqual(actual, expected, msg) {
    if (j(actual) !== j(expected)) {
      fail(msg, `Deep equality failed:\n  actual:   ${j(actual)}\n  expected: ${j(expected)}`);
    }
  },
  // Structural, type-strict equality (node's isDeepStrictEqual). deepEqual
  // compares JSON, so it cannot tell 1 from "1" once nested, or a key set to
  // undefined from a missing one. Unit suites always had this (they compile to
  // node's assert); API suites did not, so the same line compiled in one tier and
  // failed in the other with "assert.deepStrictEqual is not a function".
  deepStrictEqual(actual, expected, msg) {
    if (!isDeepStrictEqual(actual, expected)) {
      fail(msg, `Deep strict equality failed:\n  actual:   ${j(actual)}\n  expected: ${j(expected)}`);
    }
  },
  notDeepStrictEqual(actual, expected, msg) {
    if (isDeepStrictEqual(actual, expected)) fail(msg, `Expected values to differ, both ${j(actual)}`);
  },
  includes(haystack, needle, msg) {
    if (!haystack || typeof haystack.includes !== 'function' || !haystack.includes(needle)) {
      fail(msg, `${j(needle)} not in ${j(haystack)}`);
    }
  },
  // The absent case is a real assertion, not the leftover half of a pair. A test
  // that pins "the server must NOT report this" (a filtered result, a withheld
  // field, an id outside a page) has nothing to compare against without it, and
  // hand-rolling `assert.ok(!list.includes(x))` throws away the diagnostic — you
  // get "expected true" instead of the value and the list it was found in.
  notIncludes(haystack, needle, msg) {
    if (haystack && typeof haystack.includes === 'function' && haystack.includes(needle)) {
      fail(msg, `${j(needle)} should NOT be in ${j(haystack)}`);
    }
  },
  isObject(value, msg) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail(msg, `Expected object, got ${Array.isArray(value) ? 'array' : typeof value}`);
    }
  },
  isArray(value, msg) {
    if (!Array.isArray(value)) fail(msg, `Expected array, got ${value === null ? 'null' : typeof value}`);
  },
  isString(value, msg) {
    if (typeof value !== 'string') fail(msg, `Expected string, got ${typeof value}`);
  },
  isNumber(value, msg) {
    if (typeof value !== 'number' || Number.isNaN(value)) fail(msg, `Expected number, got ${typeof value}`);
  },
  // A module's exported SURFACE is a testable contract, not an implementation
  // detail: a chokepoint that stops exporting the entry point its callers need
  // gets routed around rather than extended. `typeof x === 'function'` is not
  // expressible in IKT (no prefix `typeof`), so without this the only way to
  // assert it was a truthiness check that passes for a string just as happily.
  isFunction(value, msg) {
    if (typeof value !== 'function') fail(msg, `Expected function, got ${value === null ? 'null' : typeof value}`);
  },
  hasProperty(obj, prop, msg) {
    if (!obj || typeof obj !== 'object' || !(prop in obj)) {
      fail(msg, `Object missing property "${prop}"${obj && typeof obj === 'object' ? ` (keys: ${Object.keys(obj).join(',')})` : ''}`);
    }
  },
  greaterThan(a, b, msg) {
    if (!(a > b)) fail(msg, `Expected ${j(a)} > ${j(b)}`);
  },
  notEmpty(arr, msg) {
    if (!Array.isArray(arr) || arr.length === 0) fail(msg, `Expected non-empty array, got ${j(arr)}`);
  },
  every(arr, prop, msg) {
    if (!Array.isArray(arr)) fail(msg, `Expected array for every(), got ${typeof arr}`);
    for (let i = 0; i < arr.length; i++) {
      if (!arr[i] || !arr[i][prop]) fail(msg, `Item at index ${i} missing truthy "${prop}"`);
    }
  },
  some(arr, prop, msg) {
    if (!Array.isArray(arr)) fail(msg, `Expected array for some(), got ${typeof arr}`);
    if (!arr.some((x) => x && x[prop])) fail(msg, `No items have truthy "${prop}"`);
  },
  async rejects(fn, msg) {
    try {
      await fn();
    } catch (err) {
      return err;
    }
    fail(msg, 'Expected function to reject');
  },
  noSecrets(value, msg) {
    const hits = findSecrets(value);
    if (hits.length) {
      fail(msg, `Response leaks credential-looking data at ${hits.length} location(s): ${hits.slice(0, 6).join('; ')}`);
    }
  },
  statusError(err, expectedStatus, msg) {
    assert.ok(err && err.status, msg || `Expected error with status, got: ${err && err.message}`);
    assert.strictEqual(err.status, expectedStatus, msg || `Expected status ${expectedStatus}, got ${err.status}`);
  },
};

// shape / shapeExact — a response's WHOLE shape in one assertion, with missing,
// wrong-type and unexpected fields reported as three separate classes. Built
// from the shared factory so the unit-suite preamble in gen-node can inline the
// SAME source rather than carry a second copy that drifts. See runtime/assert-shape.js.
Object.assign(assert, makeShapeAsserts(fail, j));

/**
 * Recursively collect credential-looking data anywhere in a value.
 *
 * Two independent signals, because either alone misses real leaks:
 *  - KEY name: fields that must never be serialised at all. Deliberately does
 *    NOT include accessToken/refreshToken — login legitimately returns those,
 *    and an assertion that cries wolf gets deleted.
 *  - VALUE shape: a bcrypt hash, a PEM block or a live API key is a leak
 *    whatever the field is called. This is what catches a legacy column
 *    surfacing under an innocuous name.
 *
 * Returns "path: reason" strings so a failure names the offending field.
 */
const SECRET_KEYS = /^(password|passwordHash|pwd|secret|totpSecret|privateKey|emailKey|activationToken|passwordResetToken|apiKeyHash|keyHash|credentialHash|clientSecret)$/i;
const SECRET_VALUES = [
  [/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/, 'bcrypt hash'],
  [/-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, 'private key block'],
  [/^ik_[A-Za-z0-9]{16,}$/, 'ik_ API key'],
];

function findSecrets(value, path = '$', seen = new Set(), depth = 0) {
  const hits = [];
  if (value == null || depth > 12) return hits;
  if (typeof value === 'string') {
    for (const [re, label] of SECRET_VALUES) {
      if (re.test(value)) hits.push(`${path}: ${label}`);
    }
    return hits;
  }
  if (typeof value !== 'object') return hits;
  if (seen.has(value)) return hits;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => hits.push(...findSecrets(v, `${path}[${i}]`, seen, depth + 1)));
    return hits;
  }
  for (const [k, v] of Object.entries(value)) {
    const child = `${path}.${k}`;
    if (SECRET_KEYS.test(k) && v != null && v !== '') hits.push(`${child}: sensitive field name`);
    hits.push(...findSecrets(v, child, seen, depth + 1));
  }
  return hits;
}

// --- registration -------------------------------------------------------------

const suites = [];          // { name, actions, versions/actionVersions, fn, defFn }
const testedActions = new Map();
let current = null;         // per-suite registration scratch while its callback runs

/**
 * @param {object} [opts] { tags } — the suite's `@tag` annotations, carried through from the
 *   .ikt source. OPTIONAL and last, so every existing call site and every external runner keeps
 *   working unchanged; `test()` above uses the same additive idiom.
 *
 *   Tags were parsed into the AST for suites, units, scenarios, steps and testplans, and then
 *   dropped by every generator except the scenario COMMENT — so they could filter generation
 *   (`--tag smoke`) but were invisible to anything that ran or inspected the result. That made
 *   them unusable for the thing consumers keep rebuilding privately: naming the property a suite
 *   defends, and selecting the suites that defend it.
 */
function suite(name, actions, actionVersions, fn, opts) {
  const entry = {
    name,
    actions: actions || [],
    versions: actionVersions || {},
    actionVersions: actionVersions || {},
    tags: (opts && Array.isArray(opts.tags)) ? opts.tags : [],
    fn,
    defFn: fn, // alias — some external runners (e.g. one app's own runner) execute entries themselves
  };
  suites.push(entry);
}

function requireCurrent(what) {
  if (!current) throw new Error(`${what}() called outside a suite() body — harness/generator mismatch`);
  return current;
}

function test(name, actionIds, fn) {
  if (typeof actionIds === 'function') { fn = actionIds; actionIds = []; }
  requireCurrent('test').tests.push({ name, actionIds: actionIds || [], fn });
}
function before(fn) { requireCurrent('before').befores.push(fn); }
function after(fn) { requireCurrent('after').afters.push(fn); }

// Run a suite's registration callback, collecting its tests/hooks.
async function register(s, ctx) {
  const reg = { tests: [], befores: [], afters: [] };
  current = reg;
  try {
    await s.fn(ctx, { test, before, after, assert });
  } finally {
    current = null;
  }
  return reg;
}

// A test's [ids] on its result row (what `ikt coverage --results` reads), only when it has any.
const idsOf = (t) => (t.actionIds && t.actionIds.length ? { ids: t.actionIds } : {});

function trackActions(s, t, status) {
  for (const actionId of t.actionIds) {
    testedActions.set(actionId, {
      suite: s.name,
      test: t.name,
      version: (s.actionVersions && s.actionVersions[actionId]) || null,
      status,
    });
  }
}

// --- runner A: runSuites(names, ctx) — filtering + action tracking ------------
// Before-hook failure fails the whole suite (every test counted as failed).

async function runSuites(suiteNames, ctx) {
  const results = { passed: 0, failed: 0, skipped: 0, errors: [], tests: [] };
  const selected = suiteNames
    ? suites.filter((s) => suiteNames.includes(s.name.toLowerCase()))
    : suites;

  if (selected.length === 0) {
    console.log(colors.yellow('No matching suites found.'));
    return results;
  }

  for (const s of selected) {
    console.log(`\n${colors.cyan('Suite:')} ${s.name}`);
    let reg;
    try {
      reg = await register(s, ctx);
    } catch (err) {
      console.log(colors.red(`  Suite registration error: ${err.message}`));
      results.failed += 1;
      results.errors.push({ suite: s.name, test: '(registration)', error: err.message });
      continue;
    }

    let beforeErr = null;
    for (const b of reg.befores) {
      try { await b(ctx); } catch (err) { beforeErr = err; break; }
    }
    if (isSkip(beforeErr)) {
      for (const t of reg.tests) {
        console.log(colors.yellow(`  SKIP  ${t.name} — ${beforeErr.reason}`));
        results.skipped++;
        results.tests.push({ suite: s.name, name: t.name, ...idsOf(t), status: 'skip', durationMs: 0, reason: beforeErr.reason });
      }
      await runAfters(reg, ctx, s.name);
      continue;
    }
    if (beforeErr) {
      console.log(colors.red(`  before() failed: ${beforeErr.message}`));
      results.failed += reg.tests.length;
      results.errors.push({ suite: s.name, test: '(before)', error: beforeErr.message });
      // NOT `continue` — the after hooks still have to run. This used to skip
      // teardown entirely on a before-hook failure, which is precisely when
      // there is most likely something to undo: a `with config`/`with flags`
      // override applies in the FIRST before hook, so a failure in a LATER one
      // stranded the override for the rest of the run (and, for the `.env`
      // target, permanently). The same reasoning covers any fixture a partial
      // before created. `run()` already behaved this way; the two runners
      // disagreed.
      await runAfters(reg, ctx, s.name);
      continue;
    }

    for (const t of reg.tests) {
      const started = Date.now();
      try {
        await t.fn(ctx, assert);
        console.log(colors.green(`  PASS  ${t.name}`));
        results.passed++;
        results.tests.push({ suite: s.name, name: t.name, ...idsOf(t), status: 'pass', durationMs: Date.now() - started });
        trackActions(s, t, 'passed');
      } catch (err) {
        if (isSkip(err)) {
          console.log(colors.yellow(`  SKIP  ${t.name} — ${err.reason}`));
          results.skipped++;
          results.tests.push({ suite: s.name, name: t.name, ...idsOf(t), status: 'skip', durationMs: Date.now() - started, reason: err.reason });
          continue;
        }
        console.log(colors.red(`  FAIL  ${t.name}: ${err.message}`));
        results.failed++;
        results.errors.push({ suite: s.name, test: t.name, error: err.message });
        results.tests.push({ suite: s.name, name: t.name, ...idsOf(t), status: 'fail', durationMs: Date.now() - started, error: err.message });
        trackActions(s, t, 'failed');
      }
    }

    await runAfters(reg, ctx, s.name);
  }

  return results;
}

/**
 * Run every after hook, and keep going when one of them throws.
 *
 * A teardown failure is a warning, not a result — but a hook that throws must
 * not stop the hooks after it, because the LAST-registered after is the one the
 * compiler adds for `with config`/`with flags`, and that is the one that puts
 * the system back.
 */
async function runAfters(reg, ctx, suiteName) {
  for (const a of reg.afters) {
    try { await a(ctx); } catch (err) { console.log(colors.yellow(`  after() warning [${suiteName}]: ${err.message}`)); }
  }
}

// --- runner B: run(ctx) — run everything --------------------------------------
// Before-hook failure SKIPS that suite's tests (reported, not counted passed).

async function run(ctx) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const failures = [];

  for (const s of suites) {
    console.log(`\n${colors.bold(`suite ${s.name}`)}`);
    let reg;
    try {
      reg = await register(s, ctx);
    } catch (e) {
      console.error(`  ${colors.red('✗')} suite registration failed — ${e.message}`);
      failures.push(`${s.name}: registration failed — ${e.message}`);
      failed++;
      continue;
    }

    let beforeOk = true;
    let skipAll = null;
    for (const b of reg.befores) {
      try { await b(ctx); } catch (e) {
        if (isSkip(e)) { skipAll = e.reason; break; }
        beforeOk = false;
        failed++;
        failures.push(`${s.name}: before hook — ${e.message}`);
        console.error(`  ${colors.red('✗')} before hook failed — ${e.message}`);
        break;
      }
    }

    for (const t of reg.tests) {
      if (skipAll !== null) {
        skipped++;
        console.log(`  ${colors.yellow('–')} ${t.name} ${colors.dim(`(skipped: ${skipAll})`)}`);
        continue;
      }
      if (!beforeOk) {
        console.log(`  ${colors.yellow('–')} ${t.name} ${colors.dim('(skipped: before hook failed)')}`);
        continue;
      }
      try {
        await t.fn(ctx, assert);
        passed++;
        console.log(`  ${colors.green('✓')} ${t.name}`);
        trackActions(s, t, 'passed');
      } catch (e) {
        if (isSkip(e)) {
          skipped++;
          console.log(`  ${colors.yellow('–')} ${t.name} ${colors.dim(`(skipped: ${e.reason})`)}`);
          continue;
        }
        failed++;
        failures.push(`${s.name} › ${t.name}: ${e.message}`);
        console.error(`  ${colors.red('✗')} ${t.name} — ${e.message}`);
        if (!(e instanceof AssertionError) && process.env.IKT_TRACE === '1') console.error(e.stack);
        trackActions(s, t, 'failed');
      }
    }

    for (const a of reg.afters) {
      try { await a(ctx); } catch (e) { console.warn(`  ${colors.yellow('⚠')} after hook — ${e.message}`); }
    }
  }

  console.log('');
  const skippedNote = skipped ? `, ${skipped} skipped` : '';
  if (failed === 0) {
    console.log(colors.green(`✓ PASSED — ${passed} test(s) across ${suites.length} suite(s)${skippedNote}`));
  } else {
    console.error(colors.red(`✗ FAILED — ${failed} failure(s), ${passed} passed${skippedNote}`));
    for (const f of failures) console.error(colors.red(`    • ${f}`));
  }
  return { passed, failed, skipped, failures };
}

// --- reporting / utilities -----------------------------------------------------

function getTestedActions() {
  return Object.fromEntries(testedActions);
}

function getSuiteNames() {
  return suites.map((s) => ({ name: s.name, actionCount: s.actions.length, actions: s.actions }));
}

function printResults(results) {
  const total = results.passed + results.failed + results.skipped;
  console.log('\n' + '='.repeat(50));
  console.log(`Results: ${colors.green(results.passed + ' passed')}, ${colors.red(results.failed + ' failed')}${results.skipped ? `, ${colors.yellow(results.skipped + ' skipped')}` : ''} (${total} total)`);

  if (results.errors.length > 0) {
    console.log(`\n${colors.red('Failures:')}`);
    for (const e of results.errors) {
      console.log(`  ${e.suite} > ${e.test}: ${e.error}`);
    }
  }

  console.log(`\nActions tested: ${testedActions.size}`);
  console.log('='.repeat(50));
}

/** Drop all registered suites + action tracking — lets one process run independent batches. */
function reset() {
  suites.length = 0;
  testedActions.clear();
  current = null;
}

module.exports = {
  suite,
  test,
  before,
  after,
  assert,
  // `with config { … }` / `with flags { … }` — gen-node emits calls to these
  // from the suite preamble; see runtime/overrides.js for why the compiler owns
  // both halves rather than the author.
  applyOverrides,
  restoreOverrides,
  AssertionError,
  // Unit suites (runtime 'shared'): skip, patch and the scopes that undo it.
  skip,
  SkipError,
  patch,
  onCleanup,
  unitScope,
  runEach,
  // The WebSocket client behind `ws.*` and `expect` (runtime/ws.js), used when
  // the runner puts none on ctx.ws.
  ws: require('./ws'),
  registry: suites,
  runSuites,
  run,
  getTestedActions,
  getSuiteNames,
  printResults,
  reset,
};
