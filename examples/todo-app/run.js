// Start the to-do server, run every kind of generated test against it, stop it.
//
//   node run.js                     everything
//   node run.js api-node api-bash   only those kinds
//   node run.js --json out.json     also write every test's result to out.json
//
// Kinds, in the order they run:
//   unit-node      generated/node/units      IKT's Node runner (runtime/node)
//   unit-python    generated/python/units    IKT's Python runner (runtime/python/ikt_unit.py)
//   native         generated/swift, kotlin   Swift: `swift test` when swift is installed; Kotlin: compile-only
//   api-node       generated/node/api        IKT's Node runner, with a fetch client
//   api-python     generated/python/api      runtime/python/ikt_api.py, with a urllib client
//   api-bash       generated/bash/api        bash + curl + jq, through helpers/ikt-bash.sh
//   scenario       generated/{node,python}/scenarios   Given/When/Then, in Node and in Python
//   ui             generated/node/ui         a real browser, when Playwright is installed
//
// A kind whose tool is missing (python3, swift, curl, jq, Playwright) is SKIPPED and
// says why (helpers/tools.js decides). The exit code is 1 when any test failed, otherwise 0.
//
// --json FILE writes { results: [{ section, kind, suite, name, test, status, reason, ids? }] },
// status pass | fail | skip | compiled — the results `ikt coverage --results` reads.
// `section` is one of the kinds below; `kind` says which compiled form ran: unit-node,
// unit-python, native-swift, native-kotlin, api-node, api-python, api-bash,
// scenario-node, scenario-python, ui (features.json's `kind` names these). `suite` is
// the suite, unit or scenario the test is in, as in its .ikt source; `ids` are the
// test's [ids] when the runner reports them (IKT's Node and Python runners do). A
// whole kind skipped for a missing tool is one row with suite "*" and name "(all)".
//
// Environment:
//   IKT_WEB_DRIVER_FROM=<dir>   a folder whose node_modules has playwright (for `ui`)
//   IKT_WEB_DRIVER_CHROMIUM=<binary>  launch this Chromium instead of the one Playwright expects
//   IKT_TODO_SKIP_SWIFT=1       don't build and run the Swift tests (they take ~20s the first time)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const fw = require('ikt-tools/runtime/node');
const { createDriver, MISSING } = require('ikt-tools/runtime/web-driver');
const { createServer } = require('./server');
const { createClient } = require('./helpers/client');
const tools = require('./helpers/tools');
const actions = require('./actions.json');

const HERE = __dirname;
const GEN = path.join(HERE, 'generated');
const RUNTIME_PY = path.join(path.dirname(require.resolve('ikt-tools')), '..', 'runtime', 'python');
const KINDS = ['unit-node', 'unit-python', 'native', 'api-node', 'api-python', 'api-bash', 'scenario', 'ui'];

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonFile = jsonAt >= 0 ? path.resolve(args.splice(jsonAt, 2)[1]) : null;
const only = args.length ? args : KINDS;
const unknown = only.filter((k) => !KINDS.includes(k));
if (unknown.length) { console.error(`unknown kind(s): ${unknown.join(', ')}. Kinds: ${KINDS.join(', ')}`); process.exit(2); }

const results = [];   // { section, kind, suite, name, test, status: pass|fail|skip|compiled, reason, ids? }
let section = null;   // the kind (above) being run
function record(kind, suite, name, status, reason = '', ids = null) {
  results.push({ section, kind, suite, name, test: `${suite} › ${name}`, status, reason: reason ? String(reason).trim() : '', ...(ids && ids.length ? { ids } : {}) });
}
// Like spawnSync, but the event loop keeps running, so the server in this
// process can answer the Python and Bash tests while they run.
function run(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, argv, opts);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve({ status: null, stdout, stderr: stderr + e.message }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
const listGen = (...p) => {
  const dir = path.join(GEN, ...p);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(js|py|sh)$/.test(f) && !f.startsWith('__')).sort().map((f) => path.join(dir, f)) : [];
};
const testNames = (iktFile) => [...fs.readFileSync(iktFile, 'utf8').matchAll(/^\s*test\s+"([^"]+)"/gm)].map((m) => m[1]);

