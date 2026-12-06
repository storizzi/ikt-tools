'use strict';
/**
 * `scenario "…" [action-id, …]` — crediting a cross-cutting scenario with the
 * endpoints it actually drives.
 *
 * Before this, a scenario could not say which actions it exercised, so every
 * coverage tool scored 37 scenarios as testing nothing and consumers wrote the
 * ids into `#` comments instead. A comment is not checkable: one naming a
 * long-deleted action (`[page-template]`) sat in two suites for months and was
 * the single thing failing a consumer's `--strict` coverage gate, because the
 * scanner could not tell prose from a reference.
 *
 * The syntax has to coexist with the data-driven form, which also uses `[`.
 */
const assert = require('assert');
const ikt = require('../src/index');

let failures = 0;
const check = (label, cond) => {
  if (cond) console.log(`  ✓ ${label}`); else { console.log(`  ✗ ${label}`); failures++; }
};

const ACTIONS = [
  { id: 'shares-create', version: '1.2.0', method: 'POST', path: '/shares', hasBody: true, category: 'shares' },
  { id: 'shares-get', version: '1.0.0', method: 'GET', path: '/shares/{id}', pathParams: ['id'], hasBody: false, category: 'shares' },
];
const compile = (src) => ikt.compileScenario(src, { lang: 'node', actions: ACTIONS });

const tagged = compile(`
scenario "Share a board" [shares-create, shares-get] {
  when { res = client.shares.sharesCreate({ itemId: "x" }) }
  then { assert.isObject(res) }
}
`);
check('compiles', tagged.errors.length === 0);
check('ACTIONS carries the declared ids', tagged.code.includes("const ACTIONS = ['shares-create', 'shares-get'];"));
check('VERSIONS resolves each id against the action catalog', tagged.code.includes("'shares-create': '1.2.0'"));
check('the registered test carries them too (so a RUN credits them)', tagged.code.includes("test('Share a board', ['shares-create', 'shares-get']"));

const untagged = compile(`
scenario "Plain" {
  when { res = client.shares.sharesCreate({ itemId: "x" }) }
  then { assert.isObject(res) }
}
`);
check('an untagged scenario is unchanged (empty ACTIONS)', untagged.errors.length === 0 && untagged.code.includes('const ACTIONS = [];'));

// The `[` ambiguity with the data-driven form.
const dataDriven = compile(`
scenario "Rows" with (a, b) [("x", 1), ("y", 2)] {
  when { res = client.shares.sharesCreate({ itemId: a }) }
  then { assert.isObject(res) }
}
`);
check('the data-row list is still parsed as data rows, not action ids',
  dataDriven.errors.length === 0 && dataDriven.code.includes('const ACTIONS = [];') && /Rows \[x, 1\]/.test(dataDriven.code));

const both = compile(`
scenario "Both" [shares-create] with (a) [("x")] {
  when { res = client.shares.sharesCreate({ itemId: a }) }
  then { assert.isObject(res) }
}
`);
check('ids and data rows can coexist',
  both.errors.length === 0 && both.code.includes("const ACTIONS = ['shares-create'];") && /Both \[x\]/.test(both.code));

const quoted = compile(`
scenario "Quoted" ["shares-get"] {
  when { res = client.shares.sharesGet("x") }
  then { assert.isObject(res) }
}
`);
check('quoted ids are accepted, as they are on a test', quoted.errors.length === 0 && quoted.code.includes("const ACTIONS = ['shares-get'];"));

