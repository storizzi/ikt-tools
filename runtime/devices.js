'use strict';
/**
 * ikt-tools/runtime/devices — close the simulators and emulators a test run started.
 *
 * Every runner that drives an iOS simulator or Android emulator takes a LEASE for the length of
 * its suite. When the lease is released (the suite ends — normally, by process.exit, or by a
 * signal), every device that came up during the run is shut down, unless another live run still
 * holds a lease on that platform; the last run out closes it.
 *
 * What gets shut down is decided by a shared registry, not by guesswork:
 *   - a device that booted while a lease was held (the runner, xcodebuild or a driver booted it)
 *     is recorded as ikt-booted;
 *   - so is one booted through `boot()` / `ikt-devices boot` (how an agent or a person should
 *     bring one up for a run);
 *   - a device that was already running when the lease was taken, and was not booted through ikt,
 *     was started by someone by hand, and is left alone.
 * Physical phones are never touched — only `emulator-*` serials and simulator UDIDs are listed.
 *
 * Also cleaned up: `idb_companion` processes (runtime/touch's idb backend) whose simulator is no
 * longer booted — they outlive their simulator by days otherwise.
 *
 * Opt out for one run with IKT_KEEP_DEVICES=1 (nothing is shut down or recorded).
 * State lives in $IKT_DEVICE_STATE_DIR (default <ikt home>/devices): `leases/*.json`, `booted.json`.
 *
 * EXCLUSIVE leases: a runner that drives the device's screen (taps, gestures) passes
 * `exclusive: true`; acquire() then throws a DeviceBusyError when another live run holds an
 * exclusive lease on the same platform — two runs on one simulator interleave taps and both fail
 * with nonsense. Shared (default) leases only count for the shutdown decision.
 *
 *   const devices = require('ikt-tools/runtime/devices');
 *   const lease = devices.acquire({ platforms: ['ios'], label: 'run-ios' });
 *   … run the suite …
 *   lease.release();          // idempotent; also runs on exit and on SIGINT/SIGTERM/SIGHUP
 *
 * CLI: bin/ikt-devices.js (run -- <cmd>, boot, cleanup, status).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const PLATFORMS = ['ios', 'android'];
const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };

// ── the real system ──────────────────────────────────────────────────────────

function sdkTool(rel, name) {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library/Android/sdk');
  const p = path.join(home, rel, name);
  return fs.existsSync(p) ? p : name;
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000, ...opts });
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const realSystem = {
  listIos() {
    try {
      const json = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']));
      return Object.values(json.devices || {}).flat().filter((d) => d.state === 'Booted').map((d) => d.udid);
    } catch { return []; }
  },
  listAndroid() {
    try {
      return run(sdkTool('platform-tools', 'adb'), ['devices']).split('\n').slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((p) => p.length >= 2 && p[0].startsWith('emulator-') && p[1] === 'device')
        .map((p) => p[0]);
    } catch { return []; }
  },
  shutdownIos(udid) {
    run('xcrun', ['simctl', 'shutdown', udid]);
  },
  killEmulator(serial) {
    try { run(sdkTool('platform-tools', 'adb'), ['-s', serial, 'emu', 'kill']); } catch { /* checked below */ }
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && realSystem.listAndroid().includes(serial)) sleepMs(500);
  },
  /** The process's start time — with the pid, it identifies the process across pid reuse. */
  procStart(pid) {
    try { return run('ps', ['-p', String(pid), '-o', 'lstart=']).trim() || null; } catch { return null; }
  },
  isAlive(pid, start) {
    try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
    return !start || realSystem.procStart(pid) === start;
  },
  idbCompanions() {
    try {
      return run('ps', ['-axo', 'pid=,command=']).split('\n')
        .map((l) => l.match(/^\s*(\d+)\s+\S*idb_companion\b.*--udid\s+([0-9A-F-]{36})/i))
        .filter(Boolean).map((m) => ({ pid: Number(m[1]), udid: m[2] }));
    } catch { return []; }
  },
  kill(pid) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  },
  /**
   * Boot a simulator and wait until it is usable.
   *
   * ⚠️ `simctl bootstatus -b` can wait FOREVER on a simulator that reports Booted (seen with the
   * iOS 26/27 runtimes: a first boot never signals completion, while PosterBoard crash-loops in
   * the background). So the wait is bounded (IKT_SIM_BOOT_TIMEOUT_MS, default 240000); when it
   * runs out, a simulator that is Booted and whose launchd answers counts as ready — xcodebuild and
   * simctl install wait for the rest themselves. Otherwise it is shut down and booted once more.
   */
  bootIos(udid) {
    const timeout = Number(process.env.IKT_SIM_BOOT_TIMEOUT_MS || 240000);
    const state = () => {
      try {
        const json = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '-j']));
        return (Object.values(json.devices || {}).flat().find((d) => d.udid === udid) || {}).state;
      } catch { return undefined; }
    };
    const answers = () => { try { run('xcrun', ['simctl', 'spawn', udid, 'launchctl', 'print', 'system'], { timeout: 20000 }); return true; } catch { return false; } };
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { run('xcrun', ['simctl', 'boot', udid]); } catch { /* already booted / booting */ }
      try { run('xcrun', ['simctl', 'bootstatus', udid], { timeout }); return; } catch { /* timed out or failed — judge below */ }
      if (state() === 'Booted' && answers()) return;
      try { run('xcrun', ['simctl', 'shutdown', udid]); } catch { /* not booted */ }
      sleepMs(3000);
    }
    throw new Error(`simulator ${udid} did not finish booting (twice, ${Math.round(timeout / 1000)}s each)`);
  },
  /** A default simulator: the newest runtime's first available iPhone. */
  pickIos(name) {
    const json = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']));
    const runtimes = Object.keys(json.devices || {}).filter((r) => /iOS/.test(r)).sort((a, b) => {
      const v = (r) => (r.match(/iOS-(\d+)-(\d+)/) || [0, 0, 0]).slice(1).map(Number);
      const [a1, a2] = v(a); const [b1, b2] = v(b);
      return b1 - a1 || b2 - a2;
    });
    for (const r of runtimes) {
      const hit = json.devices[r].find((d) => (name ? d.name === name || d.udid === name : /^iPhone/.test(d.name)));
      if (hit) return hit.udid;
    }
    throw new Error(name ? `no available simulator named ${name}` : 'no available iPhone simulator');
  },
  bootAndroid(avd) {
    const emulator = sdkTool('emulator', 'emulator');
    if (!avd) {
      avd = run(emulator, ['-list-avds']).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('INFO'))[0];
      if (!avd) throw new Error('no Android Virtual Device to boot (create one in Android Studio)');
    }
    const before = new Set(realSystem.listAndroid());
    spawn(emulator, ['-avd', avd, '-no-snapshot-save', '-no-boot-anim'], { detached: true, stdio: 'ignore' }).unref();
    const adb = sdkTool('platform-tools', 'adb');
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      const serial = realSystem.listAndroid().find((s) => !before.has(s));
      if (serial) {
        try { if (run(adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed']).trim() === '1') return serial; } catch { /* booting */ }
      }
      sleepMs(1000);
    }
    throw new Error(`emulator ${avd} did not finish booting within 180s`);
  },
};

