'use strict';
/**
 * `assert.notIncludes` — the absent half of `assert.includes`.
 *
 * IKT could say "this collection contains X" but had no way to say "this
 * collection must NOT contain X". That is not a symmetry nicety: a whole class
 * of assertion is about what a response withholds — a filtered list, a field
 * suppressed by permissions, an id deliberately left out of a paged diff. The
 * only way to write those was `assert.ok(!includes(list, x))`, which passes a
 * bare boolean to the runtime and throws the diagnostic away: the failure reads
 * "expected true", not "id X should not be in [...]". A test that cannot say why
 * it failed costs more than the one it replaced.
 *
 * Checked across all three generators, because a generator missing a case does
 * not fail loudly — it silently emits nothing, leaving a test that runs green
 * and proves nothing.
 */
const ikt = require('../src');

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { failures++; console.error(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

const SCENARIO_SOURCE = `
suite absence {
  test "what is not there" [items-list] {
    res = client.items.itemsList()
    assert.notIncludes(res.ids, "ghost")
    assert.includes(res.ids, "real")
  }

  test "as an expression too" [items-list] {
    res = client.items.itemsList()
    assert.ok(notIncludes(res.ids, "ghost"), "ghost must be absent")
  }
}
`;

console.log('[node]');
const node = ikt.compile(SCENARIO_SOURCE, { lang: 'node', kind: 'scenario' });
check('compiles with no errors', node.errors.length === 0, JSON.stringify(node.errors.map((e) => e.message)));
check('emits the assert form', node.code.includes('assert.notIncludes('));
check('emits the expression form as a negated includes', /!\s*\S*\.includes\(['"]ghost['"]\)/.test(node.code));
check('the positive form still works', node.code.includes('assert.includes('));

console.log('\n[python]');
const py = ikt.compile(SCENARIO_SOURCE, { lang: 'python', kind: 'scenario' });
check('compiles with no errors', py.errors.length === 0, JSON.stringify(py.errors.map((e) => e.message)));
check('emits not_includes', py.code.includes('not_includes('));
check('expression form uses `not in`', py.code.includes('not in'));

console.log('\n[bash]');
const bash = ikt.compile(SCENARIO_SOURCE, { lang: 'bash', kind: 'scenario' });
check('compiles with no errors', bash.errors.length === 0, JSON.stringify(bash.errors.map((e) => e.message)));
check('expression form negates the jq contains', bash.code.includes('| not'));

// The runtime half. A generator that emits a call to a method the runtime does
// not define produces "assert.notIncludes is not a function" at run time — which
// is exactly how this gap first showed up, so it is worth pinning directly.
console.log('\n[runtime]');
const { assert } = require('../runtime/node.js');
check('notIncludes exists', typeof assert.notIncludes === 'function');

let passedAbsent = true;
try { assert.notIncludes(['a', 'b'], 'c', 'should pass'); } catch (e) { passedAbsent = false; }
check('passes when the value is absent', passedAbsent);

let threwPresent = false;
try { assert.notIncludes(['a', 'b'], 'a', 'a must not be here'); } catch (e) { threwPresent = true; }
check('throws when the value is present', threwPresent);

// With no message supplied the runtime falls back to its own detail — and THAT
// is the whole reason for having this assertion rather than assert.ok(!...),
// which has no fallback to fall back to. A custom message replaces the detail
// here exactly as it does for every other assert in this runtime.
let message = '';
try { assert.notIncludes(['a', 'b'], 'a'); } catch (e) { message = e.message; }
check('the default failure names the value AND the collection',
  message.includes('"a"') && message.includes('"b"'), message);

// An empty or missing collection contains nothing, so the assertion holds. This
// matters because the paged-diff case routinely asserts absence against a field
// the server omitted entirely.
let nullOk = true;
try { assert.notIncludes(null, 'a'); } catch (e) { nullOk = false; }
check('a missing collection contains nothing, so it passes', nullOk);

// The UNIT generator compiles to bare jest, and used to require node's built-in
// assert — which has none of this vocabulary. The same source line therefore
// worked in a scenario suite and died with "assert.includes is not a function"
// in a unit suite, with nothing in the language to warn the author. The preamble
// now carries the vocabulary, so check it is actually there AND that it runs.
console.log('\n[unit kind]');
const UNIT_SOURCE = `
unit "vocabulary" {
  require { thing } from "../../src/thing"

  test "collections" {
    assert.includes([1, 2], 1)
    assert.notIncludes([1, 2], 3)
    assert.isArray([1])
    assert.notEmpty([1])
  }
}
`;
const unit = ikt.compile(UNIT_SOURCE, { lang: 'node', kind: 'unit' });
check('unit compiles with no errors', unit.errors.length === 0, JSON.stringify(unit.errors.map((e) => e.message)));
check('unit preamble defines includes', unit.code.includes('includes(haystack, needle, msg)'));
check('unit preamble defines notIncludes', unit.code.includes('notIncludes(haystack, needle, msg)'));
check('unit preamble still exposes node assert', unit.code.includes("require('assert')"));

// Run the emitted preamble for real — a preamble that does not parse, or that
// shadows node's own methods, would still pass a string check.
const preamble = unit.code.split('describe(')[0].replace(/^const \{[^}]*\} = require\([^)]*\);$/gm, '');
let vocab = null;
try {
  vocab = new Function('require', `${preamble}; return assert;`)(require);
} catch (err) { vocab = 'threw: ' + err.message; }
check('the emitted preamble executes', vocab && typeof vocab === 'function', String(vocab));
if (vocab && typeof vocab === 'function') {
  check('node methods survive', typeof vocab.strictEqual === 'function' && typeof vocab.ok === 'function');
  check('IKT methods are present', typeof vocab.includes === 'function' && typeof vocab.notIncludes === 'function');
  let unitAbsentOk = true;
  try { vocab.notIncludes([1, 2], 3); } catch (e) { unitAbsentOk = false; }
  check('notIncludes passes on absence in a unit suite', unitAbsentOk);
  let unitPresentThrew = false;
  try { vocab.notIncludes([1, 2], 1); } catch (e) { unitPresentThrew = true; }
  check('notIncludes throws on presence in a unit suite', unitPresentThrew);
}

console.log('');
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('assert.notIncludes: all checks passed');
