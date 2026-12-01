'use strict';
// Smoke test for jest-kind `unit` suites (require + statement-block tests → jest module),
// and for kind discrimination: the SAME `unit` keyword also serves native XCTest/JUnit
// suites, so this proves both kinds coexist and route to the right generator.
const ikt = require('../src');

const JEST_SOURCE = `
unit "rank utils" {
  require { rankBetween, initialRank } from "../../src/utils/rank"

  test "initial rank is midpoint" {
    r = initialRank()
    assert.equal(r, "n")
  }

  test "rank between two values" {
    r = rankBetween("a", "c")
    assert.ok(r > "a" && r < "c")
  }
}
`;

// A native unit with NO swift/kotlin mapping — kind must be sniffed from the
// `expect <Type> fn(...)` body form.
const BARE_NATIVE_SOURCE = `
unit "DriftMath" {
  test "factor normalises" {
    expect Double factor(level: 0) == 0
  }
}
`;

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('IKT jest-unit smoke test\n');

const parsed = ikt.parse(ikt.tokenize(JEST_SOURCE));
check('parses with no errors', parsed.errors.length === 0, JSON.stringify(parsed.errors.map(e => e.message)));
check('jest units land in ast.units', parsed.units && parsed.units.length === 1);
check('jest units NOT in ast.unitSuites', !parsed.unitSuites || parsed.unitSuites.length === 0);
check('kind is node', parsed.units[0].kind === 'node');
check('requires captured', parsed.units[0].requires.length === 1 && parsed.units[0].requires[0].names.join(',') === 'rankBetween,initialRank');

console.log('\n[node/jest]');
const js = ikt.compileUnit(JEST_SOURCE, { lang: 'node' });
check('no errors', js.errors.length === 0, JSON.stringify(js.errors.map(e => e.message)));
check('CommonJS require emitted', js.code.includes("require('../../src/utils/rank')"));
check('describe wrapper', js.code.includes("describe("));
check('async jest tests', js.code.includes('test("initial rank is midpoint", async ()'));
check('assert calls preserved', js.code.includes('assert.equal'));
// Unit bodies await every bare call: the function under test may be async and
// `await` on a sync result is a no-op, so the emitter always awaits Calls.
check('bare call assignments are awaited', js.code.includes('await rankBetween(') && js.code.includes('await initialRank()'));
// Binary minus in expressions — previously '-' had no token and `x.length - 1`
// SILENTLY compiled to `x.length` (dropped tail). Guard the fix.
const MINUS_SOURCE = 'unit "m" {\n  require { f } from "./x"\n  test "sub" {\n    parts = f("q")\n    n = parts.length - 1\n    assert.strictEqual(n - 2, 0)\n  }\n}\n';
const mjs = ikt.compileUnit(MINUS_SOURCE, { lang: 'node' });
check('minus compiles without errors', mjs.errors.length === 0, JSON.stringify(mjs.errors.map(e => e.message)));
check('minus preserved in output', mjs.code.includes('.length - 1') && mjs.code.includes('n - 2'));

// `$` is a legal identifier char. Before the fix the lexer skipped it as an
// unknown character, so `doc.$set` SILENTLY compiled to `doc.set` — wrong code,
// no error. Guard it (MongoDB-shaped assertions depend on this).
console.log('\n[dollar identifiers]');
const DOLLAR_SOURCE = 'unit "d" {\n  require { f } from "./x"\n  test "mongo ops" {\n    u = f()\n    assert.strictEqual(u.$set.status, "completed")\n    assert.strictEqual(u.$inc.n, 1)\n  }\n}\n';
const djs = ikt.compileUnit(DOLLAR_SOURCE, { lang: 'node' });
check('dollar idents compile without errors', djs.errors.length === 0, JSON.stringify(djs.errors.map(e => e.message)));
check('$set survives to output', djs.code.includes('u.$set.status'));
check('$inc survives to output', djs.code.includes('u.$inc.n'));
check('no silently-stripped dollar', !djs.code.includes('u.set.status'));

