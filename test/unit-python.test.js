'use strict';
// Python unit generator: jest-kind `unit` suites compiled with lang 'python'
// and EXECUTED on runtime/python/ikt_unit.py — compile success alone proves
// nothing about whether the emitted module imports, registers and asserts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ikt = require('../src');

const RUNTIME = path.join(__dirname, '..', 'runtime', 'python', 'ikt_unit.py');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

const py = spawnSync('python3', ['--version']);
if (py.error) {
  console.log('unit-python: python3 not on PATH — skipped');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-unit-py-'));
// A module to test, loaded by FILE path from a sibling directory.
fs.mkdirSync(path.join(tmp, 'lib'));
fs.writeFileSync(path.join(tmp, 'lib', 'colours.py'), [
  'import re',
  'NAMED = {"red", "rebeccapurple"}',
  'def valid(c):',
  '    return bool(re.fullmatch(r"#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?", c)) or c in NAMED',
  'class Swatch:',
  '    def __init__(self, hexv):',
  '        self.hexv = hexv',
  '    def upperHex(self):',
  '        return self.hexv.upper()',
  'def explode():',
  '    raise ValueError("boom")',
].join('\n') + '\n');

function compileAndRun(src, opts = {}) {
  const r = ikt.compileUnit(src, { lang: 'python', ...opts });
  if (r.errors.length) return { compileErrors: r.errors };
  const out = path.join(tmp, 'gen', `t${Math.random().toString(36).slice(2)}.py`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, r.code);
  const run = spawnSync('python3', [RUNTIME, out], { encoding: 'utf8' });
  return { code: r.code, status: run.status, stdout: run.stdout + run.stderr };
}

console.log('unit-python:');

// 1. The happy path: file require, dotted require, helper with return, asserts,
//    a class whose name must NOT be snake_cased, and assert.throws.
const OK = `
unit "Colours" {
  require { valid, Swatch, explode } from "../lib/colours.py"
  require pathlib from "pathlib"

  fn hexOf(c) {
    return Swatch(c).upperHex()
  }

  test "accepts real colours" {
    assert.ok(valid("#fff"))
    assert.ok(valid("rebeccapurple"))
  }
  test "rejects a misspelt name" {
    assert.equal(valid("yello"), false)
  }
  test "helpers return values and class names survive" {
    assert.equal(hexOf("#abc"), "#ABC")
    p = pathlib.Path("a/b.txt")
    assert.equal(p.suffix, ".txt")
  }
  test "throws is caught" {
    assert.throws {
      explode()
    }
  }
}
`;
let r = compileAndRun(OK);
check('compiles', !r.compileErrors, r.compileErrors && r.compileErrors.map(String).join('; '));
check('emits the file loader for a path require', r.code && r.code.includes('load_file(__file__, "../lib/colours.py")'));
check('keeps an imported class name as written', r.code && r.code.includes('Swatch(c).upperHex()'), r.code);
check('runs green', r.status === 0, r.stdout);
check('reports all four tests', r.stdout && /4 passed, 0 failed/.test(r.stdout), r.stdout);

// 2. A failing assertion must FAIL the run (and say why).
r = compileAndRun(`
unit "Fails" {
  require { valid } from "../lib/colours.py"
  test "wrong on purpose" {
    assert.equal(valid("yello"), true, "yello is not a colour")
  }
}`);
check('a failing assertion exits non-zero', r.status === 1, r.stdout);
check('and prints the authored message', r.stdout && r.stdout.includes('yello is not a colour'), r.stdout);

// 3. throw inside a helper fails the test that calls it.
r = compileAndRun(`
unit "Throws" {
  fn mustBePositive(n) {
    if n < 1 {
      throw "not positive"
    }
    return n
  }
  test "bad input" {
    mustBePositive(0)
  }
}`);
check('throw in a helper fails the test', r.status === 1 && r.stdout.includes('not positive'), r.stdout);

// 4. assert.throws must fail when nothing is raised.
r = compileAndRun(`
unit "NoThrow" {
  require { valid } from "../lib/colours.py"
  test "expects a raise" {
    assert.throws {
      valid("#fff")
    }
  }
}`);
check('assert.throws fails when the block completes', r.status === 1, r.stdout);

// 5. Refusals are compile errors, never silent.
// `mock` works in python (test/unit-hooks.test.js runs it); what python
// cannot mean is still refused.
r = compileAndRun(`
unit "Mocked" {
  mock db from "./db" {}
  test "x" { assert.ok(true) }
}`);
check('a member-less mock (jest automock) is refused for python', r.compileErrors && /automock/i.test(String(r.compileErrors[0])),
  r.compileErrors && String(r.compileErrors[0]));
r = compileAndRun(`
unit "Mocked" {
  mock db from "./db" { get resolves 1 }
  test "x" { assert.ok(true) }
}`);
check('a `resolves` mock member is refused for python', r.compileErrors && /resolves.*node only/i.test(String(r.compileErrors[0])),
  r.compileErrors && String(r.compileErrors[0]));

r = compileAndRun(`
unit "A" {
  require { valid } from "../lib/colours.py"
  test "x" { assert.ok(true) }
}
unit "B" {
  require { valid } from "other_module"
  test "y" { assert.ok(true) }
}`);
check('one name from two modules is refused', r.compileErrors && /Conflicting/.test(String(r.compileErrors[0])),
  r.compileErrors && String(r.compileErrors[0]));

// 6. A module that fails to import is a reported failure, not a silent zero.
r = compileAndRun(`
unit "Missing" {
  require { nope } from "../lib/does_not_exist.py"
  test "x" { assert.ok(true) }
}`);
check('a missing required file fails the run', r.status === 1 && /\[import\]/.test(r.stdout), r.stdout);

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`unit-python: ${failures} failure(s)`); process.exit(1); }
console.log('unit-python: all checks passed');
