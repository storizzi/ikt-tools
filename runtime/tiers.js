'use strict';
/**
 * ikt-tools/runtime/tiers — the common "test-all" engine.
 *
 * A project declares its tiers in `ikt.project.js` (see runtime/inventory); this runs them:
 * selection by id or group, skip-on-missing-precondition, exit 2 from a tier = skip, required
 * tiers that must actually run, a summary, and an exit code. Around that it does what every
 * project needs and none should re-implement:
 *   - one DEVICE LEASE for the whole sweep (runtime/devices) — a simulator or emulator the run
 *     booted is shut down when the sweep ends, a tier with `autoBoot` gets one booted for it;
 *   - a RUN RECORD (runtime/runs) — `ikt ps` shows what is running, and every tier's duration
 *     (plus each test's, from `junit` reports) lands in the history for `ikt stats` / `ikt trend`;
 *   - registration of the project in the inventory.
 *
 * A tier:
 *   { id, label?, group?,
 *     skip?: () => reason | null,           // a precondition is missing → skipped, not failed
 *     run: (ctx) => exitCode | { status },  // 0 pass · 2 skip (the tier's own preflight) · else fail
 *     devices?: ['ios'|'android'],          // what it drives (for the lease); default none
 *     autoBoot?: 'ios' | 'android',         // boot one first if none is running (shut down at the end)
 *     bootTarget?: string,                  // ios: run on this simulator (name or UDID) only, booting it if needed
 *     junit?: ['glob', …] }                 // JUnit XML reports to read per-test timings from
 * Project-level: groups: { <group>: { before?(ctx), after?(ctx) } } run around a group's first /
 * last tier that actually runs; required: [tier ids] that must run for a green result
 * (env override: project.requireEnv or IKT_REQUIRE_TIERS; requireMatch 'exact' | 'substring').
 */
const fs = require('fs');
const path = require('path');
const { spawnSync, execSync } = require('child_process');
const devices = require('./devices');
const runs = require('./runs');
const junit = require('./junit');

// ── helpers handed to ikt.project.js ─────────────────────────────────────────

function sdk(rel, name) {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(process.env.HOME || '', 'Library/Android/sdk');
  const p = path.join(home, rel, name);
  return fs.existsSync(p) ? p : null;
}

