#!/usr/bin/env node
'use strict';
/**
 * ikt — one command for every project that uses ikt.
 *
 *   ikt projects                         the inventory (~/.ikt/inventory.json)
 *   ikt register [dir]                   add a project (its ikt.project.js); default: this repo
 *   ikt unregister <name>
 *   ikt tiers <project>                  a project's tiers
 *   ikt test <project|dir> [tier|group…] run a project's tiers (the common test-all)
 *   ikt ps                               runs in progress, in every project, with elapsed vs typical
 *   ikt history [project] [-n N]         finished runs
 *   ikt stats [project] [--tests]        typical durations, pass rate and trend per tier / scene (/ test)
 *   ikt trend [project] [--tests] [--min PCT]   what has got slower lately (default ≥ 25%)
 *   ikt coverage [project] [--source D] [--catalog F] [--results F] [--json] [--strict] …
 *                                        what the .ikt tests cover, against an action catalog or
 *                                        feature registry (ikt coverage --help; docs/IKT-COVERAGE-GUIDE.md)
 *   ikt devices run|boot|cleanup|status  simulators / emulators (see ikt-devices)
 *   ikt --version                        the installed ikt-tools version
 */
const path = require('path');
const inventory = require('../runtime/inventory');
const runs = require('../runtime/runs');
const { runTiers } = require('../runtime/tiers');

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); if (i < 0) return null; const v = rest[i + 1]; rest.splice(i, 2); return v; };
const bool = (name) => { const i = rest.indexOf(name); if (i < 0) return false; rest.splice(i, 1); return true; };
const fail = (msg) => { console.error(`ikt: ${msg}`); process.exit(1); };

function resolveProject(arg) {
  const p = inventory.findProject(arg || '.');
  if (!p) fail(arg ? `no project "${arg}" (see ikt projects, or ikt register <dir>)` : 'not inside a project with an ikt.project.js');
  return inventory.loadProject(p.root);
}

function table(rows, cols) {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  console.log(cols.map((c, i) => c.padEnd(w[i])).join('  '));
  for (const r of rows) console.log(cols.map((c, i) => String(r[c] ?? '').padEnd(w[i])).join('  '));
}

const trendLabel = (pct) => (pct == null ? '' : `${pct > 0 ? '+' : ''}${pct}%`);

