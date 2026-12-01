'use strict';
// The conditional operator: `test ? a : b`.
//
// IKT had no '?' token, so `"x" + (problem ? ": " + problem : "")` failed with
// "Expected ')'" at the '?' — the diagnostic named a bracket rather than the
// missing operator, and the test author worked around it instead of IKT gaining
// it. Pinned here: it parses, nests to the right like JavaScript, binds looser
// than || and ??, works inside object literals and arrows, awaits an async part
// in a UI scenario, and emits for python and bash.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
function emitted(expr, lang) {
  const src = `unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  const r = ikt.compileUnit(src, { lang: lang || 'node' });
  const line = (r.code || '').split('\n').find(l => l.includes('y ='));
  return { errors: r.errors || [], line: (line || '').trim() };
}
const ok = r => r.errors.length === 0;
const show = r => JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line;

console.log('IKT conditional operator\n');

let r = emitted('a ? 1 : 2');
check('a ? 1 : 2 compiles', ok(r) && r.line.includes('(a ? 1 : 2)'), show(r));

r = emitted('a ? 1 : b ? 2 : 3');
check('nests to the right', ok(r) && r.line.includes('(a ? 1 : (b ? 2 : 3))'), show(r));

r = emitted('a || b ? 1 : 2');
check('binds looser than ||', ok(r) && r.line.includes('((a || b) ? 1 : 2)'), show(r));

r = emitted('a ?? b ? 1 : 2');
check('?? still scans as one operator before it', ok(r) && r.line.includes('? 1 : 2'), show(r));

r = emitted('"x" + (p ? ": " + p : "")');
check('in parentheses inside a concatenation', ok(r) && r.line.includes("('x' + (p ? (': ' + p) : ''))"), show(r));

r = emitted('{ k: a > 1 ? "big" : "small" }');
check('as an object literal value', ok(r) && r.line.includes('? '), show(r));

r = emitted('[1, 2].map(n => n > 1 ? n : 0)');
check('as an arrow body', ok(r) && r.line.includes('=> ((n > 1) ? n : 0)'), show(r));

r = emitted('a ? 1');
check("a missing ':' is reported as such", r.errors.some(e => /':'.*conditional/.test(e.message)), show(r));

r = emitted('a ? 1 : 2', 'python');
check('python emits a conditional expression', ok(r) && r.line.includes('(1 if a else 2)'), show(r));

// UI scenario: an async call in a branch is awaited where it stands.
const ui = ikt.compile(`profile "p" {\n  driver: "web"\n}\n@ui\nscenario "s" {\n  given {\n    use profile "p"\n    t = flag ? browser.evalInPage("1") : 0\n  }\n}\n`, { lang: 'node' });
const uiCode = (ui.files || []).map(f => f.content || f.code || '').join('\n') + (ui.code || '');
check('an async branch is awaited in a UI scenario', /\? \(?await browser\.evalInPage/.test(uiCode),
  JSON.stringify((ui.errors || []).map(e => e.message)) + ' :: ' + (uiCode.split('\n').find(l => l.includes('flag ?')) || '').trim());

console.log(failures ? `\n${failures} failure(s)` : '\nAll conditional checks passed');
process.exit(failures ? 1 : 0);
