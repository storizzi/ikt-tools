'use strict';
// A unit test may carry ids, as a suite test does: `test "name" [a, b] { … }`.
// They say what the test covers (for `ikt coverage`); this checks they parse in
// every kind of unit and reach each output: the shared Node runtime's test()
// and result rows, Python's Result.ids and JUnit <property name="ikt.ids">, a
// comment in jest / XCTest / JUnit — and that a unit WITHOUT ids compiles
// exactly as before.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('unit-test-ids:');

const TAGGED = `
unit "maths" {
  require { add } from "./add"

  test "adds" [adding, maths-basic] {
    assert.equal(add(1, 2), 3)
  }

  test "no ids" {
    assert.equal(add(0, 0), 0)
  }

  test "wrapped" [
    adding,
    "quoted-id",
  ] {
    assert.equal(add(2, 2), 4)
  }
}
`;
const UNTAGGED = TAGGED.replace(' [adding, maths-basic]', '').replace(/ \[\n {4}adding,\n {4}"quoted-id",\n {2}\]/, '');

// --- parse -------------------------------------------------------------------
const parsed = ikt.parse(ikt.tokenize(TAGGED));
check('parses with no errors', parsed.errors.length === 0, JSON.stringify(parsed.errors.map((e) => e.message)));
const tests = parsed.units[0].tests;
check('ids are read', JSON.stringify(tests[0].actionIds) === '["adding","maths-basic"]', JSON.stringify(tests[0].actionIds));
check('a test without ids has none', JSON.stringify(tests[1].actionIds) === '[]');
check('a wrapped list with a quoted id and a trailing comma', JSON.stringify(tests[2].actionIds) === '["adding","quoted-id"]', JSON.stringify(tests[2].actionIds));
const bad = ikt.parse(ikt.tokenize('unit "u" {\n  require { a } from "./a"\n  test "t" [x {\n    assert.ok(a)\n  }\n}\n'));
check('an unclosed id list fails to parse', bad.errors.length > 0);