// ── shared state: leases + the registry of ikt-booted devices ────────────────

function stateDir() {
  return process.env.IKT_DEVICE_STATE_DIR || require('./home').homePath('devices');
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** A short mutex (atomic mkdir) around read-modify-write of the shared state. */
function withStateLock(dir, fn) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  const deadline = Date.now() + 15000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30000) { fs.rmdirSync(lock); continue; } } catch { /* raced */ }
      if (Date.now() > deadline) throw new Error(`device state lock ${lock} stayed held`);
      sleepMs(50);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch { /* gone */ } }
}

function registryPath(dir) { return path.join(dir, 'booted.json'); }
function leasesDir(dir) { return path.join(dir, 'leases'); }

function readRegistry(dir) {
  const reg = readJson(registryPath(dir), {});
  for (const p of PLATFORMS) reg[p] = reg[p] || {};
  return reg;
}

function writeRegistry(dir, reg) {
  fs.writeFileSync(registryPath(dir), JSON.stringify(reg, null, 2));
}

function liveLeases(dir, sys, exceptFile) {
  let files = [];
  try { files = fs.readdirSync(leasesDir(dir)).filter((f) => f.endsWith('.json')); } catch { return []; }
  const live = [];
  for (const f of files) {
    const file = path.join(leasesDir(dir), f);
    if (file === exceptFile) continue;
    const lease = readJson(file, null);
    if (lease && sys.isAlive(lease.pid, lease.procStart)) live.push(lease);
    else { try { fs.unlinkSync(file); } catch { /* raced */ } }   // a run that died without releasing
  }
  return live;
}

