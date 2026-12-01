'use strict';
/**
 * `assert.shape` / `assert.shapeExact` — the whole-response assertion.
 *
 * Three properties are worth a test of their own, because each one is a blind
 * spot in the `assert.ok(res.x)` pile this replaces:
 *   - a MISSING field is reported as missing, not as "expected truthy, got undefined";
 *   - a WRONG TYPE is caught even when the value is truthy (`"3"` for a number);
 *   - an UNEXPECTED field is visible at all — and only fails under `shapeExact`,
 *     so an additive server change does not break every suite in the corpus.
 *
 * The fourth is structural: the runtime and the inlined unit-suite preamble must
 * agree. They are the same source (Function.toString), and this test proves the
 * emitted copy actually runs, not merely that the string is present.
 */
const assert = require('assert');
const ikt = require('../src/index');
const { assert: rt } = require('../runtime/node');

let failures = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.log(`  ✗ ${label}`); failures++; }
}
function messageOf(fn) {
  try { fn(); } catch (e) { return e.message; }
  return null;
}

console.log('assert.shape — runtime behaviour');

// --- passes ------------------------------------------------------------------
check('exact match passes', messageOf(() => rt.shape({ id: 'a', n: 1 }, { id: 'string', n: 'number' })) === null);
check('extra key allowed by shape', messageOf(() => rt.shape({ id: 'a', extra: 1 }, { id: 'string' })) === null);
check('optional absent passes', messageOf(() => rt.shape({ id: 'a' }, { id: 'string', parentId: 'string?' })) === null);
check('optional null passes', messageOf(() => rt.shape({ id: 'a', parentId: null }, { id: 'string', parentId: 'string?' })) === null);
check('union passes', messageOf(() => rt.shape({ p: null }, { p: 'string|null' })) === null);
check('zero is a valid number (the ok() trap)', messageOf(() => rt.shape({ count: 0 }, { count: 'number' })) === null);
check('false is a valid boolean (the ok() trap)', messageOf(() => rt.shape({ done: false }, { done: 'boolean' })) === null);
check('empty string is a valid string (the ok() trap)', messageOf(() => rt.shape({ s: '' }, { s: 'string' })) === null);
check('nested shape passes', messageOf(() => rt.shape({ u: { id: 'x' } }, { u: { id: 'string' } })) === null);
check('array-of spec passes', messageOf(() => rt.shape({ xs: [{ id: 'a' }, { id: 'b' }] }, { xs: [{ id: 'string' }] })) === null);
check('bare array spec passes', messageOf(() => rt.shape({ xs: [1, 'two'] }, { xs: [] })) === null);
check('literal match passes', messageOf(() => rt.shape({ success: true }, { success: true })) === null);
check('any requires presence only', messageOf(() => rt.shape({ v: null }, { v: 'any' })) === null);

// --- the three failure classes are distinguishable ---------------------------
const missing = messageOf(() => rt.shape({ id: 'a' }, { id: 'string', shareRoleId: 'string' }));
check('missing field is reported as missing', /missing:\s+"shareRoleId" \(expected string\)/.test(missing));
check('missing field is NOT reported as a type error', !/wrong type/.test(missing));

const wrong = messageOf(() => rt.shape({ count: '3' }, { count: 'number' }));
check('truthy wrong type is caught', /wrong type:\s+"count" — expected number, got string \("3"\)/.test(wrong));
check('wrong type is NOT reported as missing', !/missing/.test(wrong));

const extra = messageOf(() => rt.shapeExact({ id: 'a', passwordHash: 'x' }, { id: 'string' }));
check('unexpected field is caught by shapeExact', /unexpected:\s+"passwordHash" \(string\) — not in the expected shape/.test(extra));
check('unexpected field is invisible to open shape', messageOf(() => rt.shape({ id: 'a', passwordHash: 'x' }, { id: 'string' })) === null);

const all3 = messageOf(() => rt.shapeExact({ count: '3', extra: 1 }, { count: 'number', gone: 'string' }));
check('a failure counts all three classes at once', /Shape mismatch \(1 missing, 1 wrong type, 1 unexpected\)/.test(all3));
check('a failure names every offender, not just the first', /gone/.test(all3) && /count/.test(all3) && /extra/.test(all3));

