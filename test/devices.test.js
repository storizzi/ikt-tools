'use strict';
// Device leases against a fake system: what gets shut down at the end of a suite, and what not.
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (label, cond, extra) => {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
};

process.env.IKT_DEVICE_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-devices-'));
delete process.env.IKT_KEEP_DEVICES;
const devices = require('../runtime/devices');

/** A fake machine: booted sims/emulators, live pids, idb companions; records what was done. */
function fakeSystem() {
  const s = {
    ios: new Set(), android: new Set(), alive: new Set([process.pid]), companions: [], log: [],
    listIos: () => [...s.ios],
    listAndroid: () => [...s.android],
    shutdownIos: (id) => { s.ios.delete(id); s.log.push(`shutdown ${id}`); },
    killEmulator: (id) => { s.android.delete(id); s.log.push(`kill ${id}`); },
    procStart: (pid) => `start-${pid}`,
    isAlive: (pid, start) => s.alive.has(pid) && start === `start-${pid}`,
    idbCompanions: () => s.companions,
    kill: (pid) => { s.companions = s.companions.filter((c) => c.pid !== pid); s.log.push(`killpid ${pid}`); },
    pickIos: (name) => name || 'SIM-DEFAULT',
    bootIos: (id) => { s.ios.add(id); },
    bootAndroid: () => { s.android.add('emulator-5556'); return 'emulator-5556'; },
  };
  return s;
}
const quiet = () => {};
const reset = () => fs.rmSync(process.env.IKT_DEVICE_STATE_DIR, { recursive: true, force: true });
const leaseFile = (pid, label, platforms) => {
  const dir = path.join(process.env.IKT_DEVICE_STATE_DIR, 'leases');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, procStart: `start-${pid}`, label, platforms }));
};

console.log('devices: booted during the run → shut down at the end');
{
  reset(); const sys = fakeSystem();
  const lease = devices.acquire({ system: sys, log: quiet, hooks: false });
  sys.ios.add('SIM-A'); sys.android.add('emulator-5554');
  lease.release();
  check('simulator shut down', !sys.ios.has('SIM-A'));
  check('emulator killed', !sys.android.has('emulator-5554'));
  check('release is idempotent', lease.release() === lease && sys.log.length === 2);
}

console.log('devices: running before the run, not booted through ikt → left alone');
{
  reset(); const sys = fakeSystem(); sys.ios.add('USER-SIM'); sys.android.add('emulator-5554');
  devices.acquire({ system: sys, log: quiet, hooks: false }).release();
  check('user simulator still booted', sys.ios.has('USER-SIM'));
  check('user emulator still running', sys.android.has('emulator-5554'));
}

console.log('devices: another live run on the platform → the last one out closes it');
{
  reset(); const sys = fakeSystem();
  sys.alive.add(4242); leaseFile(4242, 'other-run', ['ios']);
  const lease = devices.acquire({ platforms: ['ios'], system: sys, log: quiet, hooks: false });
  sys.ios.add('SIM-B');
  lease.release();
  check('kept while the other run is live', sys.ios.has('SIM-B'));
  check('reported as kept for the other run', lease.kept.length === 1 && /other-run/.test(lease.kept[0].for[0]));
  sys.alive.delete(4242);   // the other run ends (without its own lease logic, e.g. killed)
  devices.acquire({ platforms: ['ios'], system: sys, log: quiet, hooks: false }).release();
  check('a later run closes the recorded simulator', !sys.ios.has('SIM-B'));
  check('the dead run\'s lease file was cleared', !fs.existsSync(path.join(process.env.IKT_DEVICE_STATE_DIR, 'leases', '4242.json')));
}

console.log('devices: a live run on the OTHER platform does not hold this one');
{
  reset(); const sys = fakeSystem();
  sys.alive.add(5151); leaseFile(5151, 'android-run', ['android']);
  const lease = devices.acquire({ platforms: ['ios'], system: sys, log: quiet, hooks: false });
  sys.ios.add('SIM-C');
  lease.release();
  check('simulator shut down despite an android run', !sys.ios.has('SIM-C'));
}

