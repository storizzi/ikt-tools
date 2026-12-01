'use strict';
// Two node-generator faults that both produced code which LOOKED compiled:
//
// 1. A callback writing a variable of an ENCLOSING scope —
//      done = false
//      p.then(() => { done = true })
//    emitted `const done = true` inside the callback: a fresh local shadowing
//    the outer `done`, which therefore never changed. The test observing it was
//    decided by the generator. The outer declaration must also be `let`.
//
// 2. A `fn` helper whose body awaits (sleep(), a client call, another async
//    helper) was emitted as a plain `function` around an `await` — a
//    SyntaxError, so the module failed to LOAD while compile returned
//    errors: []. The helper is now `async` and every call to it is awaited; and
//    compile now parses its own node output and reports a module that would not
//    load as an error (GENERATED_CODE_SYNTAX) instead of returning it.
//
// The emitted modules are not only inspected but RUN on the shared runtime, so
// "the callback really wrote the outer variable" is checked by behaviour.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ikt = require('../src');
const fw = require('../runtime/node');

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function compileUnit(src) {
  const r = ikt.compileUnit(src, { lang: 'node', runtime: 'shared' });
  if (r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
  return r.code;
}

/** Load a shared-runtime module and run its suites; returns the run summary. */
async function runShared(code, name) {
  const runtimePath = path.resolve(__dirname, '..', 'runtime', 'node.js');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-')), `${name}.js`);
  fs.writeFileSync(file, code.replace("require('ikt-tools/runtime/node')", `require(${JSON.stringify(runtimePath)})`));
  fw.reset();
  require(file);
  return fw.runSuites([name], {});
}

(async () => {
  console.log('\n[1. a callback writes the enclosing variable, it does not shadow it]');
  const CLOSURE = `
unit "closure" {
  fn settled(p) {
    done = false
    p.then(() => { done = true })
    sleep(5)
    return done
  }
  fn bump(n) {
    add = (k) => { n = n + k }
    add(2)
    return n
  }
  test "writes reach the outer scope" {
    r = null
    p = new Promise(res => { r = res })
    assert.equal(settled(p), false)
    r(1)
    assert.equal(settled(p), true)
    total = 0
    [1, 2, 3].forEach((x) => { total = total + x })
    assert.equal(total, 6)
    assert.equal(bump(1), 3)
  }
  test "a callback's own locals stay local" {
    seen = []
    [1, 2].forEach((x) => {
      y = x * 10
      seen.push(y)
    })
    assert.equal(seen, [10, 20])
  }
  test "nested callbacks" {
    count = 0
    [[1, 2], [3]].forEach((row) => {
      row.forEach((v) => { count = count + v })
    })
    assert.equal(count, 6)
  }
  test "a param written in its own callback is not redeclared" {
    out = [5].map((v) => {
      v = v + 1
      return v
    })
    assert.equal(out, [6])
  }
}
`;
  const closure = compileUnit(CLOSURE);
  check('no `const done` inside the callback', !/=>\s*\{\s*const done/.test(closure), (closure.match(/.*done.*/g) || []).join(' | '));
  check('outer `done` is let (it is reassigned by the callback)', /let done = false/.test(closure));
  check('callback assigns it bare', /\n\s*done = true;/.test(closure));
  check('outer `r` is let and the executor writes it bare', /let r = null/.test(closure) && /\n\s*r = res;/.test(closure));
  check('fn param written by a callback stays a param write', /\n\s*n = \(n \+ k\);/.test(closure) && !/const n\b/.test(closure));
  check("a callback's own local is still a const", /const y = \(x \* 10\)/.test(closure));
  check('a param reassigned in its own arrow is not redeclared', /\n\s*v = \(v \+ 1\);/.test(closure) && !/const v\b/.test(closure));
  const res1 = await runShared(closure, 'closure');
  check('…and the module RUNS: every test passes', res1.failed === 0 && res1.passed === 4, JSON.stringify(res1.errors));

  console.log('\n[1b. sibling branches are unaffected (per-scope, ba1ce47)]');
  const SIBLING = `
unit "sibling" {
  test "branches" {
    flag = true
    if (flag) {
      res = 1
      f = () => { res = 2 }
      f()
      assert.equal(res, 2)
    } else {
      res = 3
    }
  }
}
`;
  const sibling = compileUnit(SIBLING);
  const res1b = await runShared(sibling, 'sibling');
  check('a name declared in a branch is written by that branch\'s callback, and the module runs', res1b.failed === 0 && res1b.passed === 1, JSON.stringify(res1b.errors) + sibling);

  console.log('\n[1c. scenarios: a pre-declared local written by a callback]');
  const scen = ikt.compile(`
scenario "callback writes" {
  given {
    hits = 0
    [1, 2].forEach((x) => { hits = hits + x })
  }
  then {
    assert.equal(hits, 3)
  }
}
`, { lang: 'node' });
  check('scenario compiles', scen.errors.length === 0, JSON.stringify(scen.errors.map(e => e.message)));
  check('the callback assigns the scenario local bare', /\n\s*hits = \(hits \+ x\);/.test(scen.code) && !/const hits/.test(scen.code), (scen.code.match(/.*hits.*/g) || []).join(' | '));

  console.log('\n[2. a fn that awaits is async, and its callers await it]');
  const ASYNC = `
unit "asyncfn" {
  fn pause() {
    sleep(1)
    return 7
  }
  fn twice() {
    return pause() + pause()
  }
  fn plain(x) {
    return x + 1
  }
  test "awaited everywhere" {
    assert.equal(pause(), 7)
    assert.equal(twice(), 14)
    v = pause()
    assert.equal(v + 1, 8)
    assert.equal(plain(1), 2)
  }
  test "a callback that awaits is async" {
    got = []
    go = () => {
      sleep(1)
      got.push(pause())
    }
    go()
    sleep(5)
    assert.equal(got, [7])
  }
}
`;
  const asyncCode = compileUnit(ASYNC);
  check('fn pause() is async', /async function pause\(\)/.test(asyncCode));
  check('fn twice() is async (it awaits an async helper)', /async function twice\(\)/.test(asyncCode));
  check('fn plain() stays a plain function', /\n\s*function plain\(x\)/.test(asyncCode) && !/async function plain/.test(asyncCode));
  check('call in argument position is awaited', /assert\.equal\(\(await pause\(\)\), 7\)/.test(asyncCode));
  check('call in operand position is awaited', /\(\(await pause\(\)\) \+ \(await pause\(\)\)\)/.test(asyncCode));
  check('a block callback that awaits is an async arrow', /go = async \(\) => \{/.test(asyncCode));
  check('a non-awaiting call to a plain helper is not awaited', /assert\.equal\(plain\(1\), 2\)/.test(asyncCode));
  const res2 = await runShared(asyncCode, 'asyncfn');
  check('…and the module LOADS and RUNS: every test passes', res2.failed === 0 && res2.passed === 2, JSON.stringify(res2.errors));

  console.log('\n[2b. output that would not parse is a compile ERROR, not a silent success]');
  const gen = ikt.generators.node;
  const saved = gen.generateUnit;
  gen.generateUnit = () => "const { suite } = require('x');\nfunction f() {\n  await g();\n}\n";
  let bad;
  try { bad = ikt.compileUnit('unit "u" {\n  test "t" {\n    x = 1\n  }\n}\n', { lang: 'node' }); }
  finally { gen.generateUnit = saved; }
  check('reported as an error with iktCode GENERATED_CODE_SYNTAX', bad.errors.length === 1 && bad.errors[0].iktCode === 'GENERATED_CODE_SYNTAX', JSON.stringify(bad.errors.map(e => e.message)));
  check('the error names the generated line', bad.errors.length === 1 && bad.errors[0].line === 3 && /await g\(\)/.test(bad.errors[0].message), bad.errors[0] && bad.errors[0].message);
  check('no code is handed back', bad.code === '');
  gen.generateUnit = () => "function f() {\n  await g();\n}\n";
  let bad2;
  try { bad2 = ikt.compile('unit "u" {\n  test "t" {\n    x = 1\n  }\n}\n', { lang: 'node' }); }
  finally { gen.generateUnit = saved; }
  check('compile() (not only compileUnit) checks it too', bad2.errors.length === 1 && bad2.errors[0].iktCode === 'GENERATED_CODE_SYNTAX');

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nclosure-write-async-helper: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
