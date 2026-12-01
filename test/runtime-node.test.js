'use strict';
// Smoke test for runtime/node — the runtime IKT-generated node suites require via
// each consumer's helpers/test-framework shim. Proves the registration contract,
// BOTH runner entry points (runSuites: filter+tracking; run:
// run-everything), the registry alias external runners use, deriveHasBody, and the assert vocabulary's semantics.

const fw = require('../runtime/node');
const { deriveHasBody } = require('../src/generators/shared');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
function throws(fn) { try { fn(); return false; } catch { return true; } }

console.log('IKT node-runtime smoke test\n');

// --- assert vocabulary semantics ---
const a = fw.assert;
check('ok truthy passes / falsy throws', !throws(() => a.ok(1)) && throws(() => a.ok(0)));
check('equal: strict primitives', !throws(() => a.equal(5, 5)) && throws(() => a.equal('5', 5)));
check('equal: JSON-deep for objects', !throws(() => a.equal({ x: [1] }, { x: [1] })) && throws(() => a.equal({ x: 1 }, { x: 2 })));
check('strictEqual demands identity', throws(() => a.strictEqual({}, {})));
check('deepStrictEqual: structural equality passes', !throws(() => a.deepStrictEqual({ x: [1, { y: 'z' }] }, { x: [1, { y: 'z' }] })));
check('deepStrictEqual: tells 1 from "1" where deepEqual cannot', throws(() => a.deepStrictEqual({ x: 1 }, { x: '1' })));
check('deepStrictEqual: tells undefined from a missing key', throws(() => a.deepStrictEqual({ a: undefined }, {})));
check('notDeepStrictEqual: the negation', !throws(() => a.notDeepStrictEqual([1], ['1'])) && throws(() => a.notDeepStrictEqual([1], [1])));
check('deepEqual structural', !throws(() => a.deepEqual([1, { y: 2 }], [1, { y: 2 }])));
check('includes: array and string', !throws(() => a.includes([1, 2], 2)) && !throws(() => a.includes('abc', 'b')) && throws(() => a.includes([1], 9)));
check('isObject rejects arrays', throws(() => a.isObject([])) && !throws(() => a.isObject({})));
check('hasProperty', !throws(() => a.hasProperty({ k: 0 }, 'k')) && throws(() => a.hasProperty({}, 'k')));
check('every/some by prop', !throws(() => a.every([{ p: 1 }], 'p')) && throws(() => a.every([{ p: 0 }], 'p')) && !throws(() => a.some([{ p: 0 }, { p: 1 }], 'p')));
check('statusError', !throws(() => a.statusError({ status: 404, message: 'x' }, 404)) && throws(() => a.statusError({ status: 500 }, 404)));

// --- registration + both runners ---
(async () => {
  fw.reset();
  fw.suite('demo', ['demo-get'], { 'demo-get': '1.0.0' }, async (ctx, { test, before, after, assert }) => {
    before(async (c) => { c.ready = true; });
    test('passes and sees ctx', ['demo-get'], async (c, assert) => { assert.ok(c.ready); });
    test('fails on purpose', [], async (c, assert) => { assert.equal(1, 2); });
    after(async () => {});
  });
  fw.suite('other', [], {}, async (ctx, { test }) => {
    test('optional actionIds arg', async (c, assert) => { assert.ok(true); });
  });

  check('registry entries carry fn AND defFn alias', fw.registry.length === 2 && fw.registry[0].defFn === fw.registry[0].fn);

  // Silence runner console chatter for the test
  const origLog = console.log, origErr = console.error;
  console.log = () => {}; console.error = () => {};
  const rs = await fw.runSuites(['demo'], {});
  const tracked = fw.getTestedActions();
  const r2 = await fw.run({});
  console.log = origLog; console.error = origErr;

  check('runSuites filters by name', rs.passed === 1 && rs.failed === 1, JSON.stringify(rs.errors));
  check('runSuites tests[] carries durations', rs.tests.length === 2 && typeof rs.tests[0].durationMs === 'number');
  check('action tracking records version', tracked['demo-get'] && tracked['demo-get'].version === '1.0.0');
  check('run() executes everything', r2.passed === 2 && r2.failed === 1, JSON.stringify(r2.failures));

  // --- deriveHasBody (the canonical hasBody rule) ---
  check('deriveHasBody: POST/PUT/PATCH always', deriveHasBody('POST') && deriveHasBody('put') && deriveHasBody('PATCH', []));
  check('deriveHasBody: DELETE only with body params', !deriveHasBody('DELETE') && deriveHasBody('DELETE', ['ref']) && deriveHasBody('DELETE', 2));
  check('deriveHasBody: GET never', !deriveHasBody('GET', ['x']));

  console.log('');
  if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
  console.log('PASSED: node runtime + deriveHasBody behave canonically.');
})();
