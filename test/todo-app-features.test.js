'use strict';
// examples/todo-app is how IKT checks each of its features works, not only a demo.
// This compiles it (generate.js), runs it (run.js --json) and asks `ikt coverage`
// (with the app's ikt.project.js: features.json + actions.json, the [ids] on its
// tests, and the run's results) about every entry of features.json:
//   - coverage itself gates: no orphan tag, no registry problem, every feature and
//     action covered (a feature whose tagged test is removed, or loses its tag,
//     fails here), and the weak-check ratchet (coverage-baseline.json) holds;
//   - "always": its tagged test passed in its `kind` (or was skipped, when the
//     feature has expect: "skip");
//   - "if-tool:<tools>": as "always" when the tools are there, reported skipped when not;
//   - "compile-only": it compiled;
//   - and no test of any kind failed.
// The registry fields only this example uses (kind, runs, expect) are checked here;
// the rest (featureId, parentIds, notCovered) by ikt coverage.
// It ends with a coverage line: features checked, skipped for a missing tool, strong.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const APP = path.join(__dirname, '..', 'examples', 'todo-app');
const IKT = path.join(__dirname, '..', 'bin', 'ikt.js');
const tools = require(path.join(APP, 'helpers', 'tools.js'));
const registry = JSON.parse(fs.readFileSync(path.join(APP, 'features.json'), 'utf8'));
const problems = [];
const problem = (msg) => problems.push(msg);

// --- this example's own registry fields -----------------------------------------
const KINDS = ['unit-node', 'unit-python', 'native-swift', 'native-kotlin', 'api-node', 'api-python', 'api-bash', 'scenario-node', 'scenario-python', 'ui'];
if (registry.version !== 1) problem(`features.json: version is ${registry.version}, expected 1`);
for (const f of registry.features) {
  const where = `feature ${f.featureId || '(no featureId)'}`;
  for (const key of ['featureId', 'shortName', 'description', 'categories', 'parentIds', 'kind', 'runs']) {
    if (f[key] === undefined) problem(`${where}: no ${key}`);
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.featureId || '')) problem(`${where}: featureId is not kebab-case`);
  if (!Array.isArray(f.categories) || !f.categories.length) problem(`${where}: categories must be a non-empty list`);
  if (!KINDS.includes(f.kind)) problem(`${where}: kind "${f.kind}" is not one of run.js's kinds (${KINDS.join(', ')})`);
  if (!/^(always|compile-only|if-tool:[a-z0-9]+(,[a-z0-9]+)*)$/.test(f.runs || '')) problem(`${where}: runs "${f.runs}" is not always | if-tool:<tool> | compile-only`);
  if (f.expect !== undefined && f.expect !== 'skip') problem(`${where}: expect must be "skip" when given`);
}

// --- generate + run -----------------------------------------------------------
const gen = spawnSync(process.execPath, ['generate.js'], { cwd: APP, encoding: 'utf8' });
if (gen.status !== 0) {
  console.error(`  ✗ examples/todo-app: node generate.js exited ${gen.status}\n${gen.stdout}${gen.stderr}`);
  process.exit(1);
}
console.log('  ✓ examples/todo-app: node generate.js');

const jsonFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-todo-features-')), 'results.json');
const run = spawnSync(process.execPath, ['run.js', '--json', jsonFile], { cwd: APP, encoding: 'utf8', timeout: 10 * 60 * 1000 });
if (!fs.existsSync(jsonFile)) {
  console.error(`  ✗ examples/todo-app: node run.js wrote no results (exit ${run.status})\n${run.stdout}${run.stderr}`);
  process.exit(1);
}
const results = JSON.parse(fs.readFileSync(jsonFile, 'utf8')).results;
const failed = results.filter((r) => r.status === 'fail');
for (const r of failed) problem(`[${r.kind}] ${r.test} FAILED: ${String(r.reason).split('\n').slice(0, 3).join(' | ')}`);
if (run.status !== (failed.length ? 1 : 0)) problem(`run.js exited ${run.status} with ${failed.length} failure(s)`);
console.log(`  ${failed.length ? '✗' : '✓'} examples/todo-app: node run.js (${results.filter((r) => r.status === 'pass').length} passed, ${failed.length} failed, ${results.filter((r) => r.status === 'skip').length} skipped)`);

