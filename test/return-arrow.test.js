'use strict';
// `return` followed by `(`: an arrow (`return () => { … }`) or a parenthesised
// expression written with a space (`return (a + b) * 2`) is a return statement.
//
// `return` is matched contextually so it stays usable as a name, and anything
// followed by `(` was read as a CALL of something called `return` — so a unit
// helper that hands back a callback (an id generator for the code under test)
// failed to parse, the error landing on the `.` of the first statement inside the
// arrow's body. `return(x)` with no space keeps its old reading.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

const unit = body => `unit "u" {\n${body}\n  test "t" {\n    assert.ok(true)\n  }\n}\n`;
const compile = src => ikt.compileUnit(src, { lang: 'node' });
const errors = r => JSON.stringify((r.errors || []).map(e => e.message || e.token));

{
  const r = compile(unit('  fn ids() {\n    counter = { n: 0 }\n    return () => {\n      counter.n = counter.n + 1\n      return "id" + counter.n\n    }\n  }'));
  check('return of a block-bodied arrow parses', (r.errors || []).length === 0, errors(r));
  check('… and is emitted as a returned arrow', /return \(\) => \{/.test(r.code || ''), r.code);
  check('… closing over the helper\'s local', /counter\.n = \(counter\.n \+ 1\)/.test(r.code || ''), r.code);
}
{
  const r = compile(unit('  fn twice() {\n    return x => x * 2\n  }'));
  check('return of an expression arrow (no parentheses) still parses', (r.errors || []).length === 0 && /return \(x\) => \(x \* 2\)/.test(r.code || ''), errors(r) + ' ' + r.code);
}
{
  const r = compile(unit('  fn add(a, b) {\n    return (a + b) * 2\n  }'));
  check('return (expr) with a space is a return of the whole expression', (r.errors || []).length === 0 && /return \(\(a \+ b\) \* 2\);/.test(r.code || ''), errors(r) + ' ' + r.code);
}
{
  const r = compile(unit('  fn call(f) {\n    return(f)\n  }'));
  check('return(x) with no space keeps its reading (a call)', (r.errors || []).length === 0 && /return\(f\)/.test(r.code || ''), errors(r) + ' ' + r.code);
}
{
  const r = compile(unit('  fn pick(o) {\n    return o.value\n  }'));
  check('regression: a plain return still parses', (r.errors || []).length === 0 && /return o\.value;/.test(r.code || ''), errors(r) + ' ' + r.code);
}

console.log(failures === 0 ? '\nAll passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
