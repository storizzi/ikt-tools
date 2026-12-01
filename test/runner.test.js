'use strict';
// The common runner: tier engine, scene loop, run records, statistics/trends, JUnit timings,
// inventory — against a throwaway IKT_STATE_HOME and a scratch project.
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (label, cond, extra) => {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
};

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-home-'));
process.env.IKT_STATE_HOME = HOME;
delete process.env.IKT_DEVICE_STATE_DIR;
delete process.env.IKT_REQUIRE_TIERS;

const runs = require('../runtime/runs');
const junit = require('../runtime/junit');
const inventory = require('../runtime/inventory');
const { runTiers } = require('../runtime/tiers');
const { runScenes } = require('../runtime/scenes');

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-proj-'));
fs.mkdirSync(path.join(PROJ, 'reports'));
fs.writeFileSync(path.join(PROJ, 'ikt.project.js'), `
module.exports = (ikt) => ({
  name: 'scratch',
  description: 'test project',
  required: ['unit'],
  groups: { integ: { before: () => { global.__order.push('integ:before'); }, after: () => { global.__order.push('integ:after'); } } },
  tiers: [
    { id: 'unit', run: () => { global.__order.push('unit'); require('fs').writeFileSync(require('path').join(ikt.root, 'reports', 'TEST-a.xml'),
        '<testsuite><testcase classname="A" name="adds" time="0.250"/><testcase classname="A" name="breaks" time="1.5"><failure/></testcase></testsuite>'); return 0; },
      junit: ['reports/**/*.xml'] },
    { id: 'lint', run: () => { global.__order.push('lint'); return 2; } },
    { id: 'api', group: 'integ', run: () => { global.__order.push('api'); return 0; } },
    { id: 'ui', group: 'integ', skip: () => 'no browser', run: () => 0 },
    { id: 'flaky', run: () => { global.__order.push('flaky'); return 1; } },
  ],
});
`);
const quiet = () => {};

console.log('runner: JUnit parsing');
{
  const cases = junit.parseJunit('<testsuite><testcase classname="K" name="a &amp; b" time="0.1"/><testcase name="s" time="2"><skipped/></testcase></testsuite>');
  check('reads name, class and time', cases[0].id === 'K › a & b' && cases[0].durationMs === 100 && cases[0].status === 'pass');
  check('reads skipped', cases[1].status === 'skip' && cases[1].durationMs === 2000);
}

console.log('runner: tier engine');
let config;
{
  config = inventory.loadProject(PROJ);
  global.__order = [];
  const { code, results } = runTiers(config, { log: quiet });
  const by = Object.fromEntries(results.map((r) => [r.id, r.status]));
  check('runs every tier in order, group hooks around the group', global.__order.join(',') === 'unit,lint,integ:before,api,integ:after,flaky', global.__order.join(','));
  check('exit 2 is a skip, a skip() reason is a skip', by.lint === 'skip' && by.ui === 'skip');
  check('a failing tier fails the run', by.flaky === 'fail' && code === 1);
  check('the project registered itself', inventory.listProjects().some((p) => p.name === 'scratch' && p.root === PROJ));

  global.__order = [];
  const sel = runTiers(config, { only: ['integ'], log: quiet });
  check('selecting a group runs just its tiers', global.__order.join(',') === 'integ:before,api,integ:after' && sel.code === 0, global.__order.join(','));
  check('an unknown tier is refused', runTiers(config, { only: ['nope'], log: quiet }).code === 1);

  const noUnit = { ...config, tiers: config.tiers.map((t) => (t.id === 'unit' ? { ...t, skip: () => 'off' } : t)) };
  check('a required tier that skipped fails the run', runTiers(noUnit, { only: ['unit'], log: quiet }).code === 1);
  process.env.IKT_REQUIRE_TIERS = '';
  check('the requirement can be lifted by env', runTiers(noUnit, { only: ['unit'], log: quiet }).code === 0);
  delete process.env.IKT_REQUIRE_TIERS;
}

console.log('runner: history and test timings');
{
  const hist = runs.readHistory({ project: 'scratch' });
  check('every sweep recorded (a refused one is not a run)', hist.length === 4, `got ${hist.length}`);
  const unit = hist[0].items.find((i) => i.id === 'unit');
  check('per-test timings attached from the JUnit report', unit.tests && unit.tests.length === 2 && unit.tests[1].status === 'fail');
  check('nothing left in progress', runs.liveRuns().length === 0);
}

