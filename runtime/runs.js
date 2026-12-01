'use strict';
/**
 * ikt-tools/runtime/runs — what is running now, in every project, and how long things take.
 *
 * A run (a tier sweep, or one scene runner) writes ~/.ikt/runs/<id>.json while it is in progress
 * — project, pid, the item it is on and when that started — and on finishing appends one line to
 * ~/.ikt/history.jsonl with every item's status and duration. `ikt ps` reads the first, `ikt
 * stats` / `ikt history` the second; `typical()` gives the median duration an item has taken, so
 * a run in progress can say how long it is likely to take.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { homePath, readJson, writeJson } = require('./home');

const runsDir = () => homePath('runs');
const historyFile = () => homePath('history.jsonl');

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * Start recording a run. `kind` is 'tiers' or 'scenes' (or anything a runner chooses);
 * `name` distinguishes runners of one kind ('run-ios', 'run-android').
 */
function startRun({ project, kind, name, root, items = [] }) {
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${project}-${process.pid}`;
  const file = path.join(runsDir(), `${id}.json`);
  const rec = {
    id, project, kind, name: name || kind, root, pid: process.pid, host: os.hostname(),
    startedAt: new Date().toISOString(), planned: items, current: null, items: [],
  };
  const save = () => { try { writeJson(file, rec); } catch { /* recording never fails a run */ } };
  save();

  let itemStart = null;
  const run = {
    id, record: rec,
    /** An item (tier / scene) starts. */
    begin(itemId) {
      itemStart = Date.now();
      rec.current = { id: itemId, startedAt: new Date(itemStart).toISOString() };
      save();
    },
    /** It ends: status is pass | fail | skip. */
    end(itemId, status, extra = {}) {
      const durationMs = itemStart ? Date.now() - itemStart : 0;
      rec.items.push({ id: itemId, status, durationMs, ...extra });
      rec.current = null; itemStart = null;
      save();
    },
    /** The run ends: moves the record into history. */
    finish(status, extra = {}) {
      if (rec.endedAt) return rec;
      rec.endedAt = new Date().toISOString();
      rec.durationMs = Date.parse(rec.endedAt) - Date.parse(rec.startedAt);
      rec.status = status;
      Object.assign(rec, extra);
      delete rec.current; delete rec.planned;
      try {
        fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
        fs.appendFileSync(historyFile(), JSON.stringify(rec) + '\n');
      } catch { /* best-effort */ }
      try { fs.unlinkSync(file); } catch { /* gone */ }
      return rec;
    },
  };
  return run;
}

/** Runs in progress (records of dead processes are removed — and kept in history as 'aborted'). */
function liveRuns() {
  let files = [];
  try { files = fs.readdirSync(runsDir()).filter((f) => f.endsWith('.json')); } catch { return []; }
  const live = [];
  for (const f of files) {
    const file = path.join(runsDir(), f);
    const rec = readJson(file, null);
    if (!rec) continue;
    if (rec.host === os.hostname() && !isAlive(rec.pid)) {
      try {
        rec.endedAt = rec.endedAt || new Date().toISOString();
        rec.status = 'aborted';
        delete rec.current; delete rec.planned;
        fs.appendFileSync(historyFile(), JSON.stringify(rec) + '\n');
        fs.unlinkSync(file);
      } catch { /* raced */ }
      continue;
    }
    live.push(rec);
  }
  return live;
}

function readHistory({ project, limit } = {}) {
  let lines = [];
  try { lines = fs.readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean); } catch { return []; }
  let recs = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (project) recs = recs.filter((r) => r.project === project);
  return limit ? recs.slice(-limit) : recs;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

/**
 * Durations per project / runner / item from the history: runs, passes, median, p90, last, and a
 * TREND — the median of the last `recent` runs against the median of up to `baseline` runs before
 * them (trendPct: +40 = 40% slower lately). Only items that actually ran (pass/fail) count towards
 * the timings; skips are counted apart. Each runner also gets a '(whole run)' line; with
 * `tests: true`, every test read from a tier's JUnit reports gets a line too ("<tier> › <test>").
 */
function stats({ project, history, tests = false, recent = 5, baseline = 20 } = {}) {
  const recs = history || readHistory({ project });
  const groups = new Map();
  const add = (key, base, status, ms, at) => {
    if (!groups.has(key)) groups.set(key, { ...base, runs: 0, passed: 0, failed: 0, skipped: 0, durations: [], last: null });
    const g = groups.get(key);
    if (status === 'skip') { g.skipped++; return; }
    g.runs++;
    if (status === 'pass') g.passed++; else g.failed++;
    if (typeof ms === 'number') g.durations.push(ms);
    g.last = { status, durationMs: ms, at };
  };
  for (const r of recs) {
    if (r.status === 'aborted') continue;
    const base = { project: r.project, runner: r.name || r.kind };
    add(`${r.project}\0${base.runner}\0`, { ...base, item: '(whole run)' }, r.status === 'pass' ? 'pass' : 'fail', r.durationMs, r.endedAt);
    for (const it of r.items || []) {
      add(`${r.project}\0${base.runner}\0${it.id}`, { ...base, item: it.id }, it.status, it.durationMs, r.endedAt);
      if (tests) for (const t of it.tests || []) add(`${r.project}\0${base.runner}\0${it.id} › ${t.id}`, { ...base, item: `${it.id} › ${t.id}` }, t.status, t.durationMs, r.endedAt);
    }
  }
  const median = (xs) => percentile([...xs].sort((a, b) => a - b), 50);
  return [...groups.values()].map((g) => {
    const sorted = [...g.durations].sort((a, b) => a - b);
    const { durations, ...rest } = g;
    const lately = durations.slice(-recent);
    const before = durations.slice(-(recent + baseline), -recent);
    const recentMedianMs = lately.length ? median(lately) : null;
    const baselineMedianMs = before.length >= 3 ? median(before) : null;   // too few runs → no trend yet
    const trendPct = recentMedianMs != null && baselineMedianMs ? Math.round(((recentMedianMs - baselineMedianMs) / baselineMedianMs) * 100) : null;
    return { ...rest, medianMs: percentile(sorted, 50), p90Ms: percentile(sorted, 90), recentMedianMs, baselineMedianMs, trendPct };
  });
}

/** The median duration of one item (or of the whole run when item is omitted), or null. */
function typical(project, runner, item = '(whole run)', history) {
  const s = stats({ project, history }).find((g) => g.runner === runner && g.item === item);
  return s ? s.medianMs : null;
}

function fmtMs(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

module.exports = { startRun, liveRuns, readHistory, stats, typical, fmtMs };