// `mock` — module doubles for unit suites (the in-process counterpart of a
// scenario `stub`). jest.mock() must precede every require so the ordering holds
// with or without babel hoisting.
console.log('\n[mock construct]');
const MOCK_SOURCE = [
  'unit "svc" {',
  '  mock Repo from "../models/Repo" {',
  '    findOne',
  '    updateOne resolves { modifiedCount: 1 }',
  '  }',
  '  mock "../config" {',
  '    get returns 42',
  '  }',
  '  require svc from "../svc"',
  '  test "reads through the double" {',
  '    Repo.findOne.mockReturnValue({ lean: mockResolves({ id: "r1" }) })',
  '    out = svc.load("r1")',
  '    assert.strictEqual(out.id, "r1")',
  '  }',
  '}',
  ''
].join('\n');
const mparsed = ikt.parse(ikt.tokenize(MOCK_SOURCE));
check('mock parses with no errors', mparsed.errors.length === 0, JSON.stringify(mparsed.errors.map(e => e.message)));
check('mocks captured on the unit', mparsed.units[0].mocks.length === 2);
check('bound mock keeps its binding', mparsed.units[0].mocks[0].binding === 'Repo');
check('unbound mock has null binding', mparsed.units[0].mocks[1].binding === null);
check('member modes parsed', mparsed.units[0].mocks[0].members.map(m => m.mode).join(',') === 'bare,resolves');
const mockJs = ikt.compileUnit(MOCK_SOURCE, { lang: 'node' });
check('mock compiles without errors', mockJs.errors.length === 0, JSON.stringify(mockJs.errors.map(e => e.message)));
check('jest.mock emitted', mockJs.code.includes("jest.mock('../models/Repo', () => ({"));
check('bare member → jest.fn()', mockJs.code.includes('findOne: jest.fn(),'));
check('resolves member → mockResolvedValue', mockJs.code.includes('updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),'));
check('returns member → mockReturnValue', mockJs.code.includes('get: jest.fn().mockReturnValue(42),'));
check('bound mock is required', mockJs.code.includes("const Repo = require('../models/Repo');"));
check('unbound mock is NOT required', !mockJs.code.includes("require('../config')"));
check('clearAllMocks between tests', mockJs.code.includes('beforeEach(() => { jest.clearAllMocks(); });'));
// Ordering is the whole ballgame: a require that runs before jest.mock gets the
// real module, and the test silently exercises production collaborators.
check('jest.mock precedes every require', mockJs.code.indexOf('jest.mock(') < mockJs.code.indexOf("const Repo = require("));
check('mockResolves builtin inlines', mockJs.code.includes("lean: jest.fn().mockResolvedValue({ id: 'r1' })"));
check('mock builders are not awaited', !mockJs.code.includes('await jest.fn()'));

// Requires hoist to ONE module scope, so the same NAME from two different paths
// would emit two `const { x } = …` and produce invalid JS. It used to reach the
// runner as an opaque "Identifier 'x' has already been declared".
console.log('\n[conflicting imports]');
const CONFLICT_SOURCE = [
  'unit "a" {', '  require { build } from "../genA"',
  '  test "t" { r = build()\n    assert.ok(r) }', '}',
  'unit "b" {', '  require { build } from "../genB"',
  '  test "t2" { r = build()\n    assert.ok(r) }', '}', ''
].join('\n');
const conflict = ikt.compileUnit(CONFLICT_SOURCE, { lang: 'node' });
check('conflicting imports are an error, not bad code', conflict.errors.length === 1);
check('error names the clashing binding', /'build'/.test(conflict.errors[0]?.message || ''));
check('error names both modules', /genA/.test(conflict.errors[0]?.message || '') && /genB/.test(conflict.errors[0]?.message || ''));
check('error suggests the whole-module form', /require m from/.test(conflict.errors[0]?.message || ''));
check('no code emitted for a conflicting file', conflict.code === '');
// Same name from the SAME module across units is just a dedupe, not a conflict.
const SHARED_SOURCE = CONFLICT_SOURCE.replace('../genB', '../genA');
const sameMod = ikt.compileUnit(SHARED_SOURCE, { lang: 'node' });
check('same name from same module still compiles', sameMod.errors.length === 0, JSON.stringify(sameMod.errors.map(e => e.message)));
check('shared import emitted exactly once', (sameMod.code.match(/const \{ build \} = require/g) || []).length === 1);

// Overlapping-but-unequal name sets from the same module: `{ build }` in one
// unit, `{ build, parse }` in the next. Deduping on the whole name LIST made
// these two distinct requires, so `build` was declared twice and the file would
// not parse. Dedupe is per-binding-name: emit only the names not yet declared.
const OVERLAP_SOURCE = [
  'unit "a" {', '  require { build } from "../genA"',
  '  test "t" { r = build()\n    assert.ok(r) }', '}',
  'unit "b" {', '  require { build, parse } from "../genA"',
  '  test "t2" { r = parse()\n    assert.ok(r) }', '}', ''
].join('\n');
const overlap = ikt.compileUnit(OVERLAP_SOURCE, { lang: 'node' });
check('overlapping name sets compile', overlap.errors.length === 0, JSON.stringify(overlap.errors.map(e => e.message)));
check('overlapping binding declared exactly once', (overlap.code.match(/\bbuild\b(?=[^=]*= require)/g) || []).length === 1);
check('the additional binding is still imported', /const \{ parse \} = require\('\.\.\/genA'\);/.test(overlap.code));
// The real bug was invalid JS reaching the runner — assert the output parses.
check('emitted module is syntactically valid', (() => {
  try { new (require('vm').Script)(overlap.code.replace(/^const assert = require.*$/m, '')); return true; }
  catch { return false; }
})());

