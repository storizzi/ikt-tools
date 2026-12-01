'use strict';
// Optional chaining: `a?.b`, `a?.b()`.
//
// The tokenizer used to drop a character it did not know, so `a?.b` compiled —
// silently — as `a.b`: a missing object threw instead of reading undefined, and
// nothing said `?.` was not IKT. Adding the conditional operator made '?' a
// token, which surfaced it. Pinned here: it emits `?.` (node), sits in member
// chains and calls, and leaves a tightly written conditional (`c?0.5:1`) alone.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
function emitted(expr) {
  const src = `unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  const r = ikt.compileUnit(src, { lang: 'node' });
  const line = (r.code || '').split('\n').find(l => l.includes('y ='));
  return { errors: r.errors || [], line: (line || '').trim() };
}
const ok = r => r.errors.length === 0;
const show = r => JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line;

console.log('IKT optional chaining\n');

let r = emitted('a?.b');
check('a?.b emits a?.b', ok(r) && r.line.includes('a?.b'), show(r));
r = emitted('a.b?.c.d');
check('in the middle of a chain', ok(r) && r.line.includes('a.b?.c.d'), show(r));
r = emitted('m.default[id]?.timeout');
check('after an index', ok(r) && r.line.includes('m.default[id]?.timeout'), show(r));
r = emitted('a?.f(1)');
check('a method call through ?.', ok(r) && r.line.includes('a?.f(1)'), show(r));
r = emitted('c?0.5:1');
check('a conditional written tight is still a conditional', ok(r) && r.line.includes('(c ? 0.5 : 1)'), show(r));
r = emitted('a?.b ? 1 : 2');
check('optional chaining in a conditional test', ok(r) && r.line.includes('(a?.b ? 1 : 2)'), show(r));
r = emitted('a.b');
check('a plain dot is unchanged', ok(r) && r.line.includes('a.b') && !r.line.includes('?.'), show(r));

console.log(failures ? `\n${failures} failure(s)` : '\nAll optional-chaining checks passed');
process.exit(failures ? 1 : 0);
