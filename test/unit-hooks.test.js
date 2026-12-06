'use strict';
// Unit setup/teardown hooks, patch(), mock (python) and skip() — compiled AND
// RUN: python units on runtime/python/ikt_unit.py, node units on the shared
// runtime (runtime/node.js). What each must guarantee is checked by behaviour:
// an after hook runs when the test failed, a patch is gone after a failing
// test, a skip is counted apart from passes in the summary and the JUnit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ikt = require('../src');

const RUNTIME_PY = path.join(__dirname, '..', 'runtime', 'python', 'ikt_unit.py');
const RUNTIME_NODE = path.resolve(__dirname, '..', 'runtime', 'node.js');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-unit-hooks-'));
fs.mkdirSync(path.join(tmp, 'lib'));
fs.mkdirSync(path.join(tmp, 'gen'));

// --- the code under test, and a helper module that uses the runtime ----------
fs.writeFileSync(path.join(tmp, 'lib', 'subj.py'), `
LOG = []
def render(x):
    return "real:" + x
def use(x):
    return render(x)
class Clock:
    @staticmethod
    def now():
        return 1
`);
fs.writeFileSync(path.join(tmp, 'lib', 'helpers.py'), `
import os, shutil, tempfile
from ikt_unit import patch, on_cleanup, skip, require_module
import subj

def fake_renderer():
    """What a helper module does instead of hand-rolling patch-and-restore."""
    real = patch(subj, "render", lambda x: "fake:" + x)
    return real

def temp_project():
    d = tempfile.mkdtemp(prefix="ikt-hooks-")
    on_cleanup(lambda: shutil.rmtree(d, ignore_errors=True))
    return d

def exists(p):
    return os.path.exists(p)

def needs_missing():
    require_module("ikt_no_such_module_xyz")
`);
fs.writeFileSync(path.join(tmp, 'lib', 'patch_at_import.py'), `
from ikt_unit import patch
import subj
patch(subj, "render", lambda x: "leaked")
`);
fs.writeFileSync(path.join(tmp, 'lib', 'skip_at_import.py'), `
from ikt_unit import skip
skip("this file needs a codec")
`);
fs.writeFileSync(path.join(tmp, 'lib', 'by_name.py'), `
from subj import render
def go(x):
    return render(x)
`);

function compile(src, lang, extra = {}) {
  return ikt.compileUnit(src, { lang, ...extra });
}

function runPy(src, args = []) {
  const r = compile(src, 'python');
  if (r.errors.length) return { compileErrors: r.errors.map(e => e.message || String(e)) };
  const out = path.join(tmp, 'gen', `t${Math.random().toString(36).slice(2)}.py`);
  fs.writeFileSync(out, r.code);
  const junit = out.replace(/\.py$/, '.xml');
  const run = spawnSync('python3', [RUNTIME_PY, '--junit', junit, ...args, out], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: path.join(tmp, 'lib') },
  });
  return {
    code: r.code, status: run.status, stdout: run.stdout + run.stderr,
    junit: fs.existsSync(junit) ? fs.readFileSync(junit, 'utf8') : '',
  };
}

const line = (out, mark, test) => new RegExp(`^\\s*${mark}\\s+\\S.* › ${test}\\b`, 'm').test(out);

console.log('unit-hooks:');
const havePy = !spawnSync('python3', ['--version']).error;
if (!havePy) console.log('  (python3 not on PATH — python checks skipped)');

