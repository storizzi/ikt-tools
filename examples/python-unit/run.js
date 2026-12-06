// Run the generated tests on IKT's Python runner. The same thing from a shell:
//   PYTHONPATH=src:helpers python3 node_modules/ikt-tools/runtime/python/ikt_unit.py generated/
const path = require('path');
const { spawnSync } = require('child_process');

const runner = path.join(path.dirname(require.resolve('ikt-tools')), '..', 'runtime', 'python', 'ikt_unit.py');
const r = spawnSync('python3', [runner, path.join(__dirname, 'generated')], {
  stdio: 'inherit',
  env: { ...process.env, PYTHONPATH: ['src', 'helpers'].map((d) => path.join(__dirname, d)).join(path.delimiter) },
});
process.exit(r.status === null ? 1 : r.status);