switch (cmd) {
  case '--version':
  case '-v':
  case 'version':
    console.log(require('../package.json').version);
    break;
  case 'projects': {
    const ps = inventory.listProjects();
    if (!ps.length) { console.log('no projects registered — ikt register <repo dir>'); break; }
    table(ps.map((p) => ({ project: p.name, root: p.root, tiers: (p.tiers || []).join(','), ok: p.present ? '' : 'MISSING' })), ['project', 'root', 'tiers', 'ok']);
    break;
  }
  case 'register': {
    const root = path.resolve(rest[0] || '.');
    const found = inventory.findProject(root);
    const e = inventory.register(found ? found.root : root);
    console.log(`registered ${found ? found.name : path.basename(root)} → ${e.root}`);
    break;
  }
  case 'unregister':
    if (!rest[0]) fail('usage: ikt unregister <name>');
    console.log(inventory.unregister(rest[0]) ? `unregistered ${rest[0]}` : `no project ${rest[0]}`);
    break;
  case 'tiers': {
    const cfg = resolveProject(rest[0]);
    const w = Math.max(20, ...cfg.tiers.map((t) => t.id.length + 2));
    for (const t of cfg.tiers) console.log(`  ${t.id.padEnd(w)} ${t.group ? `[${t.group}] ` : ''}${t.label || ''}`);
    break;
  }
  case 'test': {
    const cfg = resolveProject(rest[0]);
    const extra = rest.slice(1).filter((a) => a.startsWith('-'));
    if (extra.length) fail(`unknown flag(s) ${extra.join(' ')}`);
    process.chdir(cfg.root);
    process.exit(runTiers(cfg, { only: rest.slice(1) }).code);
  }
  // eslint-disable-next-line no-fallthrough
  case 'ps': {
    const live = runs.liveRuns();
    if (!live.length) { console.log('nothing running'); break; }
    const history = runs.readHistory();
    table(live.map((r) => {
      const elapsed = Date.now() - Date.parse(r.startedAt);
      // Expected length = the typical time of each item THIS run plans (a run of one quick tier
      // must not be compared with a full sweep). Unknown when any planned item has no history.
      const planned = r.planned || [];
      const typs = planned.map((it) => runs.typical(r.project, r.name || r.kind, it, history));
      const typ = planned.length && typs.every((t) => t != null) ? typs.reduce((a, b) => a + b, 0) : null;
      const cur = r.current ? `${r.current.id} (${runs.fmtMs(Date.now() - Date.parse(r.current.startedAt))}` +
        `${(() => { const t = runs.typical(r.project, r.name || r.kind, r.current.id, history); return t != null ? ` / ~${runs.fmtMs(t)}` : ''; })()})` : '';
      return {
        project: r.project, runner: r.name || r.kind, pid: r.pid,
        elapsed: `${runs.fmtMs(elapsed)}${typ != null ? ` / ~${runs.fmtMs(typ)}` : ''}`,
        done: `${(r.items || []).length}/${(r.planned || []).length || '?'}`, now: cur,
      };
    }), ['project', 'runner', 'pid', 'elapsed', 'done', 'now']);
    const dev = require('../runtime/devices').status();
    if (dev.leases.length) console.log(`\ndevice leases: ${dev.leases.map((l) => `${l.label} [${(l.platforms || []).join(',')}${l.exclusive ? ', exclusive' : ''}]`).join('; ')}`);
    break;
  }
  case 'history': {
    const n = Number(flag('-n') || 20);
    const recs = runs.readHistory({ project: rest[0], limit: n });
    table(recs.map((r) => ({
      ended: (r.endedAt || '').replace('T', ' ').slice(0, 19), project: r.project, runner: r.name || r.kind,
      status: r.status, took: runs.fmtMs(r.durationMs),
      items: (r.items || []).map((i) => `${i.status === 'pass' ? '✓' : i.status === 'skip' ? '–' : '✗'}${i.id}`).join(' '),
    })), ['ended', 'project', 'runner', 'status', 'took', 'items']);
    break;
  }
  case 'stats':
  case 'trend': {
    const tests = bool('--tests');
    const min = Number(flag('--min') || 25);
    let s = runs.stats({ project: rest[0], tests });
    if (cmd === 'trend') {
      s = s.filter((g) => g.trendPct != null && g.trendPct >= min).sort((a, b) => b.trendPct - a.trendPct);
      if (!s.length) { console.log(`nothing ${min}%+ slower lately (a trend needs at least 8 runs of an item)`); break; }
    }
    table(s.map((g) => ({
      project: g.project, runner: g.runner, item: g.item, runs: g.runs,
      pass: g.runs ? `${Math.round((g.passed / g.runs) * 100)}%` : '', skip: g.skipped || '',
      median: runs.fmtMs(g.medianMs), p90: runs.fmtMs(g.p90Ms), last: g.last ? runs.fmtMs(g.last.durationMs) : '',
      trend: trendLabel(g.trendPct),
    })), ['project', 'runner', 'item', 'runs', 'pass', 'skip', 'median', 'p90', 'last', 'trend']);
    break;
  }
  case 'coverage': {
    // The project (by name or folder) is only looked up when the options don't say
    // what to read; a folder with no ikt.project.js is fine with --source/--catalog.
    const loadProject = (arg) => {
      const p = inventory.findProject(arg || '.');
      if (!p) { if (arg) throw new Error(`no project "${arg}" (see ikt projects, or ikt register <dir>)`); return null; }
      return inventory.loadProject(p.root);
    };
    // exitCode, not exit(): a large --json report to a pipe would be cut short.
    process.exitCode = require('../tools/coverage').main(rest, { loadProject });
    break;
  }
  case 'devices':
    process.argv = [process.argv[0], path.join(__dirname, 'ikt-devices.js'), ...rest];
    require('./ikt-devices');
    break;
  default:
    {
      // The usage text is this file's header comment, from its first line to the closing */.
      const lines = require('fs').readFileSync(__filename, 'utf8').split('\n');
      const end = lines.findIndex((l, i) => i > 2 && /^ \*\/$/.test(l));
      console.log(lines.slice(3, end).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    }
    process.exit(cmd ? 1 : 0);
}