// `new Ctor(...)`: required to test anything whose unit under test IS a
// constructor — Mongoose models especially, where `new Model({...})
// .validateSync()` is the only way to assert schema validation without a DB.
console.log('\n[new expressions]');
const NEW_SOURCE = [
  'unit "ctor" {', '  require Model from "../models/Thing"',
  '  test "validates" {',
  '    doc = new Model({ id: "n1", type: "alarm" })',
  '    err = doc.validateSync()',
  '    assert.strictEqual(err, undefined)',
  '  }',
  '  test "chained off the instance" {',
  '    err2 = new Model({ id: "n2" }).validateSync()',
  '    assert.ok(err2)',
  '  }',
  '  test "dotted callee and no args" {',
  '    d = new Date()',
  '    s = new foo.bar.Baz(1)',
  '    assert.ok(d)',
  '    assert.ok(s)',
  '  }',
  '}', ''
].join('\n');
const newExpr = ikt.compileUnit(NEW_SOURCE, { lang: 'node' });
check('new compiles without errors', newExpr.errors.length === 0, JSON.stringify(newExpr.errors.map(e => e.message)));
check('emits a real new expression', newExpr.code.includes("new Model({ id: 'n1', type: 'alarm' })"));
check('does not emit a bare `new;`', !/=\s*new;/.test(newExpr.code));
check('chains method calls off the instance', /new Model\(\{ id: 'n2' \}\)\.validateSync\(\)/.test(newExpr.code));
check('supports argless construction', newExpr.code.includes('new Date()'));
check('supports dotted constructor names', newExpr.code.includes('new foo.bar.Baz(1)'));
check('new-expression output parses as JS', (() => {
  try { new (require('vm').Script)(newExpr.code.replace(/^const .*= require.*$/gm, '')); return true; }
  catch { return false; }
})());
// 'new' stays a normal identifier everywhere else — making it a reserved word
// would break any existing suite using it as a variable or property name.
const NEW_IDENT_SOURCE = [
  'unit "ident" {', '  require { f } from "../m"',
  '  test "t" {', '    new = f()', '    assert.ok(new.ok)', '  }', '}', ''
].join('\n');
// The IKT PARSER still accepts it. But `const new = …` is not JavaScript, so the
// node output never loaded — it used to be returned with errors: [] regardless.
// Since the generated-code parse check, node reports it as a compile error
// instead of handing back a module that dies at require (GENERATED_CODE_SYNTAX).
check('`new` as a plain identifier still parses', ikt.parse(ikt.tokenize(NEW_IDENT_SOURCE)).errors.length === 0);
const newIdent = ikt.compileUnit(NEW_IDENT_SOURCE, { lang: 'node' });
check('…and node reports the unloadable `const new` instead of returning it',
  newIdent.errors.length === 1 && newIdent.errors[0].iktCode === 'GENERATED_CODE_SYNTAX' && newIdent.code === '',
  JSON.stringify(newIdent.errors.map(e => e.message)));

console.log('\n[shared-runtime target]');
const shared = ikt.compileUnit(JEST_SOURCE, { lang: 'node', runtime: 'shared', importStyle: 'esm', rewriteRequirePath: (p) => p });
check('no errors', shared.errors.length === 0, JSON.stringify(shared.errors.map(e => e.message)));
check('registers on the shared runtime (no jest)', shared.code.includes("require('ikt-tools/runtime/node')") && !shared.code.includes('describe('));
check('esm dynamic import for requires', shared.code.includes("await _mod('../../src/utils/rank')"));
check('tests take (ctx, assert)', shared.code.includes('async (ctx, assert) =>'));

console.log('\n[kind sniffing]');
const bare = ikt.parse(ikt.tokenize(BARE_NATIVE_SOURCE));
check('bare native unit parses', bare.errors.length === 0, JSON.stringify(bare.errors.map(e => e.message)));
check('sniffed as native → ast.unitSuites', bare.unitSuites && bare.unitSuites.length === 1);
check('kind is native', bare.unitSuites[0].kind === 'native');
const sw = ikt.compile(BARE_NATIVE_SOURCE, { lang: 'swift', module: 'App' });
check('bare native compiles to swift', sw.errors.length === 0 && sw.code.includes('XCTAssertEqual'), JSON.stringify(sw.errors.map(e => e.message)));
const wrongLang = ikt.compile(BARE_NATIVE_SOURCE, { lang: 'node' });
check('native + lang node → clear error', wrongLang.errors.length === 1 && /swift|kotlin/.test(wrongLang.errors[0].message));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: jest units + kind discrimination work alongside native units.');