// ── Steps, background and state (found building examples/todo-app) ──────────
// A file with a `background`, steps and data-driven rows but no `state` line
// generated code that used an undeclared `state` (node ReferenceError, python
// NameError); python's rows also dropped the background; a steps module always
// required ../helpers/mongo-validator; python stepModules without a `module`
// produced `from undefined import steps`; python wrote `client.items` (a
// category named like a dict method) as a bare `client["items"]`; and a python
// step whose `try` caught something raised NameError on _ikt_trace_enabled.
// These run the generated code (the category is "items" on purpose).
{
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { spawnSync } = require('child_process');
  const ITEMS = [{ id: 'items-create', version: '1.0.0', method: 'POST', path: '/items', hasBody: true, category: 'items' }];
  const STEPS = `
step "an item named" (name) {
  state.made = client.items.itemsCreate({ name: name })
}

step "nothing to undo" () {
  try { client.items.itemsUndo("x") }
}
`;
  const SCENARIOS = `
background {
  state.before = "ran"
}

scenario "Named" [items-create] {
  given "an item named" ("a")
  when "nothing to undo" ()
  then { assert.equal(state.made.name, "a") }
}

scenario "Rows" with (name) [("x"), ("y")] {
  given "an item named" (name)
  then {
    assert.equal(state.before, "ran")
    assert.equal(state.made.name, name)
  }
}
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-scenario-state-'));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

  // Node
  const steps = ikt.compileSteps(STEPS, { lang: 'node' });
  check('node steps compile', steps.errors.length === 0);
  check('node steps do not require a mongo validator they never use', !steps.code.includes('mongo-validator'));
  const scen = ikt.compileScenario(SCENARIOS, { lang: 'node', actions: ITEMS, stepModules: [{ varName: 'common', path: '../steps/common', module: 'steps.common' }] });
  check('node scenarios compile', scen.errors.length === 0);
  write('helpers/test-framework.js', `module.exports = require(${JSON.stringify(path.join(__dirname, '..', 'runtime', 'node'))});`);
  write('steps/common.js', steps.code);
  write('scenarios/s.test.js', scen.code);
  const fw = require('../runtime/node');
  fw.reset();
  require(path.join(dir, 'scenarios', 's.test.js'));
  const client = { items: { itemsCreate: async (body) => ({ id: '1', ...body }), itemsUndo: async () => { throw new Error('404'); } } };
  // eslint-disable-next-line no-undef
  const done = fw.runSuites(null, { client }).then((res) => {
    check('node: the scenario and both rows pass (state declared, background run in every row)',
      res.tests.length === 3 && res.tests.every((t) => t.status === 'pass') && res.errors.length === 0);
    if (res.errors.length) console.log(res.errors);
    fw.reset();

    // Python
    const nameless = ikt.compileScenario(SCENARIOS, { lang: 'python', actions: ITEMS, stepModules: [{ varName: 'common', path: '../steps/common' }] });
    check('python: stepModules without `module` is a compile error, not `from undefined import`',
      nameless.errors.length === 1 && /module/.test(nameless.errors[0].message));
    if (spawnSync('python3', ['--version']).error) { console.log('  - python3 not on PATH: python run skipped'); return; }
    const pySteps = ikt.compileSteps(STEPS, { lang: 'python' });
    const pyScen = ikt.compileScenario(SCENARIOS, { lang: 'python', actions: ITEMS, stepModules: [{ varName: 'common', path: '../steps/common', module: 'steps.common' }] });
    check('python scenarios compile', pySteps.errors.length === 0 && pyScen.errors.length === 0);
    write('py/helpers/__init__.py', '');
    write('py/helpers/test_framework.py', `import sys\nsys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'runtime', 'python'))})\nfrom ikt_api import *`);
    write('py/steps/__init__.py', '');
    write('py/steps/common.py', pySteps.code);
    write('py/scenarios/s.py', pyScen.code);
    write('py/host.py', [
      'import contextlib, json, sys, types',
      `sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'runtime', 'python'))})`,
      'import ikt_api',
      'def _undo(_id): raise RuntimeError("404")',
      'items = types.SimpleNamespace(items_create=lambda body: ikt_api.wrap(dict(body, id="1")), items_undo=_undo)',
      '@contextlib.contextmanager',
      'def ctx(_name):',
      '    yield {"client": types.SimpleNamespace(items=items)}',
      'rs = ikt_api.run_modules([sys.argv[1]], ctx)',
      'print(json.dumps([[r.test, r.ok, r.detail] for r in rs]))',
    ].join('\n'));
    const r = spawnSync('python3', [path.join(dir, 'py', 'host.py'), path.join(dir, 'py', 'scenarios', 's.py')], { encoding: 'utf8' });
    let rows = [];
    try { rows = JSON.parse(r.stdout); } catch { console.log(r.stdout, r.stderr); }
    check('python: the scenario and both rows pass (state declared, background run in every row)',
      rows.length === 3 && rows.every((x) => x[1]));
    if (rows.some((x) => !x[1])) console.log(rows);
  });
  done.then(() => {
    assert.strictEqual(failures, 0, `${failures} scenario-action-id check(s) failed`);
    console.log('scenario action ids: all checks passed');
  }).catch((e) => { console.error(e); process.exit(1); });
}
