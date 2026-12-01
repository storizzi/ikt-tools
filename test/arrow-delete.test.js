'use strict';
// Arrow functions and the `delete` operator.
//
// Both gaps were hit writing real suites, and both failed in the same
// unhelpful way: the parse died somewhere AFTER the missing construct, so the
// diagnostic blamed whatever punctuation came next.
//
//   options.find(o => o.kind == "accept-server")
//     -> the '=' scanned as an assignment and the error landed on the '>'
//   delete process.env.FOO
//     -> emitted a bare `delete;` and the file would not parse
//
// Neither is exotic: `.find`/`.map` over a returned array is the ordinary way
// to assert about one element of a list, and `delete` is how a test unsets an
// environment variable it set. This suite pins the emission in every target
// language, and — more importantly — pins the two places the new syntax could
// quietly break EXISTING suites: the `=>` token must not disturb `=` or `==`,
// and the arrow lookahead must not mistake a parenthesised expression for a
// parameter list.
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
function emitted(expr, lang) {
  const r = compileExpr(expr, lang);
  const line = (r.code || '').split('\n').find(l => l.includes('y ='));
  return { errors: r.errors || [], line: (line || '').trim(), code: r.code || '' };
}

console.log('IKT arrow functions and delete\n');

// --- arrow functions: node ------------------------------------------------
for (const [expr, want] of [
  ['[1, 2].map(n => n * 2)', '(n) => (n * 2)'],
  ['items.find(o => o.kind == "x")', "(o) => (o.kind == 'x')"],
  ['f((a, b) => a + b)', '(a, b) => (a + b)'],
  ['g(() => 1)', '() => 1'],
  ['h(o => o.a.b)', '(o) => o.a.b'],
]) {
  const r = emitted(expr);
  check(`node: ${expr}`, r.errors.length === 0 && r.line.includes(want),
    JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line);
}

// A single param without parens must NOT be confused with a bare identifier —
// this is the shape the tokenizer change exists for.
{
  const r = emitted('list.filter(x => x)');
  check('node: bare-param arrow parses', r.errors.length === 0 && r.line.includes('(x) => x'),
    JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line);
}

// --- the other two targets ------------------------------------------------
// Only the node generator emits `unit` suites, so python and bash are exercised
// through a scenario, which is the only kind they produce.
const SCENARIO = `
suite arrows {
  test "arrow and delete" [items-list] {
    res = client.items.itemsList()
    hit = res.items.find(o => o.id == "x")
    delete res.cache
    assert.ok(hit)
  }
}
`;
{
  const r = ikt.compile(SCENARIO, { lang: 'python', kind: 'scenario' });
  check('python: emits a lambda', (r.errors || []).length === 0 && /lambda o:/.test(r.code || ''),
    JSON.stringify((r.errors || []).map(e => e.message)));
  check('python: delete emits `del`', /del res/.test(r.code || ''));
}

// Bash cannot express an arrow at all, and saying so is the whole point: an
// emitter that produced plausible-looking output here would ship a suite that
// runs and silently tests nothing.
{
  const r = ikt.compile(SCENARIO, { lang: 'bash', kind: 'scenario' });
  check('bash: reports unsupported rather than emitting code',
    /unsupported in bash: arrow function/.test(r.code || ''));
}

