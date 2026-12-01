'use strict';
// A unit `fn` helper named like a contextual keyword — `state`, `before`, `after`.
//
// `fn state() { … }` used to take the whole compile down: the helper-name
// expect() refused the `state` token without consuming it, the '(' expect did
// the same, and the parameter loop (`while (peek() !== ')')`) then spun on that
// one token forever, pushing a parse error each turn until the process ran out
// of memory. A batch generator (`--units-only`) died with it, so one file's
// typo cost every other file its output.
//
// `state`, `before` and `after` are already ordinary names inside test bodies
// (the parser treats them as identifiers in expression position), so a helper
// may take them too. A genuinely reserved word (`test`, `if`, …) is refused
// with a clear error naming the line — and either way the parse must END.
//
// The compile runs in a child process with a timeout and a small heap, so a
// regression fails this test instead of hanging `npm test`.
const { spawnSync } = require('child_process');
const path = require('path');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

// Compile `src` in an isolated, bounded child. Returns { timedOut, errors, code }.
function compileBounded(src) {
  const script = `
    const ikt = require(${JSON.stringify(path.join(__dirname, '..', 'src'))});
    const r = ikt.compileUnit(process.env.IKT_SRC, { lang: 'node' });
    process.stdout.write(JSON.stringify({ errors: r.errors.map(e => e.message), code: r.code }));
  `;
  const res = spawnSync(process.execPath, ['--max-old-space-size=128', '-e', script], {
    env: Object.assign({}, process.env, { IKT_SRC: src }),
    timeout: 15000,
    encoding: 'utf8',
  });
  if (res.error || res.status !== 0) {
    return { timedOut: true, errors: [], code: '', detail: String(res.error || res.stderr).slice(0, 300) };
  }
  return Object.assign({ timedOut: false }, JSON.parse(res.stdout));
}

console.log('\n[fn state() — compiles, and terminates]');
{
  const r = compileBounded(`
unit "keyword helper names" {
  require { f } from "./x"

  fn state() {
    return { a: 1 }
  }

  fn before(after) {
    return after + 1
  }

  test "helpers are callable" {
    s = state()
    assert.strictEqual(s.a, 1)
    assert.strictEqual(state().a, 1)
    assert.strictEqual(before(1), 2)
  }
}
`);
  check('compile terminates (no runaway loop)', !r.timedOut, r.detail);
  check('no errors', !r.timedOut && r.errors.length === 0, JSON.stringify(r.errors));
  check('state helper emitted', r.code.includes('function state() {'));
  check('keyword-named parameter accepted', r.code.includes('function before(after) {'));
  check('state() call emitted', /const s = (await )?state\(\);/.test(r.code), (r.code.split('\n').find(l => l.includes('const s')) || '').trim());
  check('state().a chain emitted', /state\(\)\.a/.test(r.code));
  check('before(1) call emitted', /before\(1\)/.test(r.code));

  // The emitted module must actually run: stub describe/test and evaluate it.
  if (!r.timedOut && r.errors.length === 0) {
    const tests = [];
    const runnable = r.code.replace(/^const \{ f \} = require\('\.\/x'\);$/m, '');
    new Function('describe', 'test', 'require', runnable)((n, fn) => fn(), (n, fn) => tests.push(fn), require);
    Promise.all(tests.map(t => t())).then(
      () => check('generated tests pass when run', true),
      (e) => check('generated tests pass when run', false, e.message),
    ).then(finish);
  } else {
    check('generated tests pass when run', false, 'not compiled');
    setImmediate(finish);
  }
}

function finish() {
  console.log('\n[a reserved word as a helper name — fails fast with a clear error]');
  for (const [name, src] of [
    ['fn test()', `unit "u" {\n  require { f } from "./x"\n  fn test() {\n    return 1\n  }\n  test "t" {\n    assert.ok(true)\n  }\n}\n`],
    ['fn if(a)', `unit "u" {\n  require { f } from "./x"\n  fn if(a) {\n    return a\n  }\n  test "t" {\n    assert.ok(true)\n  }\n}\n`],
  ]) {
    const r = compileBounded(src);
    check(`${name}: compile terminates`, !r.timedOut, r.detail);
    const msg = r.errors.join(' | ');
    check(`${name}: error names the helper and the line`, /helper name/i.test(msg) && /reserved/i.test(msg) && /line 3/.test(msg), msg);
    check(`${name}: a handful of errors, not a flood`, r.errors.length > 0 && r.errors.length < 10, String(r.errors.length));
  }

  console.log('\n[a bad parameter token — fails fast]');
  {
    const r = compileBounded(`unit "u" {\n  require { f } from "./x"\n  fn g(a, "b") {\n    return a\n  }\n  test "t" {\n    assert.ok(true)\n  }\n}\n`);
    check('compile terminates', !r.timedOut, r.detail);
    check('error reported on line 3', r.errors.some(e => /parameter/i.test(e) && /line 3/.test(e)), r.errors.join(' | '));
    check('a handful of errors, not a flood', r.errors.length > 0 && r.errors.length < 10, String(r.errors.length));
  }

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nunit-helper-keyword-name: all checks passed');
}