// Run generated Node suites on IKT's runner. They register themselves when required.
async function runNodeSuites(kind, files, ctx) {
  fw.reset();
  for (const f of files) require(f);
  const res = await fw.runSuites(null, ctx);
  for (const t of res.tests) record(kind, t.suite, t.name, t.status, t.error || t.reason, t.ids);
  // A failing before hook fails the suite's tests without listing them: count it.
  for (const e of res.errors) if (e.test.startsWith('(')) record(kind, e.suite, e.test, 'fail', e.error);
}

// Run generated Python files through helpers/run_python.py, which prints JSON.
async function runPython(kind, mode, dirs, baseUrl) {
  const why = tools.missing('python3');
  if (why) return skipKind(kind, why);
  const r = await run('python3', [path.join(HERE, 'helpers', 'run_python.py'), mode, ...dirs], {
    env: {
      ...process.env,
      TODO_API_URL: baseUrl,
      PYTHONPATH: [path.join(HERE, 'helpers'), path.join(HERE, 'rules'), RUNTIME_PY].join(path.delimiter),
    },
  });
  if (r.status !== 0) { record(kind, 'python', '[runner]', 'fail', r.stderr || r.stdout); return; }
  for (const t of JSON.parse(r.stdout)) {
    record(kind, t.suite, t.name, t.status, t.reason, t.ids);
    const mark = { pass: 'ok  ', fail: 'FAIL', skip: 'skip' }[t.status];
    console.log(`  ${mark} ${t.suite} › ${t.name}${t.status === 'skip' ? ' — ' + t.reason : ''}`);
    if (t.status === 'fail') console.log('       ' + t.reason.trim().split('\n').slice(-3).join('\n       '));
  }
}

function skipKind(kind, why, suite = '*', names = ['(all)']) {
  console.log(`  SKIPPED: ${why}`);
  for (const n of names) record(kind, suite, n, 'skip', why);
}