// --- paths and guards --------------------------------------------------------
check('nested path is qualified', /"u\.id"/.test(messageOf(() => rt.shape({ u: {} }, { u: { id: 'string' } }))));
check('array element path is indexed', /"xs\[1\]\.id"/.test(messageOf(() => rt.shape({ xs: [{ id: 'a' }, {}] }, { xs: [{ id: 'string' }] }))));
check('a non-object subject fails loudly', /expected an object to match the shape, got (null|undefined|array|string)/.test(messageOf(() => rt.shape(null, { id: 'string' }))));
check('an array subject fails loudly', /got array/.test(messageOf(() => rt.shape([1, 2], { id: 'string' }))));
check('a non-object spec fails loudly', /the expected shape must be an object literal/.test(messageOf(() => rt.shape({}, 'string'))));
check('authored message is kept alongside the diff', /my message/.test(messageOf(() => rt.shape({}, { id: 'string' }, 'my message'))));

// --- the language compiles it ------------------------------------------------
console.log('assert.shape — compilation');
const src = `
suite items {
  test "shape" [items-get] {
    res = client.items.itemsGet("x")
    assert.shape(res, { id: "string", title: "string", parentId: "string?" })
    assert.shapeExact(res.meta, { a: "number" })
  }
}
`;
const node = ikt.compile(src, { lang: 'node', displayName: 'Items', actions: [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items/{id}', pathParams: ['id'], hasBody: false, category: 'items' }] });
check('node compiles with no errors', node.errors.length === 0);
check('node emits assert.shape', node.code.includes('assert.shape(res, {'));
check('node emits assert.shapeExact', node.code.includes('assert.shapeExact('));

const py = ikt.compile(src, { lang: 'python', displayName: 'Items', actions: [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items/{id}', pathParams: ['id'], hasBody: false, category: 'items' }] });
check('python compiles with no errors', py.errors.length === 0);
check('python maps to assert_.shape / shape_exact', py.code.includes('assert_.shape(') && py.code.includes('assert_.shape_exact('));

// --- the unit preamble carries a WORKING copy, not just the text -------------
console.log('assert.shape — unit-suite preamble');
const unitSrc = `
unit "ShapeVocab" {
  require { thing } from "../thing"
  test "shape is available in a unit suite" {
    assert.shape({ id: "a" }, { id: "string" })
  }
}
`;
const unit = ikt.compile(unitSrc, { lang: 'node', kind: 'unit' });
check('unit compiles', unit.errors.length === 0);
check('unit preamble inlines ONE shape source', (unit.code.match(/__iktMakeShape/g) || []).length === 2);

// Execute the emitted preamble in isolation and exercise the vocabulary it defines.
const preamble = unit.code.slice(unit.code.indexOf("const nodeAssert = require('assert');"), unit.code.indexOf('Object.assign(assert, __iktMakeShape(__iktFail, __j));') + 'Object.assign(assert, __iktMakeShape(__iktFail, __j));'.length);
// eslint-disable-next-line no-new-func
const vocab = new Function('require', `${preamble}\nreturn assert;`)(require);
check('preamble defines shape', typeof vocab.shape === 'function');
check('preamble defines shapeExact', typeof vocab.shapeExact === 'function');
check('preamble shape passes on a match', messageOf(() => vocab.shape({ id: 'a' }, { id: 'string' })) === null);
check('preamble shape reports a missing field the same way', /missing:\s+"gone"/.test(messageOf(() => vocab.shape({ id: 'a' }, { id: 'string', gone: 'string' }))));
check('preamble shapeExact reports an unexpected field', /unexpected:\s+"x"/.test(messageOf(() => vocab.shapeExact({ x: 1 }, {}))));
check(
  'preamble and runtime produce IDENTICAL diagnostics',
  messageOf(() => vocab.shapeExact({ count: '3', extra: 1 }, { count: 'number', gone: 'string' }))
    === messageOf(() => rt.shapeExact({ count: '3', extra: 1 }, { count: 'number', gone: 'string' })),
);

assert.strictEqual(failures, 0, `${failures} assert.shape check(s) failed`);
console.log('assert.shape: all checks passed');
