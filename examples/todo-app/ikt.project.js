// What `ikt coverage` reads when it is run in this folder (or given it):
//
//   ikt coverage                          coverage of features.json and actions.json
//   ikt coverage --strength               …and what is only weakly checked
//   node run.js --json results.json && ikt coverage --results results.json
//                                         …with each entry's outcome in that run
//
// test/todo-app-features.test.js runs exactly this, with the results of run.js.
// There are no tiers: run.js runs every kind of test itself (see features.json,
// notCovered "project-tiers").
module.exports = {
  name: 'todo-app',
  tiers: [],
  coverage: {
    sources: ['ikt'],
    catalogs: ['features.json', 'actions.json'],
    strict: true,          // an orphan tag or a registry problem fails
    minCoverage: 100,      // every feature and action has a tagged test
    // The ratchet: what may be only weakly checked today (and why). A newly weak
    // entry fails, and so does one that has become strong until it is taken off
    // with `ikt coverage --write-baseline`.
    baseline: 'coverage-baseline.json',
    exemptions: 'coverage-exemptions.json',
  },
};
