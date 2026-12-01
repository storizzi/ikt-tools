'use strict';
/**
 * ikt-tools/runtime/home — the machine-wide ikt directory (default ~/.ikt, or $IKT_STATE_HOME).
 *
 * Not IKT_HOME: apps already use that name for their own things (one app's data home), and a run
 * started with it set would have written ikt's inventory and history into the app's directory.
 *
 *   inventory.json   the projects that use ikt and where they live          (runtime/inventory)
 *   runs/<id>.json   runs in progress, in every project                     (runtime/runs)
 *   history.jsonl    one line per finished run, with each tier's duration   (runtime/runs)
 *   devices/         simulator/emulator leases + what ikt booted            (runtime/devices)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function iktHome() {
  return process.env.IKT_STATE_HOME || path.join(os.homedir(), '.ikt');
}

function homePath(...parts) {
  return path.join(iktHome(), ...parts);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Write via a temp file + rename, so a reader never sees half a file. */
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { iktHome, homePath, readJson, writeJson };