const SECTIONS = {
  'unit-node': () => runNodeSuites('unit-node', listGen('node', 'units'), {}),

  'unit-python': () => runPython('unit-python', 'units', [path.join(GEN, 'python', 'units')], ''),

  native: async () => {
    const ikt = path.join(HERE, 'ikt', 'native', 'todo-rules.ikt');
    const names = testNames(ikt);
    // The method names the generators give a test: Swift test_<words>, Kotlin <words> in lower case.
    const words = (n) => n.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const method = (n) => 'test_' + words(n);
    const ktMethod = (n) => words(n).toLowerCase();
    // Kotlin: there is no Gradle project here, so the JUnit file is only compiled by IKT.
    // "compiled" means the generated file holds a test function for that test.
    const kt = path.join(GEN, 'kotlin', 'TodoRulesGeneratedTest.kt');
    const ktText = fs.existsSync(kt) ? fs.readFileSync(kt, 'utf8') : '';
    for (const n of names) {
      const ok = ktText.includes(`@Test fun ${ktMethod(n)}()`);
      record('native-kotlin', 'TodoRules', n, ok ? 'compiled' : 'fail', ok ? 'generated/kotlin/TodoRulesGeneratedTest.kt' : `no @Test fun ${ktMethod(n)}() in ${kt}`);
    }
    console.log('  Kotlin: generated/kotlin/TodoRulesGeneratedTest.kt compiled by IKT (run it in a Gradle project: see README)');
    const why = tools.missing('swift');
    if (why) return skipKind('native-swift', `Swift: ${why}`, 'TodoRules', names);
    console.log('  Swift: swift test in generated/swift/TodoKit (the first build takes a while)…');
    const r = await run('swift', ['test'], { cwd: path.join(GEN, 'swift', 'TodoKit') });
    const out = r.stdout + r.stderr;
    const seen = {};
    // macOS: Test Case '-[TodoKitTests.TodoRulesGeneratedTests test_x]' passed
    // Linux: Test Case 'TodoRulesGeneratedTests.test_x' passed
    for (const m of out.matchAll(/Test Case '(?:-\[\S+ (test_\w+)\]|[\w.]+\.(test_\w+))' (passed|failed)/g)) seen[m[1] || m[2]] = m[3];
    for (const n of names) {
      const status = seen[method(n)] === 'passed' ? 'pass' : 'fail';
      record('native-swift', 'TodoRules', n, status, status === 'fail' ? (seen[method(n)] ? 'XCTest failed' : out.slice(-1500)) : '');
      console.log(`  ${status === 'pass' ? 'ok  ' : 'FAIL'} TodoRules (Swift) › ${n}`);
    }
  },

  'api-node': (baseUrl) => runNodeSuites('api-node', listGen('node', 'api'), { client: createClient(baseUrl, actions) }),

  'api-python': (baseUrl) => runPython('api-python', 'api', [path.join(GEN, 'python', 'api')], baseUrl),

  'api-bash': async (baseUrl) => {
    const why = tools.missing('bash,curl,jq');
    if (why) return skipKind('api-bash', why);
    for (const script of listGen('bash', 'api')) {
      const suite = path.basename(script, '.sh');
      const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-todo-bash-')), 'results.tsv');
      const r = await run('bash', ['-c', `source "${path.join(HERE, 'helpers', 'ikt-bash.sh')}" && source "${script}" && ikt_summary`], {
        env: { ...process.env, API_URL: baseUrl, IKT_SUITE: suite, IKT_RESULTS_FILE: out },
      });
      process.stdout.write(r.stdout + r.stderr);
      const lines = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean) : [];
      for (const l of lines) { const [status, name, detail] = l.split('\t'); record('api-bash', suite, name, status, detail); }
      if (!lines.length) record('api-bash', suite, '[runner]', 'fail', r.stdout + r.stderr);
    }
  },

  scenario: async (baseUrl) => {
    console.log('  [Node]');
    await runNodeSuites('scenario-node', listGen('node', 'scenarios'), { client: createClient(baseUrl, actions) });
    console.log('\n  [Python]');
    await runPython('scenario-python', 'api', [path.join(GEN, 'python', 'scenarios')], baseUrl);
  },

  ui: async (baseUrl) => {
    const files = listGen('node', 'ui');
    const scenarios = files.map((f) => require(f));
    const why = tools.missing('playwright');
    if (why) return skipKind('ui', why);
    const made = createDriver({ driver: 'playwright', baseUrl, resolveFrom: process.env.IKT_WEB_DRIVER_FROM || HERE, executablePath: process.env.IKT_WEB_DRIVER_CHROMIUM || undefined, timeout: 5000 });
    if (made.driver === MISSING) return skipKind('ui', 'Playwright could not be loaded');
    const driver = made.driver;
    await driver.launch();
    // The harness: what a compiled UI scenario expects beyond the driver's own verbs.
    // `use profile` calls browser.applyProfile; `assert` is a free name in the scenario.
    const browser = new Proxy(driver, {
      get: (t, k) => (k === 'applyProfile' ? (p) => t.setViewport(p.viewport)
        : typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
    });
    globalThis.assert = fw.assert;
    for (const s of scenarios) {
      try {
        await driver.clearConsole();
        await s.run({ browser, output: { addLog: console.log }, config: { platform: 'web', param: (_k, d) => d } });
        record('ui', s.name, s.name, 'pass');
        console.log(`  ok   browser › ${s.name}`);
      } catch (e) {
        record('ui', s.name, s.name, 'fail', e.message);
        console.log(`  FAIL browser › ${s.name}\n       ${e.message.split('\n')[0]}`);
      }
    }
    await driver.close();
  },
};

(async () => {
  if (!fs.existsSync(GEN)) { console.error('Nothing generated yet: run `node generate.js` first.'); process.exit(2); }
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(`to-do server on ${baseUrl}`);

  for (const kind of KINDS.filter((k) => only.includes(k))) {
    console.log(`\n━━ ${kind} ${'━'.repeat(Math.max(0, 60 - kind.length))}`);
    section = kind;
    try {
      await SECTIONS[kind](baseUrl);
    } catch (e) {
      console.log(`  FAIL: ${e.stack || e.message}`);
      record(kind, kind, '[runner]', 'fail', e.message);
    }
  }
  server.close();

  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n${'━'.repeat(64)}`);
  for (const kind of KINDS.filter((k) => only.includes(k))) {
    const mine = results.filter((r) => r.section === kind);
    const c = (s) => mine.filter((r) => r.status === s).length;
    console.log(`  ${kind.padEnd(12)} ${c('pass')} passed, ${c('fail')} failed, ${c('skip')} skipped${c('compiled') ? `, ${c('compiled')} compile-only` : ''}`);
  }
  console.log(`\n${count('fail') ? '✗ FAILED' : '✓ PASSED'}: ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped, ${count('compiled')} compile-only`);
  if (jsonFile) fs.writeFileSync(jsonFile, JSON.stringify({ results }, null, 2) + '\n');
  process.exit(count('fail') ? 1 : 0);
})();
