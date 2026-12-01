'use strict';
// The pluggable store validator: `store.method(args)` in a suite, step or
// scenario calls the runner's ctx.store (awaited in node, snake_case methods in
// python), so each app asserts on its own store — Mongo, JSON files, markdown
// and git — without the compiler knowing which. A run with no ctx.store fails
// saying so. In a unit (no ctx) `store` is an ordinary name; `mongo.*` is
// unchanged. Bash cannot reach a host object and says so.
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

const ACTIONS = [{ id: 'notes-list', version: '1.0.0', method: 'GET', path: '/notes', pathParams: [], hasBody: false }];
const SUITE = `
suite stored {
  test "asserts through the store" [notes-list] {
    store.assertStatus("A-1", "Done")
    assert.equal(store.statusOf("A-1"), "Done")
    assert.equal(len(store.changed()), 2)
  }

  test "a failing store assertion fails the test" [notes-list] {
    store.assertStatus("A-1", "Open")
  }
}
`;
const NOSTORE = `
suite bare {
  test "no store on ctx" [notes-list] {
    store.assertStatus("A-1", "Done")
  }
}
`;
const compile = (src, lang) => ikt.compile(src, { lang, actions: ACTIONS });

console.log('store: compile');
{
  const node = compile(SUITE, 'node');
  check('node awaits the host call', node.errors.length === 0
    && /await _iktStore\(ctx\)\.statusOf\('A-1'\)/.test(node.code) && /function _iktStore\(ctx\)/.test(node.code),
    node.errors.map(e => e.message).join('; '));
  const py = compile(SUITE, 'python');
  check('python snake-cases the method', py.errors.length === 0
    && /_ikt_store\(ctx\)\.status_of\("A-1"\)/.test(py.code) && /def _ikt_store\(ctx\)/.test(py.code));
  const plain = compile('suite s {\n  test "t" [notes-list] {\n    assert.ok(true)\n  }\n}\n', 'node');
  check('no helper when nothing uses the store', !/_iktStore/.test(plain.code));
  const mongo = compile('suite s {\n  test "t" [notes-list] {\n    mongo.assertItemExists("x")\n  }\n}\n', 'node');
  check('mongo.* is unchanged', /await mongoValidator\.assertItemExists\('x'\)/.test(mongo.code) && !/_iktStore/.test(mongo.code));
  const unit = ikt.compile('unit "u" {\n  test "t" {\n    store = "abc"\n    assert.equal(store.toUpperCase(), "ABC")\n  }\n}\n', { lang: 'node' });
  check('in a unit, store is an ordinary name', unit.errors.length === 0 && !/_iktStore/.test(unit.code)
    && /store\.toUpperCase\(\)/.test(unit.code),
    unit.errors.map(e => e.message).join('; '));
  const bash = compile(SUITE, 'bash');
  check('bash says it cannot', bash.errors.length === 0 && /unsupported in bash: store\.assertStatus/.test(bash.code)
    && /'<unsupported in bash: store\.statusOf>'/.test(bash.code));
  const scen = compile('scenario "s" {\n  then {\n    store.assertStatus("A-1", "Done")\n  }\n}\n', 'node');
  check('a scenario reaches the store too', scen.errors.length === 0
    && /await _iktStore\(ctx\)\.assertStatus/.test(scen.code), scen.errors.map(e => e.message).join('; '));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-store-'));
fs.mkdirSync(path.join(tmp, 'helpers'));
fs.mkdirSync(path.join(tmp, 'generated'));

(async () => {
  console.log('store: node');
  {
    fs.writeFileSync(path.join(tmp, 'helpers', 'test-framework.js'),
      `module.exports = require(${JSON.stringify(path.join(__dirname, '..', 'runtime', 'node'))});\n`);
    fs.writeFileSync(path.join(tmp, 'generated', 'stored.js'), compile(SUITE, 'node').code);
    fs.writeFileSync(path.join(tmp, 'generated', 'bare.js'), compile(NOSTORE, 'node').code);
    const fw = require(path.join(__dirname, '..', 'runtime', 'node'));
    fw.reset();
    require(path.join(tmp, 'generated', 'stored.js'));
    require(path.join(tmp, 'generated', 'bare.js'));
    const ctx = {
      store: {
        statusOf: async () => 'Done',
        assertStatus: async (id, want) => {
          if (want !== 'Done') throw new Error(`${id} is Done, not ${want}`);
        },
        changed: () => ['a.md', 'b.md'],   // a plain (sync) method works too
      },
    };
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    const res = await fw.runSuites(['stored'], ctx);
    const bare = await fw.runSuites(['bare'], {});
    console.log = log; console.error = err;
    check('the store\'s answers reach the asserts', res.passed === 1, JSON.stringify(res.errors));
    check('a store assertion failing fails its test', res.failed === 1
      && JSON.stringify(res.errors).includes('A-1 is Done, not Open'), JSON.stringify(res.errors));
    check('no ctx.store says so', bare.failed === 1 && JSON.stringify(bare.errors).includes('no store validator'),
      JSON.stringify(bare.errors));
  }

  console.log('store: python');
  if (spawnSync('python3', ['--version']).error) {
    console.log('  python3 not on PATH — skipped');
  } else {
    const runtime = path.join(__dirname, '..', 'runtime', 'python');
    fs.writeFileSync(path.join(tmp, 'helpers', 'test_framework.py'),
      `import sys\nsys.path.insert(0, ${JSON.stringify(runtime)})\nfrom ikt_api import *  # noqa\n`);
    fs.writeFileSync(path.join(tmp, 'helpers', '__init__.py'), '');
    fs.writeFileSync(path.join(tmp, 'generated', 'stored.py'), compile(SUITE, 'python').code);
    fs.writeFileSync(path.join(tmp, 'generated', 'bare.py'), compile(NOSTORE, 'python').code);
    fs.writeFileSync(path.join(tmp, 'host.py'), `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(runtime)})
import ikt_api

class Store:
    def status_of(self, id):
        return "Done"
    def assert_status(self, id, want):
        if want != "Done":
            raise AssertionError("%s is Done, not %s" % (id, want))
    def changed(self):
        return ["a.md", "b.md"]

@contextlib.contextmanager
def context(name):
    yield {"store": Store()} if name == "stored" else {}

results = ikt_api.run_modules(sys.argv[1:], context)
print(json.dumps([r._asdict() for r in results]))
`);
    const run = spawnSync('python3', [path.join(tmp, 'host.py'),
      path.join(tmp, 'generated', 'stored.py'), path.join(tmp, 'generated', 'bare.py')], { encoding: 'utf8' });
    let out;
    try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch (e) {
      check('the host produced results', false, run.stdout + run.stderr);
    }
    if (out) {
      const by = (t) => out.find(r => r.test === t) || {};
      check('the store\'s answers reach the asserts', by('asserts through the store').ok, JSON.stringify(out));
      check('a store assertion failing fails its test', by('a failing store assertion fails the test').ok === false
        && String(by('a failing store assertion fails the test').detail).includes('A-1 is Done, not Open'), JSON.stringify(out));
      check('no ctx store says so', by('no store on ctx').ok === false
        && String(by('no store on ctx').detail).includes('no store validator'), JSON.stringify(out));
    }
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.error(`store: ${failures} failed`); process.exit(1); }
  console.log('store: ok');
})();
