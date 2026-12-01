'use strict';
// len/count/isEmpty/notEmpty size OBJECTS as well as arrays and strings.
//
// The reference always said "Array/object length", and python's len() and
// bash's jq length already counted object keys — but node emitted `.length`,
// which is undefined for an object: `len(res.applied) == 0` could never pass,
// and `assert.strictEqual(len(map), 0)` failed with "undefined !== 0".
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
const SOURCE = `
suite items {
  test "sizes" [items-get] {
    m = { a: 1, b: 2 }
    n = len(m)
    c = count(m)
    e = isEmpty({})
    f = notEmpty(m)
  }
}
`;
const r = ikt.compile(SOURCE, { lang: 'node', displayName: 'Items', actions: ACTIONS });
if (r.errors && r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
const code = r.code;

console.log('\n[emission]');
const lenLine = code.split('\n').find(l => /const n = /.test(l)) || '';
check('len(obj) no longer emits a bare .length', !/const n = m\.length/.test(code), lenLine);

console.log('\n[semantics — the emitted size expression actually runs]');
// Pull the emitted expression for `n` and evaluate it against real values.
const expr = lenLine.replace(/^\s*(const|let)\s+n\s*=\s*/, '').replace(/;\s*$/, '');
const sizeFn = new Function('m', `return ${expr};`);
check('object → key count', sizeFn({ a: 1, b: 2 }) === 2);
check('empty object → 0', sizeFn({}) === 0);
check('array → length', sizeFn([1, 2, 3]) === 3);
check('string → length', sizeFn('abcd') === 4);

// A MISSING value throws — it is never sized as 0. b001a62 answered 0 here, and
// that made `assert len(res.messages) == 0` pass when the response had no
// `messages` field at all: the assertion stopped distinguishing "empty" from
// "absent", which is exactly the regression an emptiness check exists to catch.
function throwsMissing(v) {
  try { sizeFn(v); return false; } catch (e) { return e instanceof TypeError && /len\(m\): value is/.test(e.message) && /missing value has no size/.test(e.message); }
}
check('null → throws, naming len(m)', throwsMissing(null));
check('undefined → throws, naming len(m)', throwsMissing(undefined));

console.log('\n[isEmpty / notEmpty / count share the contract]');
function exprFor(name) {
  const l = code.split('\n').find(x => new RegExp(`const ${name} = `).test(x)) || '';
  return l.replace(new RegExp(`^\\s*(const|let)\\s+${name}\\s*=\\s*`), '').replace(/;\s*$/, '');
}
const cFn = new Function('m', `return ${exprFor('c')};`);
const fFn = new Function('m', `return ${exprFor('f')};`);
check('count(obj) → key count', cFn({ a: 1 }) === 1);
check('notEmpty(obj) → true', fFn({ a: 1 }) === true);
check('notEmpty({}) → false', fFn({}) === false);
let cThrew = false; try { cFn(undefined); } catch (e) { cThrew = /count\(m\)/.test(e.message); }
check('count(undefined) throws, naming count()', cThrew);
let fThrew = false; try { fFn(null); } catch (e) { fThrew = /notEmpty\(m\)/.test(e.message); }
check('notEmpty(null) throws (a missing list is not an empty one)', fThrew);

// `!isEmpty(x)` must negate the whole comparison. Unparenthesised, it emitted
// `!size === 0` = `(!size) === 0`, false for every input.
const neg = ikt.compile(`
suite items {
  test "neg" [items-get] {
    m = { a: 1 }
    g = !isEmpty(m)
    h = !isEmpty({})
  }
}
`, { lang: 'node', displayName: 'Items', actions: ACTIONS });
const negCode = neg.code;
const gExpr = (negCode.split('\n').find(l => /const g = /.test(l)) || '').replace(/^\s*const g = /, '').replace(/;\s*$/, '');
const hExpr = (negCode.split('\n').find(l => /const h = /.test(l)) || '').replace(/^\s*const h = /, '').replace(/;\s*$/, '');
check('!isEmpty(non-empty) → true', new Function('m', `return ${gExpr};`)({ a: 1 }) === true, gExpr);
check('!isEmpty({}) → false', new Function('m', `return ${hExpr};`)({}) === false, hExpr);

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nlen-object: all checks passed');
