'use strict';
// Bitwise operators: `^`, `&`, `|`, `~`, `<<`, `>>`, `>>>`.
//
// None had a token. The lexer skipped any character it did not know, so
//
//   broken[i] = broken[i] ^ 1
//
// compiled — silently — as `broken[i] = broken[i]; 1;`, and a test that meant
// to corrupt one byte compared the file with itself and failed for a reason
// nobody could see in the source. This suite pins the operators, their
// JavaScript precedence, and that an unknown character is now an error rather
// than a hole in the expression.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

function compile(body, lang) {
  return ikt.compileUnit(`unit "u" {\n  test "t" {\n${body}\n  }\n}\n`, { lang: lang || 'node' });
}
function emitted(expr, lang) {
  const r = compile(`    y = ${expr}\n    assert.ok(y)`, lang);
  const line = (r.code || '').split('\n').find((l) => l.includes('y ='));
  return { errors: r.errors || [], line: (line || '').trim() };
}
function evalExpr(expr) {
  const r = emitted(expr);
  const m = /=\s*(?:await\s+)?(.*);$/.exec(r.line);
  // eslint-disable-next-line no-new-func
  return m ? Function(`return ${m[1]}`)() : undefined;
}

console.log('IKT bitwise operators\n');

for (const [expr, want] of [
  ['a ^ 1', '(a ^ 1)'], ['a & 255', '(a & 255)'], ['a | 4', '(a | 4)'],
  ['a << 2', '(a << 2)'], ['a >> 2', '(a >> 2)'], ['a >>> 0', '(a >>> 0)'], ['~a', '(~a)'],
]) {
  const r = emitted(expr);
  check(`${expr} emits ${want}`, r.errors.length === 0 && r.line.includes(want), JSON.stringify(r.errors.map((e) => e.message)) + ' :: ' + r.line);
}

// The reported shape: an indexed assignment whose right side is an XOR.
const asg = compile('    b = [1, 2]\n    b[0] = b[0] ^ 255\n    assert.equal(b[0], 254)');
const asgLine = (asg.code || '').split('\n').find((l) => l.includes('b[0] =')) || '';
check('b[i] = b[i] ^ 255 keeps the XOR (the reported failure)', asgLine.includes('^ 255') && !/;\s*255;/.test(asg.code), asgLine);

// Precedence, as JavaScript: shifts tighter than comparison, & tighter than ^ tighter than |,
// all of them tighter than && / ||, and + tighter than shifts.
check('1 + 1 << 2 == 8', evalExpr('1 + 1 << 2') === 8);
check('6 & 3 ^ 1 | 8 == 11', evalExpr('6 & 3 ^ 1 | 8') === 11);
check('5 ^ 1 == 4', evalExpr('5 ^ 1') === 4);
check('-1 >>> 28 == 15', evalExpr('-1 >>> 28') === 15);
check('~5 == -6', evalExpr('~5') === -6);
check('a < 1 << 3 groups the shift first', emitted('a < 1 << 3').line.includes('(a < (1 << 3))'), emitted('a < 1 << 3').line);
check('x & 1 && y groups & first', emitted('x & 1 && y').line.includes('((x & 1) && y)'), emitted('x & 1 && y').line);
check('>= and <= still compare', emitted('a >= 1').line.includes('(a >= 1)') && emitted('a <= 1').line.includes('(a <= 1)'));
check('&& and || unchanged', emitted('a && b || c').line.includes('((a && b) || c)'), emitted('a && b || c').line);

// Python has no >>>; it shifts the unsigned 32-bit view.
const py = emitted('a >>> 1', 'python');
check('python: >>> becomes an unsigned shift', py.line.includes('& 0xFFFFFFFF) >> 1'), py.line);
check('python: ^ stays ^', emitted('a ^ 1', 'python').line.includes('(a ^ 1)'));

// An unknown character is an error where it stands, never a silent gap.
const unk = compile('    y = a ` 1\n    assert.ok(y)');
check('an unknown character is reported', (unk.errors || []).some((e) => /Unexpected character '`'/.test(e.message)), JSON.stringify((unk.errors || []).map((e) => e.message)));
// A JavaScript-habit trailing ';' is still tolerated.
const semi = compile('    y = 1;\n    assert.ok(y);');
check('a trailing ; is tolerated', (semi.errors || []).length === 0, JSON.stringify((semi.errors || []).map((e) => e.message)));

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
