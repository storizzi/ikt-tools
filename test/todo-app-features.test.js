'use strict';
// examples/todo-app is how IKT checks each of its features works, not only a demo.
// This compiles it (generate.js), runs it (run.js --json) and checks every entry of
// examples/todo-app/features.json against the results:
//   - the named test is in the results (or its whole kind was skipped for a missing tool);
//   - "always": it passed (or was skipped, when the feature has expect: "skip");
//   - "if-tool:<tools>": as "always" when the tools are there, reported skipped when not;
//   - "compile-only": it compiled;
//   - and no test of any kind failed.
// It ends with a coverage line: features checked, skipped for a missing tool, not covered.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const APP = path.join(__dirname, '..', 'examples', 'todo-app');
const tools = require(path.join(APP, 'helpers', 'tools.js'));
const registry = JSON.parse(fs.readFileSync(path.join(APP, 'features.json'), 'utf8'));
const problems = [];
const problem = (msg) => problems.push(msg);

// --- the registry itself ------------------------------------------------------
if (registry.version !== 1) problem(`features.json: version is ${registry.version}, expected 1`);
const ids = new Set();
for (const f of registry.features) {
  const where = `feature ${f.featureId || '(no featureId)'}`;
  for (const key of ['featureId', 'shortName', 'description', 'categories', 'parentIds', 'kind', 'source', 'test', 'runs']) {
    if (f[key] === undefined) problem(`${where}: no ${key}`);
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.featureId || '')) problem(`${where}: featureId is not kebab-case`);
  if (ids.has(f.featureId)) problem(`${where}: featureId used twice`);
  ids.add(f.featureId);
  if (!Array.isArray(f.categories) || !f.categories.length) problem(`${where}: categories must be a non-empty list`);
  if (!/^(always|compile-only|if-tool:[a-z0-9]+(,[a-z0-9]+)*)$/.test(f.runs || '')) problem(`${where}: runs "${f.runs}" is not always | if-tool:<tool> | compile-only`);
  if (f.expect !== undefined && f.expect !== 'skip') problem(`${where}: expect must be "skip" when given`);
  if (f.source && !fs.existsSync(path.join(APP, f.source))) problem(`${where}: source ${f.source} does not exist`);
}
for (const f of registry.features) {
  for (const p of f.parentIds || []) if (!ids.has(p)) problem(`feature ${f.featureId}: parent ${p} is not a feature`);
}
for (const n of registry.notCovered || []) {
  if (!n.id || !n.why) problem(`notCovered entry ${JSON.stringify(n)}: needs id and why`);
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

// --- each feature against the results -------------------------------------------
let checked = 0;
let toolSkipped = 0;
for (const f of registry.features) {
  const where = `feature ${f.featureId} (${f.kind}: ${f.test})`;
  const row = results.find((r) => r.kind === f.kind && r.test === f.test);
  const kindSkip = results.find((r) => r.kind === f.kind && r.suite === '*' && r.status === 'skip');
  const tool = f.runs.startsWith('if-tool:') ? f.runs.slice('if-tool:'.length) : null;
  const absent = tool ? tools.missing(tool) : null;
  const want = f.expect === 'skip' ? 'skip' : 'pass';

  if (f.runs === 'compile-only') {
    if (!row) problem(`${where}: not in the results`);
    else if (row.status !== 'compiled') problem(`${where}: expected "compiled", got ${row.status}${row.reason ? ` (${row.reason})` : ''}`);
    else checked++;
    continue;
  }
  if (absent) {
    // The tool is missing here: the feature must be reported skipped, never passed or failed.
    const status = row ? row.status : kindSkip ? 'skip' : null;
    if (!status) problem(`${where}: not in the results (${tool} is missing, so it should be reported skipped)`);
    else if (status !== 'skip') problem(`${where}: ${tool} is missing (${absent}) but the test was ${status}, not skipped`);
    else toolSkipped++;
    continue;
  }
  if (!row) {
    problem(kindSkip ? `${where}: its kind was skipped (${kindSkip.reason}) though ${tool ? `${tool} is there` : 'it should always run'}` : `${where}: not in the results`);
    continue;
  }
  if (row.status !== want) {
    problem(`${where}: expected ${want}, got ${row.status}${row.reason ? ` (${String(row.reason).split('\n')[0]})` : ''}`);
    continue;
  }
  checked++;
}

console.log(`  features: ${checked} checked, ${toolSkipped} skipped because a tool is missing, ${(registry.notCovered || []).length} not covered (see features.json)`);
if (problems.length) {
  console.error(`  ✗ examples/todo-app features:\n${problems.map((p) => `    - ${p}`).join('\n')}`);
  if (failed.length || run.status) console.error(`\n--- run.js output ---\n${run.stdout}${run.stderr}`);
  process.exit(1);
}
console.log('  ✓ examples/todo-app: every feature in features.json checked');