console.log('devices: boot() records the device for the next suite');
{
  reset(); const sys = fakeSystem();
  const id = devices.boot('ios', undefined, { system: sys, log: quiet });
  check('booted the default simulator', id === 'SIM-DEFAULT' && sys.ios.has(id));
  devices.acquire({ system: sys, log: quiet, hooks: false }).release();
  check('closed when the next suite ends', !sys.ios.has(id));
  const serial = devices.boot('android', undefined, { system: sys, log: quiet });
  devices.cleanup({ system: sys, log: quiet });
  check('cleanup closes a booted emulator', !sys.android.has(serial));
  sys.ios.add('ALREADY');
  devices.boot('ios', 'ALREADY', { system: sys, log: quiet });
  devices.cleanup({ system: sys, log: quiet });
  check('boot() of an already-booted simulator does not adopt it', sys.ios.has('ALREADY'));
}

console.log('devices: IKT_KEEP_DEVICES=1 → nothing shut down');
{
  reset(); const sys = fakeSystem();
  process.env.IKT_KEEP_DEVICES = '1';
  const lease = devices.acquire({ system: sys, log: quiet, hooks: false });
  sys.ios.add('SIM-K');
  lease.release();
  delete process.env.IKT_KEEP_DEVICES;
  check('simulator kept', sys.ios.has('SIM-K'));
  devices.cleanup({ system: sys, log: quiet });
  check('…and not recorded for a later cleanup', sys.ios.has('SIM-K'));
}

console.log('devices: exclusive leases refuse a second driver on the same platform');
{
  reset(); const sys = fakeSystem();
  sys.alive.add(6161); leaseFile(6161, 'driver', ['ios']);
  // a shared lease file from 6161 does not block…
  let threw = null;
  try { devices.acquire({ platforms: ['ios'], exclusive: true, system: sys, log: quiet, hooks: false }).release(); } catch (e) { threw = e; }
  check('a shared holder does not block an exclusive lease', threw === null);
  const dir = path.join(process.env.IKT_DEVICE_STATE_DIR, 'leases');
  fs.writeFileSync(path.join(dir, '6161.json'), JSON.stringify({ pid: 6161, procStart: 'start-6161', label: 'driver', platforms: ['ios'], exclusive: true }));
  try { devices.acquire({ platforms: ['ios'], exclusive: true, system: sys, log: quiet, hooks: false }); } catch (e) { threw = e; }
  check('an exclusive holder blocks another exclusive lease', threw instanceof devices.DeviceBusyError && /driver/.test(threw.message));
  threw = null;
  try { devices.acquire({ platforms: ['android'], exclusive: true, system: sys, log: quiet, hooks: false }).release(); } catch (e) { threw = e; }
  check('…but not one on the other platform', threw === null);
  sys.alive.delete(6161);
  threw = null;
  try { devices.acquire({ platforms: ['ios'], exclusive: true, system: sys, log: quiet, hooks: false }).release(); } catch (e) { threw = e; }
  check('a dead exclusive holder is stale, not blocking', threw === null);
}

console.log('devices: idb companions of shut-down simulators are stopped');
{
  reset(); const sys = fakeSystem();
  sys.ios.add('LIVE');
  sys.companions = [{ pid: 11, udid: 'LIVE' }, { pid: 12, udid: 'GONE' }];
  devices.acquire({ platforms: ['ios'], system: sys, log: quiet, hooks: false }).release();
  check('orphan companion stopped', !sys.companions.some((c) => c.pid === 12));
  check('companion of a booted simulator kept', sys.companions.some((c) => c.pid === 11));
}

console.log('devices: a failed shutdown stays recorded for a retry');
{
  reset(); const sys = fakeSystem();
  let fail = true;
  sys.shutdownIos = (id) => { if (fail) throw new Error('busy'); sys.ios.delete(id); };
  const lease = devices.acquire({ system: sys, log: quiet, hooks: false });
  sys.ios.add('SIM-F');
  lease.release();
  fail = false;
  devices.cleanup({ system: sys, log: quiet });
  check('closed by the retry', !sys.ios.has('SIM-F'));
}

fs.rmSync(process.env.IKT_DEVICE_STATE_DIR, { recursive: true, force: true });
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nall device-lease checks passed');
