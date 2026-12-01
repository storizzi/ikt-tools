const path = require('path');
const ikt = require('ikt-tools');
const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');

const SRC = path.join(__dirname, 'ikt');
const OUT = path.join(__dirname, 'generated');

const jobs = discoverIktFiles(SRC).map((f) => ({
  label: f.id,
  out: path.join(OUT, f.id + '.test.js'),
  run: () => ikt.compileUnit(f.source, { lang: 'node', runtime: 'shared', displayName: f.id }),
}));
process.exit(runCompileJobs(jobs, { relativeTo: __dirname }) ? 1 : 0);