function listBooted(sys, platform) {
  return platform === 'ios' ? sys.listIos() : sys.listAndroid();
}

/**
 * Shut down every ikt-booted device of `platforms` that no live lease (other than `exceptFile`)
 * still needs. Returns what was shut down and what was left running, and for whom.
 */
function shutDownUnneeded(dir, sys, log, platforms, exceptFile) {
  const reg = readRegistry(dir);
  const others = liveLeases(dir, sys, exceptFile);
  const closed = [];
  const kept = [];
  for (const platform of platforms) {
    const ids = Object.keys(reg[platform]);
    if (!ids.length) continue;
    const holders = others.filter((l) => (l.platforms || PLATFORMS).includes(platform));
    if (holders.length) {
      kept.push({ platform, ids, for: holders.map((l) => `${l.label || 'run'} (pid ${l.pid})`) });
      continue;
    }
    const booted = new Set(listBooted(sys, platform));
    for (const id of ids) {
      if (booted.has(id)) {
        try {
          if (platform === 'ios') sys.shutdownIos(id); else sys.killEmulator(id);
          closed.push({ platform, id });
          log(`[devices] shut down ${platform === 'ios' ? 'simulator' : 'emulator'} ${id}`);
        } catch (err) {
          log(`[devices] could not shut down ${id}: ${err.message}`);
          continue;   // keep it registered; a later run retries
        }
      }
      delete reg[platform][id];
    }
  }
  writeRegistry(dir, reg);
  for (const k of kept) log(`[devices] left ${k.platform} ${k.ids.join(', ')} running for ${k.for.join(', ')}`);

  // idb companions whose simulator is gone.
  if (platforms.includes('ios')) {
    const bootedIos = new Set(sys.listIos());
    for (const c of sys.idbCompanions()) {
      if (!bootedIos.has(c.udid)) { sys.kill(c.pid); log(`[devices] stopped idb_companion ${c.pid} (simulator ${c.udid} is shut down)`); }
    }
  }
  return { closed, kept };
}

function register(dir, platform, id, by) {
  const reg = readRegistry(dir);
  reg[platform][id] = reg[platform][id] || { by, at: new Date().toISOString() };
  writeRegistry(dir, reg);
}

// ── public API ───────────────────────────────────────────────────────────────

/**
 * Take a lease for a suite. `platforms` limits it to the device kinds the suite drives
 * (default both). Returns { release(), closed, kept }.
 */
class DeviceBusyError extends Error {
  constructor(platform, holder) {
    super(`another run is driving the ${platform} device: ${holder.label || 'run'} (pid ${holder.pid}, started ${holder.startedAt})`);
    this.platform = platform;
    this.holder = holder;
  }
}

