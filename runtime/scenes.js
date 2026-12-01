'use strict';
/**
 * ikt-tools/runtime/scenes — the common loop for scene / scenario runners
 * (iOS + Android crash walkthroughs, web @ui scenarios, compiled IKT scenarios).
 *
 * What differs per app is how ONE scene is driven and judged; that stays in the app's runner as
 * `runScene`. Everything around it is here, once:
 *   - preflight: a missing precondition is a SKIP (exit 2) with the reason, never a failure;
 *   - a DEVICE LEASE for the platforms driven (runtime/devices): exclusive by default, so two runs
 *     cannot tap one simulator, and whatever the run booted is shut down when it ends;
 *   - a RUN RECORD (runtime/runs): `ikt ps` shows the scene in progress, the history gets every
 *     scene's status + duration (for `ikt stats` / `ikt trend`);
 *   - an output directory with results.json, a summary line, and the exit code
 *     (0 all passed · 1 a scene failed · 2 skipped — the preflight said no, or every scene skipped).
 *
 * A scene's verdict is { failed, line, details, result } — or { skipped: true, reason } for a scene
 * that could not be judged (unmeasured, its precondition missing). A skip is recorded as a skip,
 * counted apart in the summary, and never as a pass: a run where EVERY scene skipped exits
 * `allSkippedExit` (default 2), so a run that measured nothing cannot report green.
 *
 *   const { runScenes } = require('ikt-tools/runtime/scenes');
 *   runScenes({
 *     project: 'my-app', name: 'run-ios', title: `iOS crash-walkthrough → ${BUNDLE}`,
 *     platforms: ['ios'], outDir,
 *     scenes: SCENES,                                   // [{ name, … }] or loadScenarios(dir, filters)
 *     preflight: () => (!sim.bootedUDID() ? 'no booted Simulator' : null),
 *     runScene: async (scene, ctx) => ({ failed, line, result }),   // line: one-line verdict
 *     finally: () => sim.terminate(),
 *     summary: { bundle: BUNDLE },                      // extra fields for results.json
 *   });
 */
const fs = require('fs');
const path = require('path');
const devices = require('./devices');
const runs = require('./runs');

/** Compiled scenario modules in `dir` (sorted), narrowed by name substrings when given. */
function loadScenarios(dir, filters = []) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort(); } catch { /* none */ }
  if (filters.length) files = files.filter((f) => filters.some((o) => f.includes(o)));
  return files.map((file) => {
    const mod = require(path.join(dir, file));
    return { name: mod.name || file.replace(/\.js$/, ''), file, module: mod };
  });
}

/**
 * Run the scenes. Resolves to the exit code; with `exit: true` (default) also exits the process.
 */
async function runScenes(opts) {
  const {
    project, name, title, scenes, platforms = [], exclusive = true, outDir,
    preflight, runScene, summary = {}, log = console.log, exit = true, allSkippedExit = 2,
  } = opts;
  const done = (code) => { if (exit) process.exit(code); return code; };

  if (title) log(title);
  if (preflight) {
    let why = null;
    try { why = await preflight(); } catch (e) { why = `preflight failed: ${e.message}`; }
    if (why) { console.error(`⚠ SKIPPED — ${why}`); return done(2); }
  }
  if (!scenes.length) { console.error('✗ no scenes to run'); return done(1); }

  let lease = null;
  if (platforms.length) {
    try {
      lease = devices.acquire({ platforms, exclusive, label: `${project} ${name}`, log });
    } catch (e) {
      if (e instanceof devices.DeviceBusyError) {
        console.error(`✗ ${e.message}\n  Two runs on one device interleave taps and both fail. Wait for it, or run on another device.`);
        return done(1);
      }
      throw e;
    }
  }
  const run = runs.startRun({ project, kind: 'scenes', name, root: opts.root, items: scenes.map((s) => s.name) });
  const history = runs.readHistory({ project });
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  let failedCount = 0;
  let skippedCount = 0;
  try {
    for (const scene of scenes) {
      const typical = runs.typical(project, name, scene.name, history);
      log(`  ▶ ${scene.name}${typical != null ? `  (typically ${runs.fmtMs(typical)})` : ''}`);
      run.begin(scene.name);
      let verdict;
      try {
        verdict = (await runScene(scene, { outDir, log })) || {};
      } catch (e) {
        verdict = { failed: true, line: `harness error: ${e.message}`, result: { error: String(e.message || e) } };
      }
      const skipped = Boolean(verdict.skipped) && !verdict.failed;
      const failed = Boolean(verdict.failed);
      if (failed) failedCount++;
      if (skipped) skippedCount++;
      run.end(scene.name, failed ? 'fail' : skipped ? 'skip' : 'pass', skipped && verdict.reason ? { why: verdict.reason } : {});
      results.push({ scene: scene.name, ...(skipped ? { skipped: true, reason: verdict.reason } : {}), ...(verdict.result || {}) });
      log(`      ${failed ? '✗' : skipped ? '–' : '✓'} ${verdict.line || (failed ? 'failed' : skipped ? `skipped${verdict.reason ? ` — ${verdict.reason}` : ''}` : 'ok')}`);
      for (const l of verdict.details || []) log(`         ${l}`);
    }
  } finally {
    if (opts.finally) { try { await opts.finally(); } catch { /* best-effort */ } }
    if (outDir) {
      try {
        fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({
          ...summary, when: path.basename(outDir), scenes: results, crashed: failedCount, failed: failedCount, skipped: skippedCount,
        }, null, 2));
      } catch { /* best-effort */ }
    }
    if (lease) lease.release();
  }

  const passedCount = scenes.length - failedCount - skippedCount;
  const allSkipped = failedCount === 0 && passedCount === 0;
  const counts = `${passedCount} passed${skippedCount ? `, ${skippedCount} skipped` : ''}${failedCount ? `, ${failedCount} failed` : ''}`;
  const where = outDir ? ` · artifacts in ${path.relative(process.cwd(), outDir)}` : '';
  log('');
  log(`${failedCount ? `✗ FAILED (${failedCount} scene(s) failed)` : allSkipped ? '⚠ SKIPPED (every scene skipped — nothing was measured)' : '✓ PASSED'} — ${counts}${where}`);
  run.finish(failedCount ? 'fail' : allSkipped ? 'skip' : 'pass', { devicesClosed: lease ? lease.closed : [] });
  return done(failedCount ? 1 : allSkipped ? allSkippedExit : 0);
}

/** A timestamped output directory under `base` (prefix e.g. 'ios-'). */
function stampDir(base, prefix = '') {
  return path.join(base, `${prefix}${new Date().toISOString().replace(/[:.]/g, '-')}`);
}

module.exports = { runScenes, loadScenarios, stampDir };
