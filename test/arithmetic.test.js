'use strict';
// Multiplicative operators: `*`, `/` and `%`.
//
// The language had `+` and `-` and nothing below them — no tokens for `*`, `/`
// or `%`, and no precedence level between additive and postfix. An expression
// therefore ENDED silently at the operator, and the error pointed at whatever
// bracket happened to come next:
//
//   new Date(Date.now() - days * 86400000)
//     -> "Expected ')' after constructor arguments" at the '*'
//
// The diagnostic named the bracket rather than the missing operator, so the gap
// read as a mistake in the test being written rather than a hole in IKT. This
// suite pins both that the operators work and that they bind tighter than
// `+`/`-`, since a wrong precedence would compile happily and silently compute
// the wrong number.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

function compileExpr(expr, lang) {
  const src = `unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  return ikt.compileUnit(src, { lang: lang || 'node' });
}
function emitted(expr) {
  const r = compileExpr(expr);
  const line = (r.code || '').split('\n').find(l => l.includes('y ='));
  return { errors: r.errors || [], line: (line || '').trim() };
}

console.log('IKT multiplicative operators\n');

for (const [expr, want] of [
  ['a * 2', '(a * 2)'],
  ['a / 2', '(a / 2)'],
  ['a % 3', '(a % 3)'],
]) {
  const r = emitted(expr);
  check(`${expr} compiles and emits ${want}`, r.errors.length === 0 && r.line.includes(want),
    JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line);
}

// Precedence. `a + b * c` must group as a + (b * c); getting this wrong
// produces valid code that computes a different number.
const prec = emitted('a + b * c');
check('* binds tighter than +', prec.errors.length === 0 && prec.line.includes('(a + (b * c))'), prec.line);

const precSub = emitted('a - b / c');
check('/ binds tighter than -', precSub.errors.length === 0 && precSub.line.includes('(a - (b / c))'), precSub.line);

const parens = emitted('(a + b) * c');
check('parentheses still override precedence', parens.errors.length === 0 && parens.line.includes('((a + b) * c)'), parens.line);

const chain = emitted('a * b * c');
check('chains left-associatively', chain.errors.length === 0 && chain.line.includes('((a * b) * c)'), chain.line);

// The shape that exposed the gap: arithmetic inside constructor arguments.
const ctor = emitted('new Date(Date.now() - days * 86400000)');
check('arithmetic inside constructor args (the reported failure)',
  ctor.errors.length === 0 && ctor.line.includes('(Date.now() - (days * 86400000))'), ctor.line);

// And inside an object literal inside a returned expression, which is where a
// test helper naturally puts it.
const inObj = compileExpr('{ at: new Date(Date.now() - d * 1000) }');
check('arithmetic inside an object literal', (inObj.errors || []).length === 0,
  JSON.stringify((inObj.errors || []).map(e => e.message)));

// Every backend must carry the operator through, not just node. `unit` is a
// node-only grammar, so the cross-language check goes through a suite.
const ACTIONS = [{ id: 'demo-get', version: '1.0.0', method: 'GET', path: '/demo' }];
const SUITE = 'suite s {\n  test "t" [demo-get] {\n    y = a * 2\n    assert.ok(y)\n  }\n}';
for (const lang of ['node', 'python', 'bash']) {
  const r = ikt.compile(SUITE, { lang, displayName: 'D', actions: ACTIONS });
  check(`${lang} compiles multiplicative expressions`, (r.errors || []).length === 0,
    JSON.stringify((r.errors || []).map(e => e.message)));
}

// A '/' inside a string must stay a string, not become division — every path
// and URL in a suite is written this way.
const strSlash = compileExpr('"/api/items/root"');
check("'/' inside a string is not division", (strSlash.errors || []).length === 0 &&
  (strSlash.code || '').includes("'/api/items/root'"),
  JSON.stringify((strSlash.errors || []).map(e => e.message)));

// Negative literals and kebab-case action tags must be unaffected by the new
// tokens sitting beside '-' in the scanner.
const kebab = ikt.compile('suite s {\n  test "t" [demo-get] {\n    y = -5\n    assert.ok(y)\n  }\n}', { lang: 'node', displayName: 'D', actions: ACTIONS });
check('negative literals and kebab action tags still parse', (kebab.errors || []).length === 0,
  JSON.stringify((kebab.errors || []).map(e => e.message)));
check('a negative literal is not parsed as subtraction', (kebab.code || '').includes('= -5'), (kebab.code||'').split('\n').find(l=>l.includes('y ='))); 

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: multiplicative operators compile with correct precedence across node/python/bash.');
