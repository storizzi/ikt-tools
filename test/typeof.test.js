'use strict';
// The `typeof` operator.
//
// IKT did not know it: `typeof x` compiled to `const y = typeof;` (the operand
// dropped; only the "output does not parse" guard caught it), `typeof(x)` became
// a call of a function named typeof, and `typeof x.y == "string"` failed with
// "Unexpected token '='". Pinned here: it parses as a unary operator binding
// like JavaScript's, awaits an async operand first, emits for python with
// JavaScript's type names, and a bare `typeof` is a compile error that says so.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
function emitted(expr, lang) {
  const src = `unit "u" {\n  test "t" {\n    x = 1\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  const r = ikt.compileUnit(src, { lang: lang || 'node' });
  const line = (r.code || '').split('\n').find(l => /\by =/.test(l));
  return { errors: r.errors || [], line: (line || '').trim() };
}
const ok = r => r.errors.length === 0;
const show = r => JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line;

console.log('IKT typeof\n');

let r = emitted('typeof x');
check('typeof x keeps its operand', ok(r) && r.line.includes('(typeof x)'), show(r));

r = emitted('typeof(x)');
check('typeof(x) is the operator, not a call', ok(r) && r.line.includes('(typeof x)') && !r.line.includes('await'), show(r));

r = emitted('typeof x.y == "string"');
check('binds tighter than ==, member included', ok(r) && r.line.includes("((typeof x.y) == 'string')"), show(r));

r = emitted('!(typeof x == "number")');
check('works under !', ok(r) && r.line.includes("!((typeof x) == 'number')"), show(r));

r = emitted('typeof');
check('a bare typeof is a compile error that says what is missing',
  r.errors.length === 1 && /typeof needs a value/.test(r.errors[0].message), show(r));

const suite = ikt.compile(`suite items {\n  test "t" [items-get-root] {\n    t = typeof client.items.itemsGetRoot().id\n  }\n}\n`, { lang: 'node' });
const tLine = (suite.code || '').split('\n').find(l => l.includes('const t ='));
check('an async operand is awaited first', (suite.errors || []).length === 0
  && (tLine || '').includes('(typeof (await ctx.client.items.itemsGetRoot()).id)'), tLine);

r = emitted('typeof x == "number"', 'python');
check('python emits it', ok(r) && r.line.includes('isinstance(__v, bool)') && r.line.endsWith('(x) == "number")'), show(r));
const py = r.line.replace(/^y = \(/, '').replace(/\(x\) == "number"\)$/, '');
check('python names types the JavaScript way', /'boolean' if isinstance\(__v, bool\) else 'number'/.test(py)
  && py.indexOf("isinstance(__v, bool)") < py.indexOf('(int, float)'), py);

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nall passed');
