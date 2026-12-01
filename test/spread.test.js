'use strict';
// Spread: `[...a, ...b]`, `f(...args)`, `{ ...base, key: v }`.
//
// The tokenizer read `...` as three dots, so `[...new Set(ids)]` — the ordinary
// way to dedupe in an assertion — failed with "Unexpected token '.'" and an
// author had to write the dedupe out by hand. Node emits the spread as written;
// python unpacks with `*` in a list or a call and `**` in a dict; bash has no
// such values and says so in its output rather than dropping the spread.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
const compileExpr = (expr, lang = 'node') => ikt.compileUnit(`unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`, { lang });
const errors = r => JSON.stringify((r.errors || []).map(e => e.message || e.token));

{
  const r = compileExpr('[...new Set(ids), ...more, 3]');
  check('array spread parses', (r.errors || []).length === 0, errors(r));
  check('… node keeps it', /\[\.\.\.new Set\(ids\), \.\.\.more, 3\]/.test(r.code || ''), r.code);
}
{
  const r = compileExpr('Math.max(...values)');
  check('call-argument spread (node)', (r.errors || []).length === 0 && /Math\.max\(\.\.\.values\)/.test(r.code || ''), errors(r) + ' ' + r.code);
}
{
  const r = compileExpr('{ ...base, extra: 1 }');
  check('object spread (node)', (r.errors || []).length === 0 && /\{ \.\.\.base, extra: 1 \}/.test(r.code || ''), errors(r) + ' ' + r.code);
}
{
  const r = compileExpr('[...a]', 'python');
  check('python list unpack', (r.errors || []).length === 0 && /\[\*a\]/.test(r.code || ''), errors(r) + ' ' + r.code);
  const o = compileExpr('{ ...base, extra: 1 }', 'python');
  check('python dict unpack', (o.errors || []).length === 0 && /\{\*\*base, "extra": 1\}/.test(o.code || ''), errors(o) + ' ' + o.code);
}
{
  const r = compileExpr('[1, 2]');
  check('regression: a plain array', (r.errors || []).length === 0 && /\[1, 2\]/.test(r.code || ''), errors(r));
  const m = compileExpr('a.b.c');
  check('regression: member access dots', (m.errors || []).length === 0 && /a\.b\.c/.test(m.code || ''), errors(m));
  const n = compileExpr('0.5 + 1.25');
  check('regression: decimals', (n.errors || []).length === 0, errors(n));
}

console.log(failures === 0 ? '\nAll passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