function helpers(root) {
  const ok = (cmd) => { try { execSync(cmd, { stdio: 'ignore' }); return true; } catch { return false; } };
  const out = (cmd) => { try { return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const adb = () => sdk('platform-tools', 'adb') || (ok('command -v adb') ? 'adb' : null);
  const h = {
    root,
    /** Run a node script (path relative to the repo root) as the tier. */
    node: (rel, env = {}, args = []) => () =>
      spawnSync(process.execPath, [rel, ...args], { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }),
    /** Run any command as the tier; `cwd` is relative to the repo root. */
    cmd: (command, args = [], opts = {}) => () =>
      spawnSync(command, args, { stdio: 'inherit', ...opts, cwd: path.resolve(root, opts.cwd || '.'), env: { ...process.env, ...(opts.env || {}) } }),
    /** Several runs as one tier; it fails if any does. */
    all: (...fns) => (ctx) => {
      let worst = 0;
      for (const f of fns) { const c = statusOf(f(ctx)); if (c !== 0 && worst !== 1) worst = c === 2 ? (worst || 2) : 1; }
      return worst;
    },
    exists: (rel) => fs.existsSync(path.resolve(root, rel)),
    ok, out,
    xcode: () => ok('xcrun --version'),
    bootedSimulator: () => (out('xcrun simctl list devices booted').match(/\(([0-9A-F-]{36})\) \(Booted\)/i) || [])[1] || null,
    simAppInstalled: (bundleId) => ok(`xcrun simctl get_app_container booted ${bundleId}`),
    adb,
    androidDevice: () => { const b = adb(); return b ? out(`"${b}" devices`).split('\n').slice(1).some((l) => /\sdevice$/.test(l.trim())) : false; },
    androidEmulator: () => { const b = adb(); return b ? out(`"${b}" devices`).split('\n').slice(1).some((l) => /^emulator-\S+\s+device$/.test(l.trim())) : false; },
    jbr: '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
  };
  return h;
}

function statusOf(res) {
  if (typeof res === 'number') return res;
  if (res && typeof res.status === 'number') return res.status;
  if (res && res.error) return 1;
  if (res && res.signal) return 1;
  return res == null ? 0 : 1;
}

// ── the engine ──────────────────────────────────────────────────────────────

/**
 * Run a project's tiers. `config` is a loaded project (runtime/inventory.loadProject), `only` the
 * tier ids / group names asked for (all when empty). Returns { code, results }.
 */
function runTiers(config, { only = [], log = console.log, register = true } = {}) {
  const { tiers } = config;
  const known = new Set([...tiers.map((t) => t.id), ...tiers.map((t) => t.group).filter(Boolean)]);
  const unknown = only.filter((id) => !known.has(id));
  if (unknown.length) {
    log(`✗ Unknown tier(s): ${unknown.join(', ')}`);
    log(`  valid tiers: ${tiers.map((t) => t.id).join(', ')}`);
    return { code: 1, results: [] };
  }
  const selected = tiers.filter((t) => !only.length || only.includes(t.id) || (t.group && only.includes(t.group)));

  if (register) { try { require('./inventory').register(config.root, { config }); } catch { /* inventory is a convenience */ } }

  const platforms = [...new Set(selected.flatMap((t) => [...(t.devices || []), ...(t.autoBoot ? [t.autoBoot] : [])]))];
  const lease = platforms.length ? devices.acquire({ platforms, label: `${config.name} tiers`, log }) : null;
  const run = runs.startRun({ project: config.name, kind: 'tiers', name: 'tiers', root: config.root, items: selected.map((t) => t.id) });
  const history = runs.readHistory({ project: config.name });
  const ctx = { root: config.root, project: config.name, env: process.env, log };

  const results = [];
  const groupsDone = new Set();
  const groupsStarted = new Set();
  const groupHooks = config.groups || {};
  const lastOfGroup = (g) => selected.filter((t) => t.group === g).slice(-1)[0];

  try {
    for (const t of selected) {
      log(`\n=== ${t.label || t.id} (${t.id}) ===`);
      const typical = runs.typical(config.name, 'tiers', t.id, history);
      let why = null;
      try { why = t.skip ? t.skip(ctx) : null; } catch (e) { why = `precondition check failed: ${e.message}`; }
      if (!why && t.autoBoot) {
        // With a bootTarget the tier runs on that device only: another booted simulator (one a
        // different session is using) doesn't count, so the target is booted beside it.
        const running = t.autoBoot === 'ios'
          ? (t.bootTarget ? devices.realSystem.listIos().includes(devices.realSystem.pickIos(t.bootTarget))
            : helpers(config.root).bootedSimulator())
          : helpers(config.root).androidEmulator();
        if (!running) {
          try { devices.boot(t.autoBoot, t.bootTarget, { log }); } catch (e) { why = `could not boot a ${t.autoBoot} device: ${e.message}`; }
        }
      }
      if (why) {
        log(`  ⚠ SKIPPED — ${why}`);
        run.begin(t.id); run.end(t.id, 'skip', { why });
        results.push({ id: t.id, status: 'skip', why });
      } else {
        if (t.group && !groupsStarted.has(t.group)) {
          groupsStarted.add(t.group);
          if (groupHooks[t.group] && groupHooks[t.group].before) groupHooks[t.group].before(ctx);
        }
        if (typical != null) log(`  (typically ${runs.fmtMs(typical)})`);
        run.begin(t.id);
        const started = Date.now();
        let code;
        try { code = statusOf(t.run(ctx)); } catch (e) { log(`  ✗ ${e.message}`); code = 1; }
        const status = code === 0 ? 'pass' : code === 2 ? 'skip' : 'fail';
        const extra = {};
        if (status === 'skip') extra.why = 'preconditions not met';
        if (t.junit) { const tests = junit.collect(config.root, t.junit, started); if (tests.length) extra.tests = tests; }
        run.end(t.id, status, extra);
        results.push({ id: t.id, status, why: extra.why, durationMs: Date.now() - started });
      }
      if (t.group && groupsStarted.has(t.group) && !groupsDone.has(t.group) && lastOfGroup(t.group) === t) {
        groupsDone.add(t.group);
        if (groupHooks[t.group] && groupHooks[t.group].after) { try { groupHooks[t.group].after(ctx); } catch (e) { log(`  ⚠ ${t.group} teardown: ${e.message}`); } }
      }
    }
  } finally {
    // A group whose tiers threw past their last one still gets its teardown.
    for (const g of groupsStarted) {
      if (!groupsDone.has(g) && groupHooks[g] && groupHooks[g].after) { try { groupHooks[g].after(ctx); } catch { /* best-effort */ } }
    }
    if (lease) lease.release();
  }

  log('\n──────── test-all summary ────────');
  const width = Math.max(14, ...results.map((r) => r.id.length));
  for (const r of results) {
    const mark = r.status === 'pass' ? '✓' : r.status === 'skip' ? '–' : '✗';
    log(`  ${mark} ${r.id.padEnd(width)} ${r.status}${r.why ? ` (${r.why})` : ''}${r.durationMs != null ? `  ${runs.fmtMs(r.durationMs)}` : ''}`);
  }
  const failed = results.filter((r) => r.status === 'fail');
  const skipped = results.filter((r) => r.status === 'skip');
  const ran = results.filter((r) => r.status === 'pass');

  // A tier that skips is not a tier that passes: required tiers must have RUN.
  const envName = config.requireEnv || 'IKT_REQUIRE_TIERS';
  const fromEnv = process.env[envName] ?? process.env.IKT_REQUIRE_TIERS;
  const required = (fromEnv ?? (config.required || []).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const substring = config.requireMatch === 'substring';
  const missing = [];
  for (const want of required) {
    const matched = tiers.filter((t) => (substring ? t.id.includes(want) || (t.label || '').includes(want) : t.id === want));
    if (!matched.length) { missing.push(`${want} — no such tier`); continue; }
    for (const t of matched) {
      if (!selected.includes(t)) continue;   // not asked for in this run
      if (!ran.some((r) => r.id === t.id) && !failed.some((r) => r.id === t.id)) missing.push(`${t.id} — required but skipped`);
    }
  }

  let code = 0;
  if (failed.length) { log(`\n✗ ${failed.length} tier(s) FAILED`); code = 1; }
  if (missing.length) {
    log(`\n✗ required tier(s) did not run:\n  ${missing.join('\n  ')}\n  (set ${envName}= to change which tiers must run)`);
    code = 1;
  }
  if (!code) log(`\n✓ ${ran.length} tier(s) passed${skipped.length ? `, ⚠ ${skipped.length} skipped: ${skipped.map((r) => r.id).join(', ')}` : ''}`);
  run.finish(code === 0 ? 'pass' : 'fail', { devicesClosed: lease ? lease.closed : [] });
  return { code, results };
}

/** Entry point for a repo's own `test-all` script: run its ikt.project.js with argv tier names. */
function main(root, argv = process.argv.slice(2)) {
  const config = require('./inventory').loadProject(root);
  if (argv.includes('--list')) {
    const w = Math.max(20, ...config.tiers.map((t) => t.id.length + 2));
    for (const t of config.tiers) console.log(`  ${t.id.padEnd(w)} ${t.group ? `[${t.group}] ` : ''}${t.label || ''}`);
    process.exit(0);
  }
  const flags = argv.filter((a) => a.startsWith('-'));
  if (flags.length) { console.error(`✗ unknown flag(s): ${flags.join(' ')} (only --list)`); process.exit(1); }
  process.exit(runTiers(config, { only: argv }).code);
}

module.exports = { runTiers, main, helpers, statusOf };