// --- shared Node runtime: test(name, [ids], …) and the result rows -------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-unit-ids-'));
fs.writeFileSync(path.join(tmp, 'add.js'), 'module.exports = { add: (a, b) => a + b };\n');
const shared = ikt.compileUnit(TAGGED, { lang: 'node', runtime: 'shared' });
check('shared: compiles', shared.errors.length === 0, JSON.stringify(shared.errors.map((e) => e.message)));
check('shared: ids in test()', shared.code.includes(`test("adds", ['adding', 'maths-basic'], async`), shared.code);
check('shared: none → []', shared.code.includes(`test("no ids", [], async`));
const sharedPlain = ikt.compileUnit(UNTAGGED, { lang: 'node', runtime: 'shared' });
check('shared: a unit without ids compiles as before (every test gets [])', !/test\("[^"]+", \['/.test(sharedPlain.code));

(async () => {
  const fw = require('../runtime/node');
  fw.reset();
  const file = path.join(tmp, 'maths.test.js');
  fs.writeFileSync(file, shared.code.replace("require('ikt-tools/runtime/node')", `require(${JSON.stringify(path.join(__dirname, '..', 'runtime', 'node.js'))})`));
  const log = console.log;
  console.log = () => {};
  let res;
  try { require(file); res = await fw.runSuites(null, {}); } finally { console.log = log; }
  const row = (name) => res.tests.find((t) => t.name === name) || {};
  check('shared: all three pass', res.passed === 3, JSON.stringify(res));
  check('shared: a result row carries the test\'s ids', JSON.stringify(row('adds').ids) === '["adding","maths-basic"]', JSON.stringify(row('adds')));
  check('shared: a test without ids has no ids field', !('ids' in row('no ids')));

  // --- jest: a comment ---------------------------------------------------------
  const jest = ikt.compileUnit(TAGGED, { lang: 'node' });
  check('jest: compiles', jest.errors.length === 0);
  check('jest: ids as a comment above the test', /\/\/ covers: adding, maths-basic\n\s*test\("adds", async/.test(jest.code), jest.code);
  check('jest: a unit without ids is unchanged', ikt.compileUnit(UNTAGGED, { lang: 'node' }).code === jest.code.replace(/^\s*\/\/ covers: .*\n/gm, ''));

  // --- python: ids=[…], Result.ids, JUnit ------------------------------------------
  const py = ikt.compileUnit(TAGGED.replace('"./add"', '"../add.py"'), { lang: 'python' });
  check('python: compiles', py.errors.length === 0, JSON.stringify(py.errors.map((e) => e.message)));
  check('python: ids=[…] on test()', py.code.includes('test("adds", _test_0, ids=["adding", "maths-basic"])'), py.code);
  check('python: no ids → the call as before', py.code.includes('test("no ids", _test_1)\n'));
  const pyPlain = ikt.compileUnit(UNTAGGED.replace('"./add"', '"../add.py"'), { lang: 'python' });
  check('python: a unit without ids has no ids=', !pyPlain.code.includes('ids='));
  if (spawnSync('python3', ['--version']).error) {
    console.log('  - python3 not on PATH: running the python module skipped');
  } else {
    fs.writeFileSync(path.join(tmp, 'add.py'), 'def add(a, b):\n    return a + b\n');
    fs.mkdirSync(path.join(tmp, 'gen'), { recursive: true });
    const mod = path.join(tmp, 'gen', 'maths.py');
    fs.writeFileSync(mod, py.code);
    const junit = path.join(tmp, 'maths.xml');
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'runtime', 'python'))})`,
      'import ikt_unit',
      `rs = ikt_unit.run_modules([${JSON.stringify(mod)}])`,
      `ikt_unit.write_junit(rs, ${JSON.stringify(junit)})`,
      'print(json.dumps([{"test": r.test, "ok": r.ok, "ids": list(r.ids), "fields": len(r)} for r in rs]))',
    ].join('\n');
    const run = spawnSync('python3', ['-c', script], { encoding: 'utf8' });
    let rows = [];
    try { rows = JSON.parse(run.stdout); } catch { /* reported below */ }
    const r0 = rows.find((r) => r.test === 'adds') || {};
    check('python: runs', rows.length === 3 && rows.every((r) => r.ok), run.stdout + run.stderr);
    check('python: Result.ids', JSON.stringify(r0.ids) === '["adding","maths-basic"]', JSON.stringify(r0));
    check('python: Result is still six fields', r0.fields === 6);
    const xml = fs.existsSync(junit) ? fs.readFileSync(junit, 'utf8') : '';
    check('python: JUnit carries <property name="ikt.ids">', xml.includes('<property name="ikt.ids" value="adding,maths-basic"/>'), xml);
    check('python: JUnit for a test without ids is unchanged', xml.includes('name="no ids" time=') && /name="no ids" time="[\d.]+"\/>/.test(xml), xml);
    const parsedXml = require('../runtime/junit').parseJunit(xml);
    check('runtime/junit reads the ids back', JSON.stringify((parsedXml.find((c) => c.id.endsWith('adds')) || {}).ids) === '["adding","maths-basic"]', JSON.stringify(parsedXml));
  }

  // --- native units: allowed, a comment in XCTest / JUnit ---------------------------
  const NATIVE = `
unit "Rules" {
  swift "Rules"
  kotlin "com.example.Rules"
  test "fits" [title-length] {
    expect Bool fits(length: 3)
  }
  test "plain" {
    expect Int max() == 60
  }
}
`;
  const np = ikt.parse(ikt.tokenize(NATIVE));
  check('native: parses (ids before the body are not mistaken for a statement-block unit)', np.errors.length === 0 && np.unitSuites.length === 1, JSON.stringify(np.errors.map((e) => e.message)));
  check('native: ids read', JSON.stringify(np.unitSuites[0].tests[0].actionIds) === '["title-length"]');
  const sw = ikt.compile(NATIVE, { lang: 'swift', module: 'M' });
  const kt = ikt.compile(NATIVE, { lang: 'kotlin', package: 'p' });
  check('swift: a comment above the test', /\/\/ covers: title-length\n\s*func test_fits\(\)/.test(sw.code), sw.code);
  check('kotlin: a comment above the test', /\/\/ covers: title-length\n\s*@Test fun fits\(\)/.test(kt.code), kt.code);
  const swPlain = ikt.compile(NATIVE.replace(' [title-length]', ''), { lang: 'swift', module: 'M' });
  check('swift: without ids, unchanged', swPlain.code === sw.code.replace(/^\s*\/\/ covers: .*\n/gm, ''));

  if (failures) { console.error(`unit-test-ids: ${failures} failure(s)`); process.exit(1); }
  console.log('unit-test-ids: all passed');
})();
