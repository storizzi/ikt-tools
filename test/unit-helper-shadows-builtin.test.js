'use strict';
// A unit's own names take precedence over IKT builtins.
//
// `fn first(xs) { … }` in a unit, called as `first(rows)`, used to be inlined
// as the builtin — `rows[0]` — so the helper never ran, and a zero-argument
// `first()` became `undefined[0]`: a TypeError at run time from code the author
// never wrote. The same happened to a NAME the unit imports (`require { first }
// from …`): the module's function was bypassed and the builtin ran instead.
//
// JavaScript's own rule is that the nearest declaration wins, and that is what
// an author reading the .ikt expects — so a helper, a required name or a mock
// binding shadows a builtin of the same name, within the unit that declares it.
// Units in the same file that do NOT declare the name keep the builtin.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const SOURCE = `
unit "helpers shadow builtins" {
  require { f } from "./x"

  fn first() {
    return "mine"
  }

  fn last(xs, n) {
    return xs.slice(0 - n)
  }

  fn mockFn() {
    return 7
  }

  test "the helper runs, not the builtin" {
    assert.strictEqual(first(), "mine")
    assert.deepStrictEqual(last([1, 2, 3], 2), [2, 3])
    assert.strictEqual(mockFn(), 7)
  }
}

unit "no helper here" {
  require { f } from "./x"

  test "the builtin still applies" {
    assert.strictEqual(first([4, 5]), 4)
  }
}
`;

console.log('[emission]');
const r = ikt.compileUnit(SOURCE, { lang: 'node' });
check('no errors', r.errors.length === 0, JSON.stringify(r.errors.map(e => e.message)));
const code = r.code || '';
check('no undefined[0] anywhere', !code.includes('undefined[0]'));
check('first() calls the helper', /strictEqual\((await )?first\(\), 'mine'\)/.test(code), (code.split('\n').find(l => l.includes("'mine')")) || '').trim());
check('last(xs, n) calls the helper', /deepStrictEqual\((await )?last\(\[1, 2, 3\], 2\)/.test(code));
check('mockFn() calls the helper, not jest.fn()', /strictEqual\((await )?mockFn\(\), 7\)/.test(code));
check('the other unit keeps the builtin', code.includes('[4, 5][0]'));

console.log('\n[semantics — the generated module runs]');
{
  const tests = [];
  const runnable = code.replace(/^const \{ f \} = require\('\.\/x'\);$/m, '');
  new Function('describe', 'test', 'require', 'jest', runnable)(
    (n, fn) => fn(), (n, fn) => tests.push({ n, fn }), require, { fn: () => () => undefined },
  );
  Promise.all(tests.map(t => Promise.resolve().then(t.fn).then(() => null, e => `${t.n}: ${e.message}`)))
    .then(results => {
      const bad = results.filter(Boolean);
      check(`all ${tests.length} generated tests pass`, bad.length === 0, bad.join('; '));
      next();
    });
}

function next() {
  console.log('\n[a required name shadows a builtin too]');
  const REQ = `
unit "imported first" {
  require { first, sort } from "./lib"

  test "the module's function is called" {
    assert.strictEqual(first(rows), 1)
    y = sort(rows, "k")
  }
}
`;
  const rr = ikt.compileUnit(REQ, { lang: 'node' });
  check('no errors', rr.errors.length === 0, JSON.stringify(rr.errors.map(e => e.message)));
  check('first(rows) is a call, not rows[0]', /first\(rows\)/.test(rr.code) && !rr.code.includes('rows[0]'));
  check('sort(rows, "k") is a call, not an inlined sort', /sort\(rows, 'k'\)/.test(rr.code) && !rr.code.includes('[...rows].sort'));

  console.log('\n[shared runtime target]');
  const rs = ikt.compileUnit(SOURCE, { lang: 'node', runtime: 'shared' });
  check('no errors', rs.errors.length === 0, JSON.stringify(rs.errors.map(e => e.message)));
  check('first() calls the helper', /first\(\), 'mine'\)/.test(rs.code) && !rs.code.includes('undefined[0]'));
  check('the other unit keeps the builtin', rs.code.includes('[4, 5][0]'));

  console.log('\n[API suites are unaffected — builtins still inline]');
  const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
  const api = ikt.compile(`suite items {\n  test "t" [items-get] {\n    a = first(rows)\n  }\n}\n`, { lang: 'node', displayName: 'Items', actions: ACTIONS });
  check('suite first(rows) → rows[0]', api.code.includes('rows[0]'));

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nunit-helper-shadows-builtin: all checks passed');
}