// --- ikt coverage, as a user would run it ------------------------------------------
// The project's coverage block (ikt.project.js) gates: --strict, minCoverage 100, the baseline.
const cov = spawnSync(process.execPath, [IKT, 'coverage', APP, '--results', jsonFile, '--json'], { cwd: APP, encoding: 'utf8' });
let report = null;
try { report = JSON.parse(cov.stdout); } catch { /* reported below */ }
if (!report) {
  console.error(`  ✗ examples/todo-app: ikt coverage gave no report (exit ${cov.status})\n${cov.stdout}${cov.stderr}`);
  process.exit(1);
}
for (const g of report.gate.failures) problem(`ikt coverage: ${g}`);
for (const p of report.problems) problem(`ikt coverage: ${p}`);
for (const p of (report.baseline || {}).problems || []) problem(`ikt coverage: ${p}`);
if (cov.status !== (report.gate.failures.length ? 1 : 0)) problem(`ikt coverage exited ${cov.status} with ${report.gate.failures.length} gate failure(s)`);
if (!report.results.used) problem(`ikt coverage did not use the run's results (${JSON.stringify(report.results.files)})`);

// --- each feature's outcome in its kind ------------------------------------------
const entry = new Map(report.entries.map((e) => [e.id, e]));
let checked = 0;
let toolSkipped = 0;
for (const f of registry.features) {
  const e = entry.get(f.featureId);
  const where = `feature ${f.featureId} (${f.kind})`;
  if (!e) { problem(`${where}: not in the coverage report`); continue; }
  if (e.status !== 'covered') { problem(`${where}: ${e.status} — tag the test that proves it with [${f.featureId}]`); continue; }
  const tool = f.runs.startsWith('if-tool:') ? f.runs.slice('if-tool:'.length) : null;
  const absent = tool ? tools.missing(tool) : null;
  // A kind run.js skipped whole (its tool missing) is one row: suite "*", no test names.
  const kindSkip = results.find((r) => r.kind === f.kind && r.suite === '*' && r.status === 'skip');
  const status = e.result === 'not-run' && kindSkip ? 'skip' : e.result;
  const tests = e.tests.map((t) => `${t.container} › ${t.name}`).join('; ');

  if (f.runs === 'compile-only') {
    if (status !== 'compiled') problem(`${where}: expected "compiled", got ${status} (${tests})`);
    else checked++;
    continue;
  }
  if (absent) {
    // The tool is missing here: the feature must be reported skipped, never passed or failed.
    if (status !== 'skip') problem(`${where}: ${tool} is missing (${absent}) but its test was ${status}, not skipped (${tests})`);
    else toolSkipped++;
    continue;
  }
  const want = f.expect === 'skip' ? 'skip' : 'pass';
  if (status !== want) {
    problem(kindSkip ? `${where}: its kind was skipped (${kindSkip.reason}) though ${tool ? `${tool} is there` : 'it should always run'}`
      : `${where}: expected ${want}, got ${status} (${tests})`);
    continue;
  }
  checked++;
}

const s = report.summary;
console.log(`  features: ${checked} checked, ${toolSkipped} skipped because a tool is missing, ${(registry.notCovered || []).length} not covered (see features.json)`);
console.log(`  ikt coverage: ${s.covered}/${s.entries} covered (${s.coveragePercent}%), ${s.strong} strong (${s.strongPercent}%), ${s.orphans} orphan tags`);
if (problems.length) {
  console.error(`  ✗ examples/todo-app features:\n${problems.map((p) => `    - ${p}`).join('\n')}`);
  if (failed.length || run.status) console.error(`\n--- run.js output ---\n${run.stdout}${run.stderr}`);
  process.exit(1);
}
console.log('  ✓ examples/todo-app: every feature in features.json checked');
