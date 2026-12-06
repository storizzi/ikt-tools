'use strict';
// The README's quick-start examples (examples/*) must keep working: each one is
// compiled from its .ikt source and run, exactly as a new project would.
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', 'examples');
let failures = 0;

const havePython = !spawnSync('python3', ['--version']).error;
const names = ['unit-suite', 'api-suite', 'python-unit'].filter((n) => {
  if (n === 'python-unit' && !havePython) { console.log('  - examples/python-unit: python3 not on PATH, skipped'); return false; }
  return true;
});

for (const name of names) {
  const dir = path.join(ROOT, name);
  for (const script of ['generate.js', 'run.js']) {
    const r = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
    if (r.status === 0) {
      console.log(`  ✓ examples/${name}: node ${script}`);
    } else {
      console.error(`  ✗ examples/${name}: node ${script} exited ${r.status}\n${r.stdout}${r.stderr}`);
      failures++;
      break;
    }
  }
}

// examples/todo-app: generated and run by test/todo-app-features.test.js, which
// also checks every feature listed in its features.json.
if (!havePython) {
  console.log('  - examples/todo-app: python3 not on PATH, skipped');
} else {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'todo-app-features.test.js')], { stdio: 'inherit' });
  if (r.status !== 0) failures++;
}

if (failures) { console.error(`FAILED: ${failures} example(s)`); process.exit(1); }