// --- block bodies ---------------------------------------------------------
// Emitted as real statements (node only). This is what a RECORDING DOUBLE
// needs: an injected platform method that both mutates a fake store and
// appends to a call log, or an event subscriber that pushes into two arrays.
// Until this existed, no dependency-injected unit with a recording double
// could be written in IKT at all — the whole shape had to move to hand-written
// JS, which is exactly what IKT-first forbids.
{
  const src = 'unit "u" {\n  test "t" {\n    y = f(x => { z = 1\n      log.push(z) })\n    assert.ok(y)\n  }\n}\n';
  const r = ikt.compileUnit(src, { lang: 'node' });
  const code = r.code || '';
  check('node: block-bodied arrow emits its statements',
    (r.errors || []).length === 0 && /\(x\) => \{/.test(code) && /const z = 1;/.test(code) && /log\.push\(z\);/.test(code),
    JSON.stringify((r.errors || []).map(e => e.message)) + ' :: ' + code);
  // A callback is invoked BY the code under test, usually synchronously, so
  // awaiting its bare calls would turn it into an async function whose promise
  // nobody waits for — and would break any contract that says "handlers run
  // synchronously, in order". Same rule as a `fn` helper.
  check('node: a block-bodied arrow does not await its bare calls',
    !/await log\.push/.test(code), code);
}
{
  // An empty block is a legal do-nothing callback, not a syntax error.
  const src = 'unit "u" {\n  test "t" {\n    y = f(() => { })\n    assert.ok(y)\n  }\n}\n';
  const r = ikt.compileUnit(src, { lang: 'node' });
  check('node: an empty block body emits `() => {}`',
    (r.errors || []).length === 0 && /\(\) => \{\}/.test(r.code || ''),
    JSON.stringify((r.errors || []).map(e => e.message)));
}
{
  // Python has no multi-statement lambda, so the refusal STANDS there and says
  // so rather than mistranslating. (Python only emits scenarios, so it is
  // exercised through one — same reason as the lambda check above.)
  const r = ikt.compile(`
suite arrows {
  test "block arrow" [items-list] {
    res = client.items.itemsList()
    hit = res.items.find(o => { x = o.id })
    assert.ok(hit)
  }
}
`, { lang: 'python', kind: 'scenario' });
  check('python: block-bodied arrow is still refused',
    /unsupported: arrow function with a block body/.test(r.code || ''),
    (r.code || '').slice(0, 300));
}

// --- delete ---------------------------------------------------------------
{
  const src = 'unit "u" {\n  test "t" {\n    delete process.env.FOO\n    assert.ok(true)\n  }\n}\n';
  const r = ikt.compileUnit(src, { lang: 'node' });
  check('node: delete emits', (r.errors || []).length === 0 && (r.code || '').includes('delete process.env.FOO'),
    JSON.stringify((r.errors || []).map(e => e.message)));
}
{
  const src = 'unit "u" {\n  test "t" {\n    delete obj[key]\n    assert.ok(true)\n  }\n}\n';
  const c = ikt.compileUnit(src, { lang: 'node' });
  check('node: delete on a subscript', (c.errors || []).length === 0 && /delete obj\[key\]/.test(c.code || ''),
    JSON.stringify((c.errors || []).map(e => e.message)));
}
// Contextual, not reserved: `delete` stays usable as a call and as a property,
// so no existing suite changes meaning.
{
  const src = 'unit "u" {\n  test "t" {\n    y = store.delete(id)\n    assert.ok(y)\n  }\n}\n';
  const r = ikt.compileUnit(src, { lang: 'node' });
  check('node: .delete() is still a method call',
    (r.errors || []).length === 0 && /store\.delete\(id\)/.test(r.code || ''),
    JSON.stringify((r.errors || []).map(e => e.message)));
}

// --- regressions the new syntax could cause ------------------------------
for (const [expr, want, label] of [
  ['a == b', '(a == b)', 'equality still tokenises'],
  ['(a + b) * c', '((a + b) * c)', 'parenthesised expression is not read as params'],
  ['(a)', 'a', 'single parenthesised value is not an arrow'],
]) {
  const r = emitted(expr);
  check(`regression: ${label}`, r.errors.length === 0 && r.line.includes(want),
    JSON.stringify(r.errors.map(e => e.message)) + ' :: ' + r.line);
}
{
  // Plain assignment: the ARROW token is emitted before '=', so this is the
  // check that '=' itself survived.
  const src = 'unit "u" {\n  test "t" {\n    y = 1\n    assert.equals(y, 1)\n  }\n}\n';
  const r = ikt.compileUnit(src, { lang: 'node' });
  check('regression: assignment still parses', (r.errors || []).length === 0 && /const y = 1/.test(r.code || ''),
    JSON.stringify((r.errors || []).map(e => e.message)));
}

console.log(failures === 0 ? '\nAll passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
