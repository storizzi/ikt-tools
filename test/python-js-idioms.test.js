'use strict';
// JavaScript idioms in a unit compiled for PYTHON are refused at compile time.
//
// Inside a unit, a method is emitted AS WRITTEN, because it names real code in
// the target language (renaming broke `Swatch(c).upperHex()`). That is right,
// and it is also why `rows.length` compiled cleanly and then failed at run time
// with an AttributeError: valid python syntax, so neither the generator nor the
// output check could see it. The same `.ikt` worked under node — a suite meant
// to be portable silently was not, and the failure arrived a test run later.
//
// The guard only names things that CANNOT be python. `.join`, `.split` and
// `.index` are real python methods and must still compile, which is why the
// array methods are flagged only when handed an arrow function: pandas and
// others do have a real `.map`.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function py(body) {
  return ikt.compileUnit(`
unit "u" {
  require m from "m"
  test "t" {
${body}
  }
}
`, { lang: 'python', runtime: 'shared', appName: 't' });
}

console.log('\n[refused, each with the python way to write it]');
for (const [label, body, names] of [
  ['.length', '    n = m.all().length', [/no `\.length`/, /len\(x\)/]],
  ['.push', '    m.all().push(1)', [/append/]],
  ['.includes', '    ok = m.all().includes(1)', [/`v in x`/]],
  ['.trim', '    s = m.text().trim()', [/strip/]],
  ['.toLowerCase', '    s = m.text().toLowerCase()', [/lower/]],
  ['.toUpperCase', '    s = m.text().toUpperCase()', [/upper/]],
  ['.startsWith', '    ok = m.text().startsWith("a")', [/startswith/]],
  ['.endsWith', '    ok = m.text().endsWith("a")', [/endswith/]],
  ['.indexOf', '    i = m.text().indexOf("a")', [/index/]],
  ['.toString', '    s = m.thing().toString()', [/str\(x\)/]],
  ['.map with an arrow', '    xs = m.all().map(x => x.name)', [/helpers\.py/]],
  ['.filter with an arrow', '    xs = m.all().filter(x => x.ok)', [/helpers\.py/]],
  ['.forEach with an arrow', '    m.all().forEach(x => x.go())', [/helpers\.py/]],
]) {
  const r = py(body);
  const msg = r.errors.map(e => e.message).join('\n');
  check(`${label}: refused`, r.errors.length > 0, 'compiled without complaint');
  for (const pattern of names) {
    check(`${label}: message matches ${pattern}`, pattern.test(msg), msg.split('\n')[0]);
  }
}

console.log("\n[IKT's own assertion vocabulary is not a method on a value]");
// The first version of this guard flagged `assert.includes(a, b)`, which is an
// IKT assertion that already emits `assert_.includes(…)`. That refused six
// suites of one consumer which had been compiling and passing for weeks. It
// surfaced the moment that consumer was added to the consumer sweep.
for (const [label, body] of [
  ['assert.includes', '    assert.includes(m.text(), "a")'],
  ['assert.notIncludes', '    assert.notIncludes(m.text(), "a")'],
  ['assert.every', '    assert.every(m.all(), "ok")'],
  ['assert.some', '    assert.some(m.all(), "ok")'],
  ['the bare includes() builtin', '    ok = includes(m.all(), 1)'],
  ['the bare every() builtin', '    ok = every(m.all(), "k")'],
]) {
  const r = py(body);
  check(`${label}: still compiles`, r.errors.length === 0, r.errors.map(e => e.message).join(' | '));
}

console.log('\n[real python methods are left alone]');
for (const [label, body] of [
  ['.join', '    s = ",".join(m.all())'],
  ['.split', '    xs = m.text().split(",")'],
  ['.strip', '    s = m.text().strip()'],
  ['.lower', '    s = m.text().lower()'],
  ['.append', '    m.all().append(1)'],
  ['.map WITHOUT an arrow', '    xs = m.frame().map(m.fn)'],
  ['len(x), the portable form', '    n = len(m.all())'],
  ['a property called length on nothing in particular', '    assert.ok(m.text())'],
]) {
  const r = py(body);
  check(`${label}: still compiles`, r.errors.length === 0, r.errors.map(e => e.message).join(' | '));
}

console.log('\n[node is untouched — these are legitimate there]');
const node = ikt.compileUnit(`
unit "u" {
  require m from "./m"
  test "t" {
    n = m.all().length
    xs = m.all().map(x => x.name)
    assert.equal(n, 1)
  }
}
`, { lang: 'node', runtime: 'shared', appName: 't' });
check('compiles for node', node.errors.length === 0, node.errors.map(e => e.message).join(' | '));
check('and keeps .length', /\.length/.test(node.code), node.code);

console.log('\n[one error lists every occurrence, so a port is fixed in one pass]');
const many = py('    n = m.all().length\n    m.all().push(1)\n    s = m.text().trim()');
const manyMsg = many.errors.map(e => e.message).join('\n');
check('a single error', many.errors.length === 1, `${many.errors.length} errors`);
check('naming .length', /\.length/.test(manyMsg), manyMsg);
check('naming .push', /\.push/.test(manyMsg), manyMsg);
check('naming .trim', /\.trim/.test(manyMsg), manyMsg);

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\npython-js-idioms: all checks passed');
