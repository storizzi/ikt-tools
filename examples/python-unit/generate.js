// Compile every ikt/*.ikt to generated/<name>.py.
const path = require('path');
const ikt = require('ikt-tools');
const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');

const jobs = discoverIktFiles(path.join(__dirname, 'ikt')).map((f) => ({
  label: f.id,
  out: path.join(__dirname, 'generated', f.id + '.py'),
  run: () => ikt.compileUnit(f.source, { lang: 'python', displayName: f.id }),
}));
process.exit(runCompileJobs(jobs, { relativeTo: __dirname }) ? 1 : 0);
