'use strict';
// An assert.throws label must be a literal string, and saying so is the point.
//
// `assert.throws "refused " + bad { … }` used to hit the generic "Expected '{'"
// and then cascade: five errors, the later ones about a `.` and a `}` the author
// never wrote, and not one of them saying that the label cannot be built with
// `+`. The fix is one error that names the constraint and the way round it —
// the block's own assertions do take an expression, so the varying part goes
// there. Written while porting a loop that tested several bad inputs.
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

console.log('\n[a built-up label is refused, once, with the reason]');
const built = unit(`    for bad in ["a", "b"] {
      assert.throws "refused " + bad {
        m.go(bad)
      }
    }`);
const msg = built.errors.map(e => e.message).join(' | ');
check('refused', built.errors.length > 0, 'compiled without complaint');
check('says the label must be a literal', /must be a single literal string/.test(msg), msg);
check('names concatenation as the problem', /cannot be built with `\+`/.test(msg), msg);
check('offers the way round it', /assertion inside the block/.test(msg), msg);
check('one error, not a cascade', built.errors.length === 1, `${built.errors.length}: ${msg}`);
check('no error about a stray `.`', !/Unexpected token '\.'/.test(msg), msg);
check('no error about a missing `}`', !/to close object/.test(msg), msg);

console.log('\n[other non-literal labels too]');
for (const [label, expr] of [
  ['a template-ish concatenation of two strings', '"a" + "b"'],
  ['a variable appended', '"a" + x'],
  ['a method call appended', '"a" + m.name()'],
]) {
  const r = unit(`    assert.throws ${expr} {\n      m.go()\n    }`);
  const m2 = r.errors.map(e => e.message).join(' | ');
  check(`${label}: refused with the literal message`,
    r.errors.length > 0 && /must be a single literal string/.test(m2), m2);
}

console.log('\n[the forms that are allowed still compile]');
for (const [label, body] of [
  ['a literal label', '    assert.throws "it is refused" {\n      m.go()\n    }'],
  ['no label at all', '    assert.throws {\n      m.go()\n    }'],
  ['a literal label with a catch block', `    assert.throws "it is refused" {
      m.go()
    } catch (err) {
      assert.ok(err.message.length > 0)
    }`],
  ['the varying part inside, which is the intended shape', `    for bad in ["a", "b"] {
      assert.throws "the input is refused" {
        m.go(bad)
      } catch (err) {
        assert.ok(err.message.includes(bad), bad)
      }
    }`],
]) {
  const r = unit(body);
  check(`${label}: compiles`, r.errors.length === 0, r.errors.map(e => e.message).join(' | '));
}

console.log('\n[a plain assert.throwsSomething(...) call is not touched]');
const plain = unit('    m.throwsLater()\n    assert.ok(m.throwsChecked(1))');
check('compiles', plain.errors.length === 0, plain.errors.map(e => e.message).join(' | '));

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nthrows-label-literal: all checks passed');