function acquire({ platforms = PLATFORMS, label = path.basename(process.argv[1] || 'run'), exclusive = false, system = realSystem, log = console.log, hooks = true } = {}) {
  const keep = process.env.IKT_KEEP_DEVICES === '1';
  const dir = stateDir();
  const sys = system;
  const snapshot = Object.fromEntries(platforms.map((p) => [p, new Set(listBooted(sys, p))]));
  const leaseFile = path.join(leasesDir(dir), `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
  // Even under IKT_KEEP_DEVICES the lease is recorded: it still guards exclusivity and still tells
  // other runs this platform is in use. KEEP only stops this run shutting anything down.
  withStateLock(dir, () => {
    if (exclusive) {
      for (const other of liveLeases(dir, sys, null)) {
        const shared = (other.platforms || PLATFORMS).find((p) => platforms.includes(p));
        if (other.exclusive && shared) throw new DeviceBusyError(shared, other);
      }
    }
    fs.mkdirSync(leasesDir(dir), { recursive: true });
    fs.writeFileSync(leaseFile, JSON.stringify({ pid: process.pid, procStart: sys.procStart(process.pid), label, platforms, exclusive, startedAt: new Date().toISOString() }));
  });

  const lease = { closed: [], kept: [], released: false };
  const listeners = [];
  lease.release = () => {
    if (lease.released) return lease;
    lease.released = true;
    for (const [ev, fn] of listeners) process.removeListener(ev, fn);
    if (keep) {
      try { fs.unlinkSync(leaseFile); } catch { /* gone */ }
      log('[devices] IKT_KEEP_DEVICES=1 — leaving simulators/emulators running');
      return lease;
    }
    try {
      withStateLock(dir, () => {
        for (const p of platforms) {
          for (const id of listBooted(sys, p)) if (!snapshot[p].has(id)) register(dir, p, id, label);
        }
        try { fs.unlinkSync(leaseFile); } catch { /* gone */ }
        const r = shutDownUnneeded(dir, sys, log, platforms, leaseFile);
        lease.closed = r.closed;
        lease.kept = r.kept;
      });
    } catch (err) {
      log(`[devices] cleanup failed: ${err.message}`);
    }
    return lease;
  };

  if (hooks) {
    const onExit = () => lease.release();
    process.on('exit', onExit);
    listeners.push(['exit', onExit]);
    for (const [sig, num] of Object.entries(SIGNALS)) {
      const onSig = () => {
        const alone = process.listenerCount(sig) === 1;
        lease.release();
        if (alone) process.exit(128 + num);   // nobody else handles it: behave like the default
      };
      process.on(sig, onSig);
      listeners.push([sig, onSig]);
    }
  }
  return lease;
}

/**
 * Boot a device for a run and record it, so the next suite to end shuts it down.
 * ios: `target` is a simulator name or UDID (default: the newest runtime's first iPhone);
 * android: an AVD name (default: the first AVD). Returns the UDID / serial.
 */
function boot(platform, target, { system = realSystem, log = console.log } = {}) {
  const dir = stateDir();
  let id;
  if (platform === 'ios') {
    id = system.pickIos(target);
    const already = system.listIos().includes(id);
    if (!already) { log(`[devices] booting simulator ${id}…`); system.bootIos(id); }
    if (already) { log(`[devices] simulator ${id} is already booted — left as it is`); return id; }
  } else if (platform === 'android') {
    log(`[devices] booting emulator${target ? ` ${target}` : ''}…`);
    id = system.bootAndroid(target);
  } else {
    throw new Error(`unknown platform ${platform} (ios | android)`);
  }
  withStateLock(dir, () => register(dir, platform, id, 'ikt-devices boot'));
  log(`[devices] ${id} booted; it is shut down when the next suite ends`);
  return id;
}

/** Shut down every ikt-booted device no live run needs (`ikt-devices cleanup`). */
function cleanup({ platforms = PLATFORMS, system = realSystem, log = console.log } = {}) {
  const dir = stateDir();
  return withStateLock(dir, () => shutDownUnneeded(dir, system, log, platforms, null));
}

function status({ system = realSystem } = {}) {
  const dir = stateDir();
  return {
    booted: { ios: system.listIos(), android: system.listAndroid() },
    registered: readRegistry(dir),
    leases: liveLeases(dir, system, null),
  };
}

module.exports = { acquire, boot, cleanup, status, realSystem, PLATFORMS, DeviceBusyError };
