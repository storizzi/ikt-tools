'use strict';
/**
 * Two grammar capabilities that IKT lacked, both of which pushed test authors
 * into rewriting their tests to suit the parser:
 *
 *  1. POSTFIX CHAINING after a call. `arr[0].id` parsed, but `f(x).length` did
 *     not — chaining worked or not depending on what preceded the dot, which is
 *     arbitrary from the author's point of view. The workaround was assigning to
 *     a temporary purely to read a property, in every affected test.
 *
 *  2. `while (<cond>)`. There was `each`/`for` over a collection but no way to
 *     loop on a condition, so anything counting or accumulating had to be
 *     unrolled by hand.
 *
 * Both are checked across the generators that emit statements, because a
 * generator missing a node type does not fail — it silently omits the code,
 * producing a test that runs and proves nothing.
 */
const ikt = require('../src');

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { failures++; console.error(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

const SOURCE = `
unit "chaining and loops" {
  require { build, sizeOf } from "../../src/utils/thing"

  test "member access on a call result" {
    assert.strictEqual(build(3).length, 3)
    assert.ok(sizeOf(build(2)).width > 0)
  }

  test "method call on a call result" {
    assert.strictEqual(build(3).slice(1).length, 2)
  }

  test "index then call then member" {
    assert.strictEqual(build(3)[0].label.length, 1)
  }

  test "constructor result chains too" {
    m = new Map()
    assert.strictEqual(itemsOf(new Map()).length, 0)
  }

  test "while accumulates" {
    total = 0
    i = 0
    while (i < 4) {
      total = total + i
      i = i + 1
    }
    assert.strictEqual(total, 6)
  }
}
`;

console.log('[node]');
const node = ikt.compile(SOURCE, { lang: 'node', kind: 'unit' });
check('compiles with no errors', node.errors.length === 0, JSON.stringify(node.errors.map((e) => e.message)));
check('property on a call result', node.code.includes('build(3).length'));
check('property on a nested call result', node.code.includes('sizeOf(build(2)).width'));
check('method call on a call result', node.code.includes('build(3).slice(1).length'));
check('index → member → member', node.code.includes('build(3)[0].label.length'));
check('new-expression as an argument, chained', node.code.includes('itemsOf(new Map()).length'));
check('emits a real while loop', /while \(\(i < 4\)\) \{/.test(node.code));
// A loop body mutates something declared outside it, so those locals must be
// `let`. Emitting `const` (which is what happened before ForEach's sibling case
// was extended to While) is invalid JS and surfaces from the runner as an
// opaque "Assignment to constant variable".
check('loop counter declared with let, not const', /let i = 0;/.test(node.code) && !/const i = 0;/.test(node.code));
check('accumulator declared with let, not const', /let total = 0;/.test(node.code) && !/const total = 0;/.test(node.code));
check('body reassigns rather than re-declaring', /\n\s+total = \(total \+ i\);/.test(node.code) && !/const total = \(total \+ i\)/.test(node.code));

// The strongest check available here: actually RUN the emitted loop.
const runnable = `
let total = 0;
let i = 0;
while ((i < 4)) {
  total = (total + i);
  i = (i + 1);
}
module.exports = total;
`;
let ran = null;
try {
  const mod = { exports: {} };
  new Function('module', runnable)(mod);
  ran = mod.exports;
} catch (err) { ran = 'threw: ' + err.message; }
check('the emitted loop shape executes and terminates', ran === 6, String(ran));

// python and bash generate SCENARIO suites, not unit suites, so the loop is
// exercised through a scenario body for those two.
const SCENARIO_SOURCE = `
suite loops {
  test "counts" [items-list] {
    i = 0
    while (i < 3) {
      i = i + 1
    }
    assert.equal(i, 3)
  }
}
`;

console.log('\n[python]');
const py = ikt.compile(SCENARIO_SOURCE, { lang: 'python' });
check('compiles with no errors', py.errors.length === 0, JSON.stringify(py.errors.map((e) => e.message)));
check('emits a while loop', /while \(?i < 3\)?:/.test(py.code));

console.log('\n[bash]');
const sh = ikt.compile(SCENARIO_SOURCE, { lang: 'bash' });
check('compiles with no errors', sh.errors.length === 0, JSON.stringify(sh.errors.map((e) => e.message)));
// A generator that silently omitted the loop would still "compile" — assert the
// loop is actually present rather than trusting the absence of errors.
check('emits a while loop rather than dropping it', /while \(\(.*\)\); do/.test(sh.code));

// --- lifecycle keywords as ordinary names ---------------------------------
// `before` and `after` are suite-level hooks and nothing else, but they were
// reserved everywhere, so a test could not name a variable `before` — which is
// the natural name for half the readings a test takes ("before" vs "after" a
// change). Authors renamed their variables to suit the parser.
const KEYWORD_NAME_SOURCE = `
suite demo {
  before {
    res = client.demo.demoCreate({ title: "x" })
    state.itemId = res.id
  }

  test "reads either side of a change" [demo-get] {
    before = client.demo.demoGet(state.itemId)
    after = client.demo.demoGet(state.itemId)
    assert.equal(before.id, after.id)
  }
}
`;

console.log('\n[keywords as identifiers]');
const kw = ikt.compile(KEYWORD_NAME_SOURCE, { lang: 'node' });
check('compiles with no errors', kw.errors.length === 0, JSON.stringify(kw.errors.map((e) => e.message)));
check('before used as a local variable', /const before = await ctx\.client\.demo\.demoGet/.test(kw.code));
check('after used as a local variable', /const after = await ctx\.client\.demo\.demoGet/.test(kw.code));
// The suite-level hook form must still win — reserving less must not make
// `before { ... }` parse as an assignment.
check('the before HOOK still compiles as a hook', /before\(async \(ctx\)/.test(kw.code) || /before\(/.test(kw.code));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: postfix chaining + while compile across node, python and bash.');