if (havePy) {
  console.log('\n[python: hooks run in order, around every test, and after a failure]');
  let r = runPy(`
unit "order" {
  require subj from "subj"
  before all { subj.LOG.append("before all") }
  before each { subj.LOG.append("before each") }
  after each { subj.LOG.append("after each") }
  after all { subj.LOG.append("after all") }
  test "one" { subj.LOG.append("one") }
  test "two fails" {
    subj.LOG.append("two")
    assert.fail("on purpose")
  }
}
unit "order seen" {
  require subj from "subj"
  test "the log" {
    assert.equal(subj.LOG, ["before all", "before each", "one", "after each",
      "before each", "two", "after each", "after all"])
  }
}`);
  check('compiles', !r.compileErrors, r.compileErrors && r.compileErrors.join('; '));
  check('after each and after all run although a test failed', line(r.stdout, 'ok', 'the log'), r.stdout);
  check('the failing test is still a failure', line(r.stdout, 'FAIL', 'two fails') && r.status === 1, r.stdout);

  r = runPy(`
unit "values" {
  require helpers from "helpers"
  state root
  before all { state.runs = 0 }
  before each {
    state.runs = state.runs + 1
    state.dir = helpers.temp_project()
  }
  test "a value made in before each reaches the test" {
    assert.ok(helpers.exists(state.dir))
    state.first = state.dir
  }
  test "a fresh one for the next test; the last one cleaned up" {
    assert.notEqual(state.dir, state.first)
    assert.equal(helpers.exists(state.first), false)
    assert.equal(state.runs, 2)
  }
}`);
  check('state carries hook values to tests; on_cleanup from a helper runs per test',
    r.status === 0 && /2 passed, 0 failed/.test(r.stdout), r.stdout);

  r = runPy(`
unit "before all fails" {
  require subj from "subj"
  before all { throw "no fixture" }
  after all { subj.LOG.append("torn down") }
  test "a" { assert.ok(true) }
  test "b" { assert.ok(true) }
}
unit "after it" {
  require subj from "subj"
  test "after all ran" { assert.ok(subj.LOG.count("torn down") == 1) }
}`);
  check('a failing before all fails every test of the unit',
    line(r.stdout, 'FAIL', 'a') && line(r.stdout, 'FAIL', 'b') && /before all: .*no fixture/.test(r.stdout), r.stdout);
  check('…and after all still runs', line(r.stdout, 'ok', 'after all ran'), r.stdout);

  r = runPy(`
unit "teardown fails" {
  after each { throw "teardown broke" }
  test "passes on its own" { assert.ok(true) }
}`);
  check('a failing after each fails the test it ran after', line(r.stdout, 'FAIL', 'passes on its own')
    && /after each: .*teardown broke/.test(r.stdout), r.stdout);

  r = runPy(`
unit "x" {
  before { x = 1 }
  test "t" { assert.ok(true) }
}`);
  check('a bare `before` in a unit is a compile error naming both forms',
    r.compileErrors && /before each.*before all/.test(r.compileErrors[0]), r.compileErrors && r.compileErrors[0]);

  console.log('\n[python: patch is undone after every test — failing or not — and at the end of the unit]');
  r = runPy(`
unit "patching" {
  require subj from "subj"
  require os from "os"
  test "patches, then fails" {
    real = patch(subj, "render", (x) => "fake:" + x)
    assert.equal(subj.use("a"), "fake:a")
    assert.equal(real("a"), "real:a")
    patch(subj.Clock, "now", () => 5)
    patch(os.environ, "IKT_HOOKS_TEST", "1", true)
    assert.equal(subj.Clock.now(), 5)
    assert.fail("on purpose")
  }
  test "everything is back" {
    assert.equal(subj.use("a"), "real:a")
    assert.equal(subj.Clock.now(), 1)
    assert.equal(os.environ.get("IKT_HOOKS_TEST"), null)
  }
  test "a misspelt name is refused" {
    assert.throws {
      patch(subj, "rendr", (x) => x)
    }
  }
}
unit "a helper patches" {
  require helpers from "helpers"
  require subj from "subj"
  test "the fake is in place" {
    helpers.fake_renderer()
    assert.equal(subj.use("a"), "fake:a")
  }
}
unit "a later unit" {
  require subj from "subj"
  test "never sees another unit's patch" { assert.equal(subj.use("a"), "real:a") }
}
unit "unit-long patch" {
  require subj from "subj"
  before all { patch(subj, "render", (x) => "unit:" + x) }
  test "one" { assert.equal(subj.use("a"), "unit:a") }
  test "two" { assert.equal(subj.use("a"), "unit:a") }
}
unit "after the unit-long patch" {
  require subj from "subj"
  test "it is gone" { assert.equal(subj.use("a"), "real:a") }
}`);
  check('a patched attribute, staticmethod and env var are restored after a failing test',
    line(r.stdout, 'ok', 'everything is back'), r.stdout);
  check('patch refuses an attribute that does not exist', line(r.stdout, 'ok', 'a misspelt name is refused'), r.stdout);
  check('a helper module\'s patch is undone before the next unit',
    line(r.stdout, 'ok', 'the fake is in place') && line(r.stdout, 'ok', 'never sees another unit\'s patch'), r.stdout);
  check('a patch in before all lasts the unit, then is undone',
    line(r.stdout, 'ok', 'one') && line(r.stdout, 'ok', 'two') && line(r.stdout, 'ok', 'it is gone'), r.stdout);
  check('only the deliberate failure fails', /7 passed, 1 failed/.test(r.stdout), r.stdout);

  r = runPy(`
unit "leaky import" {
  require leak from "patch_at_import"
  test "t" { assert.ok(true) }
}`);
  check('patch() at import time (no test to undo it) fails the file instead of leaking',
    r.status === 1 && /\[import\]/.test(r.stdout) && /outside a test or hook/.test(r.stdout), r.stdout);

  console.log('\n[python: mock]');
  r = runPy(`
unit "mocked" {
  mock subj from "subj" { render returns "double" }
  test "the double answers, and can be reprogrammed" {
    assert.equal(subj.use("q"), "double")
    subj.render.mockReturnValue("other")
    assert.equal(subj.use("q"), "other")
    assert.equal(subj.render.mock.calls, [["q"], ["q"]])
  }
  test "each test starts from the declaration" {
    assert.equal(subj.use("q"), "double")
    assert.equal(len(subj.render.mock.calls), 1)
  }
}
unit "after the mock" {
  require subj from "subj"
  test "the real function is back" { assert.equal(subj.use("q"), "real:q") }
}`);
  check('mock replaces a member, records calls and resets between tests',
    line(r.stdout, 'ok', 'the double answers, and can be reprogrammed') && line(r.stdout, 'ok', 'each test starts from the declaration'), r.stdout);
  check('mock is undone after its unit', line(r.stdout, 'ok', 'the real function is back'), r.stdout);

  r = runPy(`
unit "imported by name" {
  require byName from "by_name"
  mock subj from "subj" { render returns "double" }
  test "t" { assert.equal(byName.go("q"), "double") }
}`);
  check('a mock that a `from x import name` would bypass is refused, naming the holder',
    r.status === 1 && /also bound by name in .*by_name/.test(r.stdout), r.stdout);

  console.log('\n[python: skip is its own result]');
  r = runPy(`
unit "skips" {
  require helpers from "helpers"
  test "passes" { assert.ok(true) }
  test "skips on purpose" { skip("no pypdf here") }
  test "a precondition from a helper" { helpers.needs_missing() }
}
unit "skipped whole" {
  before all { skip("no browser") }
  test "a" { assert.fail("must not run") }
  test "b" { assert.fail("must not run") }
}`);
  check('a skip is neither a pass nor a failure', r.status === 0 && /1 passed, 0 failed, 4 skipped/.test(r.stdout), r.stdout);
  check('the runner prints the reason', /skip\s+skips › skips on purpose — no pypdf here/.test(r.stdout), r.stdout);
  check('require_module() skips with the module named',
    /skip\s+skips › a precondition from a helper — needs the python module ikt_no_such_module_xyz/.test(r.stdout), r.stdout);
  check('skip() in before all skips every test of the unit',
    /skip\s+skipped whole › a — no browser/.test(r.stdout) && /skip\s+skipped whole › b — no browser/.test(r.stdout), r.stdout);
  check('JUnit counts skips apart', /<testsuites[^>]*tests="5" failures="0"[^>]*skipped="4"/.test(r.junit), r.junit);
  check('JUnit marks the test <skipped message=…>', /name="skips on purpose"[^>]*><skipped message="no pypdf here"\/>/.test(r.junit), r.junit);

  r = runPy(`
unit "codec" {
  require codec from "skip_at_import"
  test "t" { assert.ok(true) }
}`);
  check('skip() while a required helper module imports skips the file',
    r.status === 0 && /skip\s+.* › \[import\] — this file needs a codec/.test(r.stdout) && /0 passed, 0 failed, 1 skipped/.test(r.stdout), r.stdout);

  r = runPy(`
unit "skip then teardown fails" {
  after each { throw "teardown broke" }
  test "t" { skip("why") }
}`);
  check('a failing teardown turns a skip into a failure', r.status === 1 && line(r.stdout, 'FAIL', 't'), r.stdout);

  // The host API: Results carry `skipped`, ok stays True so older hosts don't fail.
  const probe = spawnSync('python3', ['-c', `
import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(RUNTIME_PY))})
import ikt_unit
r = ikt_unit.Result("u", "t", True, "", 0.0)
print(r.skipped, ikt_unit.counts([r, r._replace(skipped=True), r._replace(ok=False)]))
`], { encoding: 'utf8' });
  check('Result.skipped defaults to False; counts() = (passed, failed, skipped)',
    probe.stdout.trim() === 'False (1, 1, 1)', probe.stdout + probe.stderr);
}

