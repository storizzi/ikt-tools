'use strict';
// The README's quick-start examples (examples/*) must keep working: each one is
// compiled from its .ikt source and run, exactly as a new project would.
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', 'examples');
let failures = 0;

for (const name of ['unit-suite', 'api-suite']) {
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

if (failures) { console.error(`FAILED: ${failures} example(s)`); process.exit(1); }
