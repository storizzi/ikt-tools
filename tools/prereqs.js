'use strict';
/**
 * ikt-tools/tools/prereqs — the self-healing prerequisites ENGINE.
 *
 * Every consumer app keeps only a data-driven CATALOG of prerequisites and calls
 * runPrereqs(PREREQS) from a thin `prereqs.js`; the checking/installing/wiring/
 * reporting machinery lives here (it was one consumer's ikt-prereqs bootstrap,
 * hoisted — the engine is app-agnostic).
 *
 * A prereq: { id, label, required, check(), install()?, wire()?, advice? }
 *   check()   → true when satisfied
 *   install() → make it satisfied (called for required, or with --all)
 *   wire()    → idempotent post-install wiring (config files, env) — runs on
 *               every invocation even when already satisfied, so wiring self-heals
 *   advice    → shown when an optional prereq is missing and not installed
 *
 * CLI contract (parse via runPrereqs's default argv):
 *   --check       report only — never install (CI gate)
 *   --all         also install missing OPTIONAL prereqs
 *   --only a,b    restrict to the named prereq ids
 *
 * BOOTSTRAP CAVEAT: this engine lives inside ikt-tools — the very package a
 * consumer's first prereq installs. A consumer's prereqs.js must therefore wrap
 * its require of this module in a try/catch that runs `npm install` (after
 * verifying the shared clone exists) and re-requires. See iktPackagePrereq's
 * docblock for the standard shape.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Is `pkg` installed as a dependency reachable from `dir`? Walk the node_modules
// chain on the filesystem rather than using require.resolve — require.resolve
// caches negative lookups within the process, so a post-install re-check in the
// same run would wrongly still report "missing". A direct fs walk is cache-free.
function canResolveFrom(dir, pkg) {
  let cur = path.resolve(dir);
  while (true) {
    if (fs.existsSync(path.join(cur, 'node_modules', pkg, 'package.json'))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

function onPath(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, args, cwd) {
  console.log(`    $ ${cmd} ${args.join(' ')}  (in ${cwd})`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

// Write a managed file only when its content differs — keeps the step idempotent
// and avoids churning mtimes on repeat runs.
function ensureFile(filePath, content) {
  let existing = null;
  try { existing = fs.readFileSync(filePath, 'utf8'); } catch { /* absent */ }
  if (existing === content) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

/**
 * The standard "shared IKT compiler is installed" prereq, identical for every
 * file:-dep consumer. `dir` is the directory whose package.json declares the
 * ikt-tools file: dependency (and whose node_modules receives the symlink).
 */
function iktPackagePrereq(dir) {
  return {
    id: 'ikt-package',
    label: 'Shared IKT compiler (ikt-tools — file: dep on the sibling ikt repo)',
    required: true,
    check: () => canResolveFrom(dir, 'ikt-tools'),
    install: () => {
      const pkgJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const spec = (pkgJson.dependencies || {})['ikt-tools'] || '';
      const rel = spec.replace(/^file:/, '');
      const iktRepo = path.resolve(dir, rel);
      if (!fs.existsSync(path.join(iktRepo, 'package.json'))) {
        throw new Error(
          `Shared IKT repo not found at ${iktRepo} — clone it there ` +
          `(it is a separate repo: apps/server/ikt) and re-run.`
        );
      }
      run('npm', ['install'], dir);
    },
  };
}

function parseArgs(argv, usage) {
  const opts = { check: false, all: false, only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--all') opts.all = true;
    else if (argv[i] === '--only') opts.only = (argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log(usage);
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${argv[i]}`);
      process.exit(1);
    }
  }
  return opts;
}

/**
 * Run a prerequisite catalog. Exits the process non-zero when a required prereq
 * is unsatisfied (matching the historical CLI behavior — this is a script
 * engine, not a library for long-lived processes).
 */
function runPrereqs(prereqs, { argv = process.argv.slice(2), title = 'IKT prerequisites', usage } = {}) {
  const opts = parseArgs(argv, usage || 'Usage: prereqs [--check] [--all] [--only id1,id2]');
  console.log(`\n${title}`);
  console.log('='.repeat(50));

  const selected = opts.only
    ? prereqs.filter(p => opts.only.includes(p.id))
    : prereqs;
  if (opts.only) {
    const unknown = opts.only.filter(id => !prereqs.some(p => p.id === id));
    if (unknown.length) { console.error(`Unknown prereq id(s): ${unknown.join(', ')}`); process.exit(1); }
  }

  let failures = 0;
  let missingOptional = 0;

  for (const p of selected) {
    const okBefore = p.check();
    if (okBefore) {
      console.log(`  ✓ ${p.id.padEnd(20)} ${p.label}`);
      if (p.wire && !opts.check) p.wire();
      continue;
    }

    // Not satisfied.
    const shouldInstall = !opts.check && p.install && (p.required || opts.all);
    if (!shouldInstall) {
      if (p.required) {
        console.log(`  ✗ ${p.id.padEnd(20)} MISSING (required) — ${p.label}`);
        if (opts.check) failures++;
        else { console.log(`      no installer defined`); failures++; }
      } else {
        console.log(`  ○ ${p.id.padEnd(20)} missing (optional) — ${p.label}`);
        if (p.advice) console.log(`      install: ${p.advice}`);
        missingOptional++;
      }
      continue;
    }

    // Install it.
    console.log(`  → ${p.id.padEnd(20)} installing — ${p.label}`);
    try {
      p.install();
    } catch (err) {
      console.log(`  ✗ ${p.id.padEnd(20)} install FAILED: ${err.message}`);
      failures++;
      continue;
    }
    if (!p.check()) {
      console.log(`  ✗ ${p.id.padEnd(20)} still missing after install`);
      failures++;
      continue;
    }
    console.log(`  ✓ ${p.id.padEnd(20)} installed`);
    if (p.wire) p.wire();
  }

  console.log('');
  if (failures > 0) {
    console.error(`${failures} required prerequisite(s) unsatisfied.`);
    process.exit(1);
  }
  const optNote = missingOptional > 0 ? ` (${missingOptional} optional missing — see above)` : '';
  console.log(`All required prerequisites satisfied${optNote}.\n`);
}

module.exports = { runPrereqs, canResolveFrom, onPath, run, ensureFile, iktPackagePrereq };
