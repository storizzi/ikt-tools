'use strict';
// `await` written in a suite is refused, with the reason.
//
// IKT awaits asynchronous calls where they stand, so `await` is never written.
// It was not a keyword, so `out = await m.go(1)` parsed as "assign the variable
// `await`" followed by a dangling `m.go(1)`, and emitted `const out = await;`.
// The output check caught that it would not load — and reported
// "this is a compiler bug", blaming the compiler for the one thing the author
// could fix. The message is now about the `await`, at the line it is on.
//
// `await` must still work as an ordinary name: suites exist that use it as a
// variable or a property, and promoting it to a reserved word would break them.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function unit(body) {
  return ikt.compileUnit(`
unit "u" {
  require m from "./m"
  test "t" {
${body}
  }
}
`, { lang: 'node', runtime: 'shared', appName: 't' });
}

console.log('\n[refused, and the message says what to do]');
for (const [label, body] of [
  ['assigned', '    out = await m.go(1)'],
  ['assigned from a dotted call', '    out = await m.inner.go(1)'],
  ['as a bare statement', '    await m.go(1)'],
  ['inside an assertion argument', '    assert.ok(await m.go(1))'],
]) {
  const r = unit(body);
  const msg = r.errors.map(e => e.message).join(' | ');
  check(`${label}: refused`, r.errors.length > 0, 'compiled without complaint');
  check(`${label}: names await`, /`await` is not written in IKT/.test(msg), msg);
  check(`${label}: says to remove it`, /Remove the `await`/.test(msg), msg);
  check(`${label}: carries a line number`, /at line \d+/.test(msg), msg);
  check(`${label}: does NOT blame the compiler`, !/compiler bug/.test(msg), msg);
}

console.log('\n[a variable called await is refused too, by name]');
// This never worked: `const await = 1;` is a reserved word inside the async
// function a test becomes, so it failed the output check with "this is a
// compiler bug" — the compiler accusing itself of the author's typo.
const asVar = unit('    await = 1\n    assert.equal(await, 1)');
const varMsg = asVar.errors.map(e => e.message).join(' | ');
check('refused', asVar.errors.length > 0, 'compiled without complaint');
check('says it cannot be a variable name', /cannot be used as a variable name/.test(varMsg), varMsg);
check('does NOT blame the compiler', !/compiler bug/.test(varMsg), varMsg);

console.log('\n[await is still usable as a property]');
for (const [label, body] of [
  ['read', '    assert.equal(m.await, 1)'],
  ['assigned', '    m.await = 2'],
]) {
  const r = unit(body);
  check(`a property, ${label}: still compiles`, r.errors.length === 0, r.errors.map(e => e.message).join(' | '));
}

console.log('\n[the emitted code is unchanged for ordinary calls]');
const ok = unit('    out = m.go(1)\n    assert.ok(out)');
check('an ordinary call compiles', ok.errors.length === 0, ok.errors.map(e => e.message).join(' | '));
check('and is awaited where it stands', /const out = await m\.go\(1\)/.test(ok.code), ok.code);

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nawait-refused: all checks passed');
