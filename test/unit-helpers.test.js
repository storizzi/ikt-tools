'use strict';
// `fn` helpers inside a jest-kind `unit` suite.
//
// Why the feature exists: a unit block previously accepted only require/mock/test,
// so anything shared between tests — a fixture object, a builder — had to be
// copy-pasted into every test body. A suite pinning menu-section layout ended up
// repeating a 12-field context object four times, which is precisely the kind of
// duplication that rots (change the shape, miss one copy, and the test still
// passes for the wrong reason).
//
// Both are matched CONTEXTUALLY rather than added to KEYWORDS, so existing suites
// that use `fn` or `return` as a variable or property name keep compiling — that
// backwards-compatibility is asserted below, not assumed.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const SOURCE = `
unit "menu layout" {
  require { buildMenu } from "../../src/menu"

  fn ctx(available, hasTts) {
    return {
      item: { id: "card-1" },
      flags: { hasTtsFeature: hasTts },
      available: new Set(available)
    }
  }

  fn firstId(sections) {
    for s in sections {
      return s.items[0].id
    }
    return null
  }

  test "debug is present" {
    sections = buildMenu(ctx(["debug"], false))
    assert.strictEqual(firstId(sections), "debug")
  }

  test "no debug without the capability" {
    sections = buildMenu(ctx([], false))
    assert.notStrictEqual(firstId(sections), "debug")
  }
}
`;

console.log('[node/jest]');
const res = ikt.compile(SOURCE, { lang: 'node' });
check('no errors', res.errors.length === 0, JSON.stringify(res.errors.map(e => e.message)));
check('helper emitted as a function declaration', res.code.includes('function ctx(available, hasTts) {'));
check('second helper emitted', res.code.includes('function firstId(sections) {'));
check('return statement emitted', res.code.includes('return {'));
check('bare-ish return of a member expression', res.code.includes('return s.items[0].id;'));
check('return null emitted', res.code.includes('return null;'));
check('helpers precede the tests', res.code.indexOf('function ctx(') < res.code.indexOf("test(\"debug is present\""));
check('helpers sit INSIDE the describe block', res.code.indexOf('describe(') < res.code.indexOf('function ctx('));
// A helper builds a value; awaiting its calls would hand back a promise instead
// of the object, so bare calls inside a helper must NOT be awaited.
check('helper body does not await its constructor calls', !/function ctx\([^)]*\) \{[\s\S]*?await new Set/.test(res.code));
check('test bodies still await calls under test', res.code.includes('await buildMenu('));

// --- The AST carries helpers ---
console.log('\n[ast]');
const parsed = ikt.parse(ikt.tokenize(SOURCE));
// node-kind units land in `units`; native (XCTest/JUnit) ones in `unitSuites`.
const unit = (parsed.units || [])[0] || (parsed.unitSuites || [])[0];
check('unit parsed', !!unit);
check('two helpers collected', !!unit && unit.helpers && unit.helpers.length === 2, unit ? String((unit.helpers || []).length) : 'no unit');
check('helper params captured', !!unit && unit.helpers[0].params.join(',') === 'available,hasTts');

// --- Backwards compatibility: `fn` / `return` as ordinary identifiers ---
console.log('\n[backwards compatibility]');
const IDENT_SOURCE = `
unit "identifiers" {
  require { thing } from "../../src/thing"

  test "fn and return still work as names" {
    fn = thing.callback
    result = { return: 1, fn: 2 }
    assert.strictEqual(result.return, 1)
    assert.strictEqual(result.fn, 2)
  }
}
`;
const identRes = ikt.compile(IDENT_SOURCE, { lang: 'node' });
check('no errors using fn/return as names', identRes.errors.length === 0,
  JSON.stringify(identRes.errors.map(e => e.message)));
check('property named return preserved', identRes.code.includes('result.return'));
check('variable named fn preserved', identRes.code.includes('fn = thing.callback') || identRes.code.includes('const fn ='));

// --- `throw` inside helpers and test bodies ---
//
// A suite that exercises an error path needs a callback that FAILS. Without a
// throw statement the only way to express that was returning a rejected
// promise, which only fails where the caller happens to await it — so a helper
// used synchronously could not be made to fail at all. `throw` is matched
// contextually, exactly like `return`, so it stays usable as a name.
console.log('\n[throw]');
const THROW_SOURCE = `
unit "failure paths" {
  require { flush } from "../../src/flush"

  fn boom() {
    throw new Error("save refused")
  }

  fn okOrBoom(ok) {
    if ok {
      return "fine"
    }
    throw new Error("not fine")
  }

  test "a throwing callback is reported, not propagated" {
    result = flush({ save: boom })
    assert.strictEqual(result.failed, 1)
  }

  test "a test body can throw directly" {
    if false {
      throw new Error("never")
    }
    assert.strictEqual(okOrBoom(true), "fine")
  }
}
`;
const throwRes = ikt.compile(THROW_SOURCE, { lang: 'node' });
check('no errors', throwRes.errors.length === 0, JSON.stringify(throwRes.errors.map(e => e.message)));
check('throw emitted in a helper', throwRes.code.includes("throw new Error('save refused');"));
check('throw emitted alongside return in the same helper', throwRes.code.includes("throw new Error('not fine');"));
check('throw emitted inside a test body', throwRes.code.includes("throw new Error('never');"));
// A throw is a statement, not a value — it must not be awaited or assigned.
check('throw is not awaited', !/throw await /.test(throwRes.code));

const throwAst = ikt.parse(ikt.tokenize(THROW_SOURCE));
const throwUnit = (throwAst.units || [])[0];
check('helper body carries a Throw node', !!throwUnit &&
  throwUnit.helpers[0].body.some(st => st.type === 'Throw'));

console.log('\n[throw — bad syntax]');
const BARE_THROW = `
unit "bad" {
  require { x } from "../../src/x"

  test "bare throw" {
    throw
  }
}
`;
const bareRes = ikt.compile(BARE_THROW, { lang: 'node' });
check('a bare `throw` is an error, not silent', bareRes.errors.length > 0,
  JSON.stringify(bareRes.errors.map(e => e.message)));

console.log('\n[throw — backwards compatibility]');
const THROW_IDENT = `
unit "identifiers" {
  require { thing } from "../../src/thing"

  test "throw still works as a name" {
    result = { throw: 1 }
    assert.strictEqual(result.throw, 1)
    assert.strictEqual(thing.throw(2), 2)
  }
}
`;
const throwIdentRes = ikt.compile(THROW_IDENT, { lang: 'node' });
check('no errors using throw as a name', throwIdentRes.errors.length === 0,
  JSON.stringify(throwIdentRes.errors.map(e => e.message)));
check('property named throw preserved', throwIdentRes.code.includes('result.throw'));
check('method named throw preserved', throwIdentRes.code.includes('thing.throw('));

// --- Native units reject helpers with a clear reason ---
console.log('\n[native rejects helpers]');
const NATIVE_SOURCE = `
unit "drift" {
  swift "DriftMath"

  fn helper(a) {
    return a
  }

  test "factor" {
    expect Double factor(level: 10) == 1
  }
}
`;
const nativeRes = ikt.compile(NATIVE_SOURCE, { lang: 'swift', module: 'M', package: 'p' });
check('errors rather than silently dropping the helper', nativeRes.errors.length > 0);
check('error names the reason',
  nativeRes.errors.some(e => /only supported in node/.test(e.message)),
  JSON.stringify(nativeRes.errors.map(e => e.message)));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: unit fn helpers + return + throw.');
