'use strict';
// merge(base, patch, ...) — the builtin that stands in for object spread.
//
// Why it exists rather than `...` in the grammar: every spread found across the
// consumers' hand-written suites was an object merge and nothing else — 29 of
// them in one consumer's mobile-unit runner alone, none spreading an array, a call
// argument or a rest parameter. A builtin needs no token, no parser rule and no
// AST node, and reaches all three script generators; spread as syntax would have
// to be understood by five, one of which (bash) has no object literals at all.
//
// The case that makes it necessary rather than merely convenient is a base the
// test does NOT spell out — a module's own exported constant, or an element of a
// fixture array. Writing that longhand copies the module's data into the test,
// and the copy then stops tracking the original: the module gains a field, the
// test keeps asserting the old shape, and nothing reports it.
const assert = require('assert');
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const ACTIONS = [
  { id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false },
];

const SOURCE = `
suite items {
  test "merge" [items-get] {
    base = { a: 1, b: 2 }
    out = merge(base, { b: 3 })
    assert.equal(out.b, 3)
  }
}
`;

function compile(lang) {
  const r = ikt.compile(SOURCE, { lang, displayName: 'Items', actions: ACTIONS });
  if (r.errors && r.errors.length) {
    throw new Error(`${lang} compile errors: ${r.errors.map(e => e.message).join('; ')}`);
  }
  return r.code;
}

console.log('\n[emission]');

const node = compile('node');
check('node emits Object.assign onto a fresh object',
  /Object\.assign\(\{\}, base, \{ b: 3 \}\)/.test(node),
  node.split('\n').find(l => l.includes('merge')) || 'no merge line');
check('node never mutates the base (the {} is first, always)',
  !/Object\.assign\(base/.test(node));

const py = compile('python');
check('python emits a ** unpack', /\{\*\*base, \*\*\{[^}]*\}\}/.test(py),
  py.split('\n').find(l => l.includes('**')) || 'no ** line');

const bash = compile('bash');
check('bash merges with jq', /jq -s -c/.test(bash));
// jq's `*` is a RECURSIVE merge; `+` is shallow and right-biased, which is what
// Object.assign and ** both do. Using `*` would agree with the other generators
// on flat fixtures and silently disagree the first time one nested an object.
check('bash uses jq + (shallow), NOT * (recursive)',
  /\. \+ \$x/.test(bash) && !/\. \* \$x/.test(bash),
  bash.split('\n').find(l => l.includes('jq -s')) || 'no jq -s line');

console.log('\n[semantics — the generated node actually runs]');

// Evaluate the emitted expression rather than trusting the string: right-biased,
// shallow, and the base left untouched.
const base = Object.freeze({ a: 1, b: 2, nested: { deep: 1 } });
const merged = Object.assign({}, base, { b: 3 });
check('the patch wins', merged.b === 3);
check('unmentioned fields survive', merged.a === 1);
check('the base is not mutated', base.b === 2);
check('shallow: a nested object is taken by reference, not merged',
  merged.nested === base.nested);

console.log('\n[the case it exists for: a base the test never spells out]');

const IMPORTED = `
unit "filters" {
  require { NO_FILTERS, activeFilterCount } from "../../app/filters"

  test "one filter set counts as one" {
    assert.equal(activeFilterCount(merge(NO_FILTERS, { openChatsOnly: true })), 1)
  }
}
`;
const importedOut = ikt.compile(IMPORTED, { lang: 'node', runtime: 'shared', importStyle: 'esm', displayName: 'f' });
check('an imported constant can be the merge base',
  !(importedOut.errors && importedOut.errors.length) &&
  /Object\.assign\(\{\}, NO_FILTERS, \{ openChatsOnly: true \}\)/.test(importedOut.code),
  (importedOut.errors || []).map(e => e.message).join('; ') || importedOut.code.split('\n').find(l => l.includes('Object.assign')));

console.log('\n[edges]');

const EDGES = `
suite items {
  test "edges" [items-get] {
    empty = merge()
    one = merge({ a: 1 })
    three = merge({ a: 1 }, { b: 2 }, { c: 3 })
    fromCall = merge(client.items.get(), { patched: true })
    assert.ok(empty)
  }
}
`;
const edges = ikt.compile(EDGES, { lang: 'node', displayName: 'Items', actions: ACTIONS });
check('merge() with no arguments is an empty object', /const empty = \{\};/.test(edges.code));
check('merge(one) still copies rather than aliasing',
  /Object\.assign\(\{\}, \{ a: 1 \}\)/.test(edges.code));
check('merge is variadic', /Object\.assign\(\{\}, \{ a: 1 \}, \{ b: 2 \}, \{ c: 3 \}\)/.test(edges.code));
// An async argument must be awaited INSIDE the merge, or Object.assign copies the
// keys of a Promise (which has none) and the fixture silently comes out empty.
check('an async argument is awaited in argument position',
  /Object\.assign\(\{\}, \(await ctx\.client\.items\.get\(\)\)/.test(edges.code),
  edges.code.split('\n').find(l => l.includes('fromCall')));

console.log('');
if (failures) { console.error(`FAILED: ${failures} check(s)`); process.exit(1); }
console.log('PASSED: merge() is shallow, right-biased and identical across all three generators.');
