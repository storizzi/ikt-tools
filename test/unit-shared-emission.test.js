'use strict';
// Two defects the mobile-unit conversion walked straight into, both of which
// produced a module that could not LOAD — so they took every suite in the file
// with them, and the summary said nothing about the code under test.
//
// 1. A `.json` dependency was emitted as a dynamic import(). `importStyle:'esm'`
//    exists for one reason — Node strips types from `.ts` only through an import —
//    and a .json has no types to strip. Importing one needs a `with {type:'json'}`
//    attribute the loader refuses to do without, so the suite died at registration
//    with "needs an import attribute". It matters more than it looks: pinning a
//    mobile constant against the shared table it must agree with is the
//    highest-value shape in that tier, and every one of those suites names a .json.
//
// 2. Every local was declared `const`, so a second assignment emitted a second
//    `const` and the file died with "Identifier 'x' has already been declared".
//    A step-by-step sequence — carry a flag forward, act, assert, act again — is
//    the natural shape for a test, and the only other way to write it is a closure,
//    which the DSL deliberately does not have. So the language was pushing authors
//    toward a construct it then failed to compile.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function compileUnit(src) {
  const r = ikt.compile(src, { lang: 'node', runtime: 'shared', importStyle: 'esm', displayName: 'u' });
  if (r.errors && r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
  return r.code;
}

console.log('\n[a .json dependency takes the require path, a .ts takes the import path]');

const MIXED = `
unit "mixed deps" {
  require { thing } from "../../app/thing.ts"
  require table from "../../shared/table.json"
  test "t" {
    assert.equal(thing(), table.value)
  }
}
`;
const mixed = compileUnit(MIXED);
check('the .json is require()d, so it lands as the parsed object',
  /const table = require\('\.\.\/\.\.\/shared\/table\.json'\);/.test(mixed),
  mixed.split('\n').find(l => l.includes('table.json')));
check('…and NOT dynamic-imported (which throws "needs an import attribute")',
  !/_mod\('[^']*table\.json'\)/.test(mixed));
check('the .ts still goes through _mod, or type stripping never happens',
  /const \{ thing \} = await _mod\('\.\.\/\.\.\/app\/thing\.ts'\);/.test(mixed),
  mixed.split('\n').find(l => l.includes('thing.ts')));

console.log('\n[reassignment]');

const REASSIGN = `
unit "sequence" {
  require { advance } from "../../app/advance.ts"
  test "carry a value forward" {
    sil = advance(false, "a")
    sil = advance(sil, "b")
    sil = advance(sil, "c")
    assert.equal(sil, true)
  }
  test "assigned once stays const" {
    only = advance(true, "z")
    assert.ok(only)
  }
}
`;
const re = compileUnit(REASSIGN);
check('a reassigned local is declared once, with let',
  (re.match(/let sil = /g) || []).length === 1, `saw ${(re.match(/let sil = /g) || []).length}`);
check('…and reassigned bare, never re-declared',
  !/const sil = /.test(re) && (re.match(/^\s+sil = /gm) || []).length === 2,
  `bare assigns: ${(re.match(/^\s+sil = /gm) || []).length}`);
// The no-churn property: `let` ONLY where a body genuinely reassigns. Widening it
// to every local would rewrite every consumer's committed output for no benefit.
check('a local assigned exactly once still emits const',
  /const only = /.test(re) && !/let only = /.test(re));

// ⚠️ The near-miss. Counting reassignment across scopes marks a name assigned once
// in an `if` branch and once in the `else` — but those are separate blocks, each
// correctly declaring its own const. Emitting `let` in the first and a bare
// assignment in the second hides the declaration inside a block the second branch
// cannot see: "res is not defined", at runtime, only on the branch that is taken —
// worse than the syntax error the fix was for. Caught by a real API suite churning.
const BRANCHES = `
unit "branches" {
  require { call } from "../../app/call.ts"
  test "each branch declares its own" {
    if (ctx.flag) {
      res = call(1)
      assert.ok(res)
    } else {
      res = call(2)
      assert.ok(res)
    }
  }
}
`;
const branches = compileUnit(BRANCHES);
check('sibling if/else branches each keep their own const',
  (branches.match(/const res = /g) || []).length === 2 && !/let res = /.test(branches),
  branches.split('\n').filter(l => l.includes('res =')).join(' | '));

console.log('\n[the generated module is syntactically valid — the thing both bugs broke]');
for (const [label, code] of [['mixed deps', mixed], ['reassignment', re], ['branches', branches]]) {
  let ok = true, err = '';
  try { new (require('vm').Script)(code); } catch (e) { ok = false; err = e.message; }
  check(`${label}: parses as JavaScript`, ok, err);
}

console.log('');
if (failures) { console.error(`FAILED: ${failures} check(s)`); process.exit(1); }
console.log('PASSED: shared-runtime unit modules emit loadable code for both cases.');
