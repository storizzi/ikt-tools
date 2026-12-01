const path = require('path');
const ikt = require('ikt-tools');
const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');
const actions = require('./actions');

const jobs = discoverIktFiles(path.join(__dirname, 'ikt')).map((f) => ({
  label: f.id,
  out: path.join(__dirname, 'generated', f.id + '.test.js'),
  run: () => ikt.compile(f.source, { lang: 'node', displayName: f.id, actions }),
}));
process.exit(runCompileJobs(jobs, { relativeTo: __dirname }) ? 1 : 0);