// --- node: shared runtime (runs) and jest (emits / refuses) --------------------
(async () => {
  console.log('\n[node shared runtime]');
  fs.writeFileSync(path.join(tmp, 'lib', 'subj.js'), `
const m = { LOG: [], render: (x) => 'real:' + x };
m.use = (x) => m.render(x);
module.exports = m;
`);
  const NODE_SRC = `
unit "node hooks" {
  require subj from "../lib/subj.js"
  before all {
    state.made = 0
    subj.LOG.push("before all")
  }
  before each { state.made = state.made + 1 }
  after each { subj.LOG.push("after each") }
  after all { subj.LOG.push("after all") }
  test "patches, then fails" {
    real = patch(subj, "render", (x) => "fake:" + x)
    assert.equal(subj.use("a"), "fake:a")
    assert.equal(real("a"), "real:a")
    assert.fail("on purpose")
  }
  test "restored, and before each ran per test" {
    assert.equal(subj.use("a"), "real:a")
    assert.equal(state.made, 2)
  }
  test "skips" { skip("no pdf") }
}
unit "node skipped whole" {
  before all { skip("no device") }
  test "a" { assert.fail("must not run") }
}`;
  const shared = compile(NODE_SRC, 'node', { runtime: 'shared' });
  check('compiles for the shared runtime', shared.errors.length === 0, shared.errors.map(e => e.message).join('; '));
  const file = path.join(tmp, 'gen', 'node-hooks.js');
  fs.writeFileSync(file, shared.code.replace("require('ikt-tools/runtime/node')", `require(${JSON.stringify(RUNTIME_NODE)})`));
  const fw = require(RUNTIME_NODE);
  fw.reset();
  require(file);
  const log = console.log; console.log = () => {};
  let res;
  try { res = await fw.runSuites(['node hooks', 'node skipped whole'], {}); } finally { console.log = log; }
  const status = Object.fromEntries(res.tests.map(t => [t.name, t.status]));
  check('a patch is undone after a failing test', status['restored, and before each ran per test'] === 'pass', JSON.stringify(res.tests));
  check('after each / after all ran around a failure',
    JSON.stringify(require(path.join(tmp, 'lib', 'subj.js')).LOG) === JSON.stringify(['before all', 'after each', 'after each', 'after each', 'after all']),
    JSON.stringify(require(path.join(tmp, 'lib', 'subj.js')).LOG));
  check('runSuites counts skips apart', res.passed === 1 && res.failed === 1 && res.skipped === 2, JSON.stringify(res));
  check('skip in a before hook skips the suite', status.a === 'skip', JSON.stringify(res.tests));

  fw.reset();
  delete require.cache[require.resolve(file)];
  require(file);
  console.log = () => {}; console.error = () => {};
  let r2;
  try { r2 = await fw.run({}); } finally { console.log = log; console.error = log; }
  check('run() counts skips apart too', r2.passed === 1 && r2.failed === 1 && r2.skipped === 2, JSON.stringify(r2));

  console.log('\n[node jest]');
  const jestSrc = NODE_SRC.replace(/.*patch\(.*\n/, '').replace(/.*real\("a"\).*\n/, '').replace(/.*skip\(.*\n/g, '');
  const jest = compile(jestSrc, 'node');
  check('hooks compile to jest\'s own', jest.errors.length === 0 && /beforeAll\(async/.test(jest.code)
    && /beforeEach\(async/.test(jest.code) && /afterEach\(async/.test(jest.code) && /afterAll\(async/.test(jest.code)
    && /const state = \{\};/.test(jest.code), jest.errors.map(e => e.message).join('; ') || jest.code);
  const refused = compile(NODE_SRC, 'node');
  check('patch()/skip() under jest are refused, naming the shared runtime',
    refused.errors.length > 0 && /runtime: 'shared'/.test(refused.errors[0].message), refused.errors.map(e => e.message).join('; '));

  const plain = compile('unit "u" {\n  require { f } from "./x"\n  test "t" { assert.ok(f()) }\n}\n', 'node', { runtime: 'shared' });
  check('a unit without hooks/patch/skip compiles as before (no scope code)',
    !/_ikt/.test(plain.code) && plain.code.includes("const { suite } = require('ikt-tools/runtime/node');"), plain.code);

  const native = ikt.parse(ikt.tokenize('unit "T" {\n  swift "T"\n  before each { x = 1 }\n  test "t" { expect Bool ok(1) }\n}\n'));
  check('hooks in a swift/kotlin unit are refused', native.errors.some(e => /only supported in statement-block units/.test(e.message)),
    native.errors.map(e => e.message).join('; '));

  // a host's own tests: ikt_unit.scope() undoes what patch/on_cleanup did inside it
  const hostPy = `
import os, sys
sys.path.insert(0, ${JSON.stringify(path.dirname(RUNTIME_PY))})
import ikt_unit
class O: x = 1
done = []
with ikt_unit.scope():
    ikt_unit.patch(O, "x", 2); ikt_unit.patch(os.environ, "IKT_SCOPE_T", "1", True)
    ikt_unit.on_cleanup(lambda: done.append(1))
assert O.x == 1 and "IKT_SCOPE_T" not in os.environ and done == [1]
try:
    with ikt_unit.scope():
        ikt_unit.patch(O, "x", 3); raise ValueError("boom")
except ValueError:
    pass
assert O.x == 1
try:
    ikt_unit.patch(O, "x", 4)
    raise SystemExit("patched outside any scope")
except RuntimeError:
    pass
print("ok")
`;
  const host = spawnSync('python3', ['-c', hostPy], { encoding: 'utf8' });
  check('ikt_unit.scope() gives a host its own patch scope, undone even when the block raises',
    host.status === 0 && host.stdout.trim() === 'ok', host.stdout + host.stderr);

  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.error(`unit-hooks: ${failures} failure(s)`); process.exit(1); }
  console.log('unit-hooks: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
