// Compile every .ikt file in ikt/ into generated/<language>/<kind>/.
//
//   node generate.js
//
// One compile job per output file. Each job says which compiler function and
// which options turn the .ikt into that language; tools/compile does the
// looping, error reporting and writing. Read the files in generated/ next to
// their .ikt sources to see what IKT made of each line.
const fs = require('fs');
const path = require('path');
const ikt = require('ikt-tools');
const { discoverIktFiles, runCompileJobs, writeGenerated } = require('ikt-tools/tools/compile');

const HERE = __dirname;
const IKT = path.join(HERE, 'ikt');
const OUT = path.join(HERE, 'generated');
const actions = require('./actions.json');
const at = (...p) => path.join(OUT, ...p);
const files = (dir) => discoverIktFiles(path.join(IKT, dir));
const snake = (id) => id.replace(/-/g, '_');

// --- The "helpers" the generated code imports --------------------------------
// Generated suites load `../helpers/test-framework` (Node) and
// `helpers.test_framework` (Python) next to their own folder. Both are one-line
// re-exports of IKT's runners, so they are written here rather than kept by hand.
const runtimePy = path.join(path.dirname(require.resolve('ikt-tools')), '..', 'runtime', 'python');
writeGenerated(at('node', 'helpers', 'test-framework.js'),
  "module.exports = require('ikt-tools/runtime/node');");
writeGenerated(at('python', 'helpers', '__init__.py'), '');
writeGenerated(at('python', 'helpers', 'test_framework.py'),
  `import sys\nsys.path.insert(0, ${JSON.stringify(runtimePy)})\nfrom ikt_api import *  # noqa: F401,F403`);
writeGenerated(at('python', 'steps', '__init__.py'), '');

const jobs = [];

// --- 1. Units: one source, Node AND Python -----------------------------------
// `require rules from "../../rules/todo_rules"` is written relative to the .ikt;
// rewriteRequirePath points it at the real file from the generated one.
const fromUnits = (lang, ext) => (p) => (p.startsWith('.') ? path.relative(at(lang, 'units'), path.resolve(IKT, 'units', p)) + ext : p);
for (const f of files('units')) {
  const pythonOnly = f.id.startsWith('python-');
  if (!pythonOnly) {
    jobs.push({
      label: `units/${f.id} → node`,
      out: at('node', 'units', f.id + '.test.js'),
      // runtime: 'shared' = IKT's own runner (patch() and skip() need it; jest can't).
      run: () => ikt.compileUnit(f.source, { lang: 'node', runtime: 'shared', displayName: f.id, rewriteRequirePath: fromUnits('node', '.js') }),
    });
  }
  jobs.push({
    label: `units/${f.id} → python`,
    out: at('python', 'units', snake(f.id) + '.py'),
    run: () => ikt.compileUnit(f.source, { lang: 'python', displayName: f.id, rewriteRequirePath: fromUnits('python', '.py') }),
  });
}

// --- 2. Native units: Swift (XCTest) and Kotlin (JUnit) ----------------------
for (const f of files('native')) {
  jobs.push({
    label: `native/${f.id} → swift`,
    // A small Swift package around it, so `swift test` can run it without an Xcode project.
    out: at('swift', 'TodoKit', 'Tests', 'TodoKitTests', 'TodoRulesGeneratedTests.swift'),
    run: () => ikt.compile(f.source, { lang: 'swift', module: 'TodoKit', sourceName: `ikt/native/${f.id}.ikt` }),
  });
  jobs.push({
    label: `native/${f.id} → kotlin`,
    out: at('kotlin', 'TodoRulesGeneratedTest.kt'),
    run: () => ikt.compile(f.source, { lang: 'kotlin', package: 'com.example.todo.generated', sourceName: `ikt/native/${f.id}.ikt` }),
  });
}
writeGenerated(at('swift', 'TodoKit', 'Package.swift'), [
  '// swift-tools-version:5.7',
  '// Written by generate.js: TodoRules.swift as a library, the generated XCTest file as its tests.',
  'import PackageDescription',
  'let package = Package(name: "TodoKit", targets: [',
  '  .target(name: "TodoKit"),',
  '  .testTarget(name: "TodoKitTests", dependencies: ["TodoKit"]),',
  '])',
].join('\n'));
writeGenerated(at('swift', 'TodoKit', 'Sources', 'TodoKit', 'TodoRules.swift'),
  fs.readFileSync(path.join(HERE, 'native', 'TodoRules.swift'), 'utf8'));

// --- 3. API suites: Node, Python and (todos.ikt only) Bash --------------------
for (const f of files('api')) {
  const opts = { displayName: f.id, actions };
  jobs.push({ label: `api/${f.id} → node`, out: at('node', 'api', f.id + '.test.js'), run: () => ikt.compile(f.source, { lang: 'node', ...opts }) });
  jobs.push({ label: `api/${f.id} → python`, out: at('python', 'api', snake(f.id) + '.py'), run: () => ikt.compile(f.source, { lang: 'python', ...opts }) });
  if (f.id === 'todos') {   // tidying.ikt uses arrows and waitUntil, which Bash refuses
    jobs.push({ label: `api/${f.id} → bash`, out: at('bash', 'api', f.id + '.sh'), run: () => ikt.compile(f.source, { lang: 'bash', ...opts }) });
  }
}

// --- 4. Steps and scenarios: Node and Python ----------------------------------
const stepModules = files('steps').map((f) => ({
  varName: f.id.replace(/-(\w)/g, (_, c) => c.toUpperCase()),
  path: `../steps/${f.id}`,            // node: a require path from generated/node/scenarios
  module: `steps.${snake(f.id)}`,      // python: a module name under generated/python
}));
for (const f of files('steps')) {
  jobs.push({ label: `steps/${f.id} → node`, out: at('node', 'steps', f.id + '.js'), run: () => ikt.compileSteps(f.source, { lang: 'node' }) });
  jobs.push({ label: `steps/${f.id} → python`, out: at('python', 'steps', snake(f.id) + '.py'), run: () => ikt.compileSteps(f.source, { lang: 'python' }) });
}
for (const f of files('scenarios')) {
  const opts = { actions, stepModules, basePath: path.join(IKT, 'scenarios') };
  jobs.push({ label: `scenarios/${f.id} → node`, out: at('node', 'scenarios', f.id + '.test.js'), run: () => ikt.compileScenario(f.source, { lang: 'node', ...opts }) });
  jobs.push({ label: `scenarios/${f.id} → python`, out: at('python', 'scenarios', snake(f.id) + '.py'), run: () => ikt.compileScenario(f.source, { lang: 'python', ...opts }) });
}

// --- 5. Browser (@ui) scenarios: Node -----------------------------------------
for (const f of files('ui')) {
  jobs.push({ label: `ui/${f.id} → node`, out: at('node', 'ui', f.id + '.js'), run: () => ikt.compileScenario(f.source, { lang: 'node' }) });
}

process.exit(runCompileJobs(jobs, { relativeTo: HERE }) ? 1 : 0);
