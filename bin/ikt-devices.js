#!/usr/bin/env node
'use strict';
/**
 * ikt-devices — simulators/emulators for test runs (see runtime/devices.js).
 *
 *   ikt-devices run [--platform ios,android] [--label name] -- <command…>
 *       run a command under a device lease: whatever it boots is shut down when it ends
 *   ikt-devices boot ios [name|udid]      boot a simulator (default: newest iPhone) and record it
 *   ikt-devices boot android [avd]        boot an emulator (default: first AVD) and record it
 *   ikt-devices cleanup                   shut down ikt-booted devices no live run needs
 *   ikt-devices status                    what is booted, recorded, and leased
 *
 * Booting through `boot` (rather than `xcrun simctl boot` / `emulator -avd`) is what lets the
 * next suite to finish close the device; one booted by hand is treated as the user's and kept.
 */
const { spawnSync } = require('child_process');
const devices = require('../runtime/devices');

const argv = process.argv.slice(2);
const cmd = argv[0];

function usage(code) {
  console.error('usage: ikt-devices run [--platform ios,android] [--label name] -- <command…>\n'
    + '       ikt-devices boot ios|android [target]\n'
    + '       ikt-devices cleanup | status');
  process.exit(code);
}

if (cmd === 'run') {
  const sep = argv.indexOf('--');
  if (sep < 0 || sep === argv.length - 1) usage(1);
  const opts = argv.slice(1, sep);
  const command = argv.slice(sep + 1);
  let platforms = devices.PLATFORMS;
  let label = command.join(' ').slice(0, 80);
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] === '--platform') platforms = opts[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (opts[i] === '--label') label = opts[++i];
    else usage(1);
  }
  const lease = devices.acquire({ platforms, label, hooks: false });
  // The child gets the signals from the terminal itself; we only need to clean up after it.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => {});
  const res = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
  lease.release();
  if (res.error) { console.error(`ikt-devices: ${res.error.message}`); process.exit(127); }
  process.exit(res.status ?? 128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[res.signal] || 0));
} else if (cmd === 'boot') {
  if (!argv[1]) usage(1);
  try { console.log(devices.boot(argv[1], argv[2])); } catch (e) { console.error(`ikt-devices: ${e.message}`); process.exit(1); }
} else if (cmd === 'cleanup') {
  const r = devices.cleanup();
  if (!r.closed.length && !r.kept.length) console.log('[devices] nothing to shut down');
} else if (cmd === 'status') {
  console.log(JSON.stringify(devices.status(), null, 2));
} else {
  usage(cmd ? 1 : 0);
}