console.log('runner: statistics and trend');
{
  // Synthesize: 10 runs at ~1s, then 5 at ~2s → +100% trend.
  const history = [];
  for (let i = 0; i < 15; i++) {
    const ms = i < 10 ? 1000 + i : 2000 + i;
    history.push({ project: 'p', name: 'tiers', status: 'pass', durationMs: ms, endedAt: `2026-01-${String(i + 1).padStart(2, '0')}`,
      items: [{ id: 'slow', status: 'pass', durationMs: ms, tests: [{ id: 'T › t', status: 'pass', durationMs: ms / 10 }] }, { id: 'off', status: 'skip', durationMs: 0 }] });
  }
  const s = runs.stats({ history, tests: true });
  const slow = s.find((g) => g.item === 'slow');
  check('median and p90', slow.medianMs === 1007 && slow.p90Ms >= 2000, JSON.stringify(slow));
  check('trend compares recent with the runs before', slow.trendPct === 100, `trend ${slow.trendPct}`);
  check('skips counted apart, not timed', s.find((g) => g.item === 'off').skipped === 15 && s.find((g) => g.item === 'off').runs === 0);
  check('per-test lines with --tests', s.some((g) => g.item === 'slow › T › t' && g.trendPct === 100));
  check('a whole-run line', s.some((g) => g.item === '(whole run)' && g.runs === 15));
  check('typical() is the median', runs.typical('p', 'tiers', 'slow', history) === 1007);
  const few = runs.stats({ history: history.slice(0, 6) }).find((g) => g.item === 'slow');
  check('no trend from too few runs', few.trendPct === null);
}

console.log('runner: scene loop');
(async () => {
  const outDir = path.join(PROJ, 'out', 'x');
  const seen = [];
  const code = await runScenes({
    project: 'scratch', name: 'run-fake', exit: false, log: quiet, outDir,
    scenes: [{ name: 'one' }, { name: 'two' }, { name: 'three' }],
    runScene: async (scene) => {
      seen.push(scene.name);
      if (scene.name === 'two') return { failed: true, line: 'crashed', result: { running: false } };
      if (scene.name === 'three') throw new Error('driver gone');
      return { failed: false, result: { running: true } };
    },
    finally: () => seen.push('finally'),
    summary: { bundle: 'x.y' },
  });
  check('runs every scene, then finally', seen.join(',') === 'one,two,three,finally');
  check('a failed or throwing scene fails the run', code === 1);
  const res = JSON.parse(fs.readFileSync(path.join(outDir, 'results.json'), 'utf8'));
  check('results.json written with the summary fields', res.bundle === 'x.y' && res.scenes.length === 3 && res.crashed === 2);
  const h = runs.readHistory({ project: 'scratch' }).slice(-1)[0];
  check('scene durations recorded', h.name === 'run-fake' && h.items.map((i) => i.status).join(',') === 'pass,fail,fail');
  const sk = await runScenes({
    project: 'scratch', name: 'run-skippy', exit: false, log: quiet,
    scenes: [{ name: 'a' }, { name: 'b' }],
    runScene: async (scene) => (scene.name === 'a' ? { skipped: true, reason: 'unmeasured' } : { failed: false }),
  });
  const hs = runs.readHistory({ project: 'scratch' }).slice(-1)[0];
  check('a skipped scene is recorded as skip, the run still passes', sk === 0 && hs.items.map((i) => i.status).join(',') === 'skip,pass' && hs.items[0].why === 'unmeasured');
  const allSk = await runScenes({
    project: 'scratch', name: 'run-skippy', exit: false, log: quiet,
    scenes: [{ name: 'a' }], runScene: async () => ({ skipped: true }),
  });
  check('every scene skipped → exit 2, never green', allSk === 2 && runs.readHistory({ project: 'scratch' }).slice(-1)[0].status === 'skip');
  const skipped = await runScenes({ project: 'scratch', name: 'run-fake', exit: false, log: quiet, scenes: [{ name: 'a' }], preflight: () => 'no device', runScene: () => ({}) });
  check('a preflight reason is a skip (2)', skipped === 2);

  fs.rmSync(HOME, { recursive: true, force: true });
  fs.rmSync(PROJ, { recursive: true, force: true });
  if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nall runner checks passed');
})();
