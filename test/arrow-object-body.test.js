'use strict';
// `x => ({ a: 1 })` — an arrow whose body is a parenthesised object literal.
//
// The reference documents this form, and it parsed — but the parser discards
// grouping parentheses, so the node generator emitted `(x) => { a: 1 }`. In
// JavaScript that is a BLOCK containing the label `a`, returning undefined; with
// two keys (`{ a: a, b: b }`) it is a SyntaxError and the generated test file
// would not load at all. The parenthesised body also refused to span lines
// (`(\n { a: 1 }\n)`), which is how a longer literal is naturally laid out.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function compileExpr(expr, lang) {
  const src = `unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  const r = ikt.compileUnit(src, { lang: lang || 'node' });
  const code = r.code || '';
  // The assignment may span lines; take from `const y =` up to the assert.
  const start = code.indexOf('const y = ');
  const end = code.indexOf('assert.ok(y)');
  const stmt = start >= 0 ? code.slice(start + 'const y = '.length, end).replace(/\s*await\s*$/, '').trim().replace(/;$/, '') : '';
  return { errors: (r.errors || []).map(e => e.message), stmt, code };
}

// Evaluate the emitted expression (strip the unit's blanket `await`).
function evalEmitted(stmt) {
  return new Function(`return (${stmt.replace(/^await /, '')});`)();
}

console.log('[node]');
for (const [expr, run, want] of [
  ['[1].map(x => ({ a: x }))', (v) => v, [{ a: 1 }]],
  ['[1].map((x) => ({ a: x }))', (v) => v, [{ a: 1 }]],
  ['(a, b) => ({ a: a, b: b })', (f) => f(1, 2), { a: 1, b: 2 }],
  ['() => ({})', (f) => f(), {}],
  ['x => ({\n      a: x,\n      b: 2\n    })', (f) => f(1), { a: 1, b: 2 }],
  ['x => (\n      { a: x }\n    )', (f) => f(3), { a: 3 }],
  ['[1].map(x => ({ a: x }).a)', (v) => v, [1]],
]) {
  const r = compileExpr(expr);
  let got; let err = null;
  try { got = run(evalEmitted(r.stmt)); } catch (e) { err = e.message; }
  check(`${JSON.stringify(expr)} → ${JSON.stringify(want)}`,
    r.errors.length === 0 && !err && JSON.stringify(got) === JSON.stringify(want),
    `${JSON.stringify(r.errors)} :: ${r.stmt} :: ${err || JSON.stringify(got)}`);
}

console.log('\n[python — a lambda returning a dict]');
{
  const r = ikt.compile(`suite s {\n  test "t" [x] {\n    y = [1].map(x => ({ a: x }))\n  }\n}\n`, { lang: 'python', displayName: 'S', actions: [{ id: 'x', version: '1.0.0', method: 'GET', path: '/x', pathParams: [], hasBody: false }] });
  check('no errors', (r.errors || []).length === 0, JSON.stringify((r.errors || []).map(e => e.message)));
  check("lambda x: {'a': x}", /lambda x: \{\s*['"]a['"]: x\s*\}/.test(r.code || ''), ((r.code || '').split('\n').find(l => l.includes('lambda')) || '').trim());
}

console.log('\n[a block body is still a block]');
{
  const r = compileExpr('x => {\n      log(x)\n    }');
  check('no errors', r.errors.length === 0, JSON.stringify(r.errors));
  check('emitted as a block, not wrapped in parens', /^\(x\) => \{/.test(r.stmt) && !/=> \(\{/.test(r.stmt), r.stmt);
}

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\narrow-object-body: all checks passed');
