'use strict';
/**
 * ikt-tools/tools/coverage — what a project's IKT tests cover, measured against a
 * catalog of things that should be covered. The engine behind `ikt coverage`; the
 * user guide is docs/IKT-COVERAGE-GUIDE.md.
 *
 *   const cov = require('ikt-tools/tools/coverage');
 *   const report = cov.coverage({
 *     root: __dirname,
 *     sources: ['ikt'],                       // .ikt files or folders
 *     catalogs: ['actions.json', 'features.json'],
 *     results: ['results.json', 'units.xml'], // optional: last run's outcomes
 *   });
 *   const failures = cov.gate(report, { strict: true, minCoverage: 90 });
 *   console.log(cov.format(report));
 *
 * COVERAGE COMES FROM THE SOURCES. A test (in a suite or a unit) or a scenario that
 * carries an id in the bracket after its name — `test "…" [todos-get] { … }` —
 * covers that catalog entry. No run is needed, so the number is never stale.
 * Each entry is also judged for STRENGTH (tools/coverage-strength): is it only
 * tagged, or does a tagged test check an outcome that can be wrong?
 *
 * CATALOGS. Two shapes, told apart by their content:
 *   - an ACTION CATALOG, as `compile` takes it: `[{ id, method?, category?, … }]`
 *     (or `{ actions: [...] }`). Tests call actions through the generated client
 *     (`client.<ns>.<camelCase id>(…)`), so strength follows the calls;
 *     `callName` on an entry overrides the method name.
 *   - a FEATURE REGISTRY: `{ version, features: [{ featureId, shortName, longName?,
 *     description, categories, parentIds, … }], notCovered?: [{ id, why }] }`.
 *     Strength is "a tagged test asserts something that can fail".
 *   Extra fields are kept and passed through. An entry may say `kind` (a string or a
 *   list): only result rows of that kind count for it (see RESULTS).
 *
 * PARENTS. An entry with children (other entries naming it in `parentIds`) is
 * COVERED when all its children are (each judged the same way, recursively);
 * PARTIAL when at least one child is, or when it is tagged itself but some child is
 * not; UNCOVERED otherwise. Its own tags never make up for an untested child. It is
 * strong when every child is. Partial counts as not covered in the percentages.
 *
 * RESULTS (optional). IKT's run JSON — `{ tests: [...] }` from runtime/node's
 * runSuites, `{ results: [...] }`, or a bare array of rows `{ suite, name, status,
 * ids?, kind? }` — the `{ <id>: { status } }` map of getTestedActions(), or JUnit
 * XML. A row that carries `ids` counts for those ids; otherwise it is matched to a
 * source test by container and name (a data-driven scenario's rows are named
 * `<name> [<row>]`). Results older than the newest source are STALE and not shown
 * (their outcome might belong to a test that has since changed).
 */
const fs = require('fs');
const path = require('path');
const strength = require('./coverage-strength');
const { parseJunit } = require('../runtime/junit');

// ---------------------------------------------------------------------------
// Catalogs.
// ---------------------------------------------------------------------------

/**
 * A catalog as entries. `source` is a path or the parsed JSON; `label` names it in reports.
 * @returns {{ label, type: 'actions'|'features', entries: Entry[], notCovered: [{id, why}], problems: string[] }}
 */
function loadCatalog(source, { root = process.cwd(), label } = {}) {
  let data = source;
  let where = label || '(catalog)';
  if (typeof source === 'string') {
    const file = path.resolve(root, source);
    where = label || path.relative(root, file) || file;
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const problems = [];
  let type;
  let list;
  if (Array.isArray(data)) { type = 'actions'; list = data; }
  else if (data && Array.isArray(data.features)) { type = 'features'; list = data.features; }
  else if (data && Array.isArray(data.actions)) { type = 'actions'; list = data.actions; }
  else throw new Error(`${where}: not a catalog (expected an array of { id }, { actions: [...] } or { features: [...] })`);

  const entries = [];
  for (const raw of list) {
    const id = type === 'features' ? raw.featureId : raw.id;
    if (!id || typeof id !== 'string') { problems.push(`${where}: an entry has no ${type === 'features' ? 'featureId' : 'id'}: ${JSON.stringify(raw).slice(0, 80)}`); continue; }
    const categories = Array.isArray(raw.categories) ? raw.categories : raw.category ? [raw.category] : [];
    const kind = raw.kind == null ? null : [].concat(raw.kind);
    entries.push({
      id,
      name: raw.shortName || raw.displayName || raw.name || id,
      description: raw.description || '',
      categories,
      parentIds: Array.isArray(raw.parentIds) ? raw.parentIds : [],
      kind,
      method: raw.method || null,
      callName: raw.callName || null,
      callable: type === 'actions',
      catalog: where,
      raw,
    });
  }
  const notCovered = type === 'features' && Array.isArray(data.notCovered) ? data.notCovered : [];
  for (const n of notCovered) if (!n || !n.id || !n.why) problems.push(`${where}: a notCovered entry needs id and why: ${JSON.stringify(n)}`);
  return { label: where, type, entries, notCovered, problems };
}

// ---------------------------------------------------------------------------
// Results.
// ---------------------------------------------------------------------------

const STATUS = {
  pass: 'pass', passed: 'pass', ok: 'pass', success: 'pass',
  fail: 'fail', failed: 'fail', failure: 'fail', error: 'fail', broken: 'fail',
  skip: 'skip', skipped: 'skip', pending: 'skip', todo: 'skip',
  compiled: 'compiled',
};
const normStatus = (s) => STATUS[String(s || '').toLowerCase()] || null;

/** Rows `{ suite, name, status, ids?, kind? }` from one results file (or object). */
function readResults(source, { root = process.cwd() } = {}) {
  let text = null;
  let data = source;
  let file = null;
  if (typeof source === 'string') {
    file = path.resolve(root, source);
    text = fs.readFileSync(file, 'utf8');
    if (/^\s*</.test(text)) {
      return parseJunit(text).map((c) => ({ suite: c.suite || '', name: c.name, status: c.status, ids: c.ids || null, kind: null }));
    }
    data = JSON.parse(text);
  }
  let rows;
  if (Array.isArray(data)) rows = data;
  else if (data && Array.isArray(data.tests)) rows = data.tests;
  else if (data && Array.isArray(data.results)) rows = data.results;
  else if (data && typeof data === 'object') {
    // getTestedActions(): { <id>: { suite, test, status } }
    rows = Object.entries(data).filter(([, v]) => v && typeof v === 'object' && v.status)
      .map(([id, v]) => ({ suite: v.suite, name: v.test, status: v.status, ids: [id] }));
  } else rows = [];
  return rows.map((r) => ({
    suite: r.suite != null ? String(r.suite) : r.unit != null ? String(r.unit) : r.classname != null ? String(r.classname) : '',
    name: String(r.name != null ? r.name : r.test != null ? r.test : ''),
    status: normStatus(r.status) || (r.ok === true ? (r.skipped ? 'skip' : 'pass') : r.ok === false ? 'fail' : null),
    ids: Array.isArray(r.ids) ? r.ids : Array.isArray(r.actionIds) && r.actionIds.length ? r.actionIds : null,
    kind: r.kind != null ? String(r.kind) : null,
  })).filter((r) => r.status);
}

/** Does a result row belong to a source block? */
function rowMatches(row, block) {
  const sameName = row.name === block.name || (block.dataDriven && row.name.startsWith(`${block.name} [`));
  if (!sameName) return false;
  if (block.container == null) return true;
  return row.suite === block.container || (block.dataDriven && row.suite.startsWith(`${block.container} [`));
}

const RESULT_ORDER = ['fail', 'pass', 'compiled', 'skip'];
function combine(statuses) {
  for (const s of RESULT_ORDER) if (statuses.includes(s)) return s;
  return null;
}

// ---------------------------------------------------------------------------
// The report.
// ---------------------------------------------------------------------------

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

/**
 * Build the coverage report.
 *
 * @param {object} o
 * @param {string}   [o.root=cwd]            paths are relative to it
 * @param {string[]} o.sources               .ikt files or folders
 * @param {Array<string|object>} o.catalogs  catalog paths or parsed JSON
 * @param {Array<string|object>} [o.results] results files (or row arrays)
 * @param {string[]} [o.skipDirs]            folder names not scanned
 * @param {boolean}  [o.useStaleResults]     show results older than the sources anyway
 * @param {string[]} [o.strongCalls]         more call names that are assertions (`*` = any suffix)
 * @param {Array<string|RegExp>} [o.rawCalls] patterns for calls naming an action in a string
 * @param {string}   [o.baseline]            ratchet baseline file (see checkBaseline)
 * @param {string}   [o.exemptions]          why each baseline entry is exempt
 */
function coverage(o = {}) {
  const root = path.resolve(o.root || process.cwd());
  const problems = [];

  // catalogs
  const catalogs = (o.catalogs || []).map((c) => loadCatalog(c, { root }));
  if (!catalogs.length) throw new Error('no catalog: pass at least one action catalog or feature registry');
  const byId = new Map();
  for (const c of catalogs) {
    problems.push(...c.problems);
    for (const e of c.entries) {
      if (byId.has(e.id)) { problems.push(`${e.id}: in ${byId.get(e.id).catalog} and ${e.catalog} (ids must be unique across catalogs)`); continue; }
      byId.set(e.id, e);
    }
  }
  const entries = [...byId.values()];
  const knownGaps = catalogs.flatMap((c) => c.notCovered.map((n) => ({ ...n, catalog: c.label })));
  for (const g of knownGaps) if (byId.has(g.id)) problems.push(`${g.id}: listed as notCovered and as an entry in ${g.catalog}`);
  const children = new Map(entries.map((e) => [e.id, []]));
  for (const e of entries) {
    for (const p of e.parentIds) {
      if (!byId.has(p)) problems.push(`${e.id}: parent ${p} is not in any catalog`);
      else children.get(p).push(e.id);
    }
  }

  // sources
  const files = strength.iktFiles((o.sources || []).map((s) => path.resolve(root, s)), o.skipDirs || []);
  if (!files.length) problems.push(`no .ikt sources found in ${(o.sources || []).join(', ') || '(none given)'}`);
  const src = strength.analyseSources({
    files, root,
    callable: entries.filter((e) => e.callable),
    known: new Set(byId.keys()),
    strongCalls: o.strongCalls || [],
    defaultStrongCalls: o.defaultStrongCalls !== false,
    rawCalls: o.rawCalls || [],
  });
  const site = (b) => `${b.file}:${b.line}`;

  // results
  const resultFiles = [];
  let rows = [];
  for (const r of o.results || []) {
    const isPath = typeof r === 'string';
    const file = isPath ? path.resolve(root, r) : null;
    if (isPath && !fs.existsSync(file)) { resultFiles.push({ path: path.relative(root, file), exists: false, stale: true, rows: 0 }); continue; }
    const mtimeMs = isPath ? fs.statSync(file).mtimeMs : Date.now();
    const stale = mtimeMs < src.newestMtimeMs;
    let got = [];
    try { got = readResults(r, { root }); } catch (e) { problems.push(`results ${isPath ? path.relative(root, file) : '(object)'}: ${e.message}`); }
    resultFiles.push({ path: isPath ? path.relative(root, file) : '(object)', exists: true, stale, rows: got.length, mtime: new Date(mtimeMs).toISOString() });
    if (!stale || o.useStaleResults) rows = rows.concat(got);
  }
  const haveResults = resultFiles.some((f) => f.exists && (!f.stale || o.useStaleResults));

  // tags → entries
  const tagged = new Map();   // id → [block]
  const orphans = new Map();  // id → [site]
  for (const b of src.blocks) {
    for (const id of b.ids) {
      if (!byId.has(id)) { if (!orphans.has(id)) orphans.set(id, []); orphans.get(id).push(site(b)); continue; }
      if (!tagged.has(id)) tagged.set(id, []);
      tagged.get(id).push(b);
    }
  }
  for (const g of knownGaps) if (tagged.has(g.id) || orphans.has(g.id)) problems.push(`${g.id}: listed as notCovered, but ${site((tagged.get(g.id) || [])[0] || { file: (orphans.get(g.id) || ['?'])[0], line: '' }).replace(/:$/, '')} tags it`);

  // per entry, its own tests
  const own = new Map();
  for (const e of entries) {
    const blocks = tagged.get(e.id) || [];
    const tests = blocks.map((b) => {
      let verdict;
      if (e.callable) {
        const j = b.judged.get(e.id);
        verdict = !j ? 'weak' : j.strong ? 'strong' : j.refusalExact ? 'refusal-only' : 'weak';
      } else {
        verdict = b.strongAsserts.length ? 'strong' : 'weak';
      }
      const matched = rows.filter((r) => {
        if (e.kind && !(r.kind && e.kind.includes(r.kind))) return false;
        return r.ids ? false : rowMatches(r, b);
      });
      return {
        site: site(b), kind: b.kind, container: b.container, name: b.name, scenario: b.scenario, unit: b.unit,
        verdict, called: e.callable ? b.judged.has(e.id) : null,
        results: matched.map((r) => ({ suite: r.suite, name: r.name, status: r.status, kind: r.kind })),
      };
    });
    // Rows that name their ids count for the entry whatever the test is called.
    const idRows = rows.filter((r) => r.ids && r.ids.includes(e.id) && (!e.kind || (r.kind && e.kind.includes(r.kind))));
    const allRows = tests.flatMap((t) => t.results).concat(idRows.map((r) => ({ suite: r.suite, name: r.name, status: r.status, kind: r.kind })));
    const verdicts = tests.map((t) => t.verdict);
    own.set(e.id, {
      tagged: tests.length > 0,
      verdict: verdicts.includes('strong') ? 'strong' : verdicts.includes('refusal-only') ? 'refusal-only' : tests.length ? 'weak' : 'untested',
      tests,
      rows: allRows,
    });
  }

  // roll up parents
  const memo = new Map();
  const visiting = new Set();
  const judge = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) { problems.push(`${id}: parentIds form a cycle`); return { status: 'uncovered', strong: false, rows: [] }; }
    visiting.add(id);
    const mine = own.get(id);
    const kids = children.get(id) || [];
    let status;
    let isStrong;
    let rowsOf = mine.rows;
    if (!kids.length) {
      status = mine.tagged ? 'covered' : 'uncovered';
      isStrong = mine.verdict === 'strong';
    } else {
      const ks = kids.map(judge);
      const allCovered = ks.every((k) => k.status === 'covered');
      const anyCovered = ks.some((k) => k.status !== 'uncovered');
      status = allCovered ? 'covered' : (anyCovered || mine.tagged) ? 'partial' : 'uncovered';
      isStrong = allCovered && ks.every((k) => k.strong);
      if (!rowsOf.length) rowsOf = ks.flatMap((k) => k.rows);
    }
    visiting.delete(id);
    const out = { status, strong: isStrong, rows: rowsOf };
    memo.set(id, out);
    return out;
  };

  const report = { entries: [], orphans: [], knownGaps, problems };
  for (const e of entries) {
    const mine = own.get(e.id);
    const j = judge(e.id);
    const result = haveResults ? (combine(j.rows.map((r) => r.status)) || (mine.tagged || (children.get(e.id) || []).length ? 'not-run' : null)) : null;
    report.entries.push({
      id: e.id, name: e.name, catalog: e.catalog, categories: e.categories, parentIds: e.parentIds,
      children: children.get(e.id), kind: e.kind,
      status: j.status, strong: j.strong,
      // A parent that is not strong because of a child says so, rather than
      // repeating its own verdict.
      verdict: j.strong ? 'strong' : (children.get(e.id) || []).some((k) => !judge(k).strong) ? 'weak-child' : mine.verdict,
      inScenario: mine.tests.some((t) => t.scenario),
      tests: mine.tests,
      result,
    });
  }
  report.orphans = [...orphans.entries()].map(([id, sites]) => ({ id, sites })).sort((a, b) => a.id.localeCompare(b.id));

  const E = report.entries;
  const count = (f) => E.filter(f).length;
  report.summary = {
    entries: E.length,
    covered: count((e) => e.status === 'covered'),
    partial: count((e) => e.status === 'partial'),
    uncovered: count((e) => e.status === 'uncovered'),
    strong: count((e) => e.strong),
    weak: count((e) => e.status !== 'uncovered' && !e.strong),
    scenarioGaps: count((e) => e.status !== 'uncovered' && !e.inScenario && !(e.children || []).length),
    orphans: report.orphans.length,
    knownGaps: knownGaps.length,
  };
  report.summary.coveragePercent = pct(report.summary.covered, E.length);
  report.summary.strongPercent = pct(report.summary.strong, E.length);
  if (haveResults) {
    report.summary.results = {};
    for (const s of ['pass', 'fail', 'skip', 'compiled', 'not-run']) report.summary.results[s] = count((e) => e.result === s);
  }
  report.catalogs = catalogs.map((c) => ({ path: c.label, type: c.type, entries: c.entries.length, notCovered: c.notCovered.length }));
  report.sources = {
    files: files.length,
    tests: src.blocks.length,
    tagged: src.blocks.filter((b) => b.ids.length).length,
    newestMtime: src.newestMtimeMs ? new Date(src.newestMtimeMs).toISOString() : null,
  };
  report.results = { files: resultFiles, used: haveResults, rows: rows.length };
  if (o.baseline) report.baseline = checkBaseline(report, path.resolve(root, o.baseline), o.exemptions ? path.resolve(root, o.exemptions) : null, { root });
  return report;
}

// ---------------------------------------------------------------------------
// The ratchet: a baseline of what is allowed to be short, and why.
// ---------------------------------------------------------------------------

/**
 * The lists a baseline may hold, each computed from a report. Leaves only: a
 * parent's coverage and strength follow from its children's, so a parent falls
 * short exactly when one of its children (which is listed) does.
 */
const leaves = (r) => r.entries.filter((e) => !(e.children || []).length);
const RATCHET_LISTS = {
  uncovered: (r) => leaves(r).filter((e) => e.status !== 'covered').map((e) => e.id),
  notStrong: (r) => leaves(r).filter((e) => !e.strong).map((e) => e.id),
  notInScenario: (r) => leaves(r).filter((e) => !e.inScenario).map((e) => e.id),
};
const DEFAULT_LISTS = ['uncovered', 'notStrong'];
const BASELINE_COMMENT = 'Ratchet for `ikt coverage --baseline`: each list may only shrink. An entry that newly falls short fails; one that is now fine fails until it is taken off with `ikt coverage --write-baseline`. Why each entry is here: the exemptions file.';
const EXEMPTIONS_COMMENT = 'Why each baseline entry is exempt: reason (from `reasons` when that is given), notes, reviewBy (YYYY-MM-DD; a passed date fails). `ikt coverage --write-baseline` adds an empty record for a new entry and removes those no longer listed; `ikt coverage --exemptions-list [--due]` lists them.';

const today = () => new Date().toISOString().slice(0, 10);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Problems with the exemption records against a baseline, as strings. */
function exemptionProblems(baseline, exemptions, on = today()) {
  const out = [];
  const reasons = exemptions.reasons || null;
  for (const list of Object.keys(RATCHET_LISTS)) {
    if (!Array.isArray(baseline[list])) continue;
    const records = exemptions[list] || {};
    for (const id of baseline[list]) {
      const r = records[id];
      const at = `${list} ${id}`;
      if (!r) { out.push(`${at}: no exemption record (say why it is exempt)`); continue; }
      if (!r.reason) { out.push(`${at}: no reason`); continue; }
      if (reasons && !reasons[r.reason]) out.push(`${at}: unknown reason "${r.reason}" (one of ${Object.keys(reasons).join(', ')})`);
      if (!String(r.notes || '').trim()) out.push(`${at}: no notes`);
      if (!isDate(r.reviewBy)) out.push(`${at}: reviewBy is not a date (YYYY-MM-DD)`);
      else if (r.reviewBy < on) out.push(`${at}: review was due ${r.reviewBy} (${r.reason}: ${r.notes || ''})`);
    }
    for (const id of Object.keys(records)) if (!baseline[list].includes(id)) out.push(`${list} ${id}: has a record but is not on the baseline — remove the record`);
  }
  return out;
}

/** Compare a report with a baseline file (and its exemptions). */
function checkBaseline(report, file, exemptionsFile, { root = process.cwd() } = {}) {
  const rel = (f) => path.relative(root, f) || f;
  if (!fs.existsSync(file)) return { file: rel(file), exists: false, regressions: [], fixed: [], problems: [`baseline ${rel(file)} does not exist (write it with --write-baseline)`] };
  const baseline = readJson(file);
  const regressions = [];
  const fixed = [];
  for (const [list, compute] of Object.entries(RATCHET_LISTS)) {
    if (!Array.isArray(baseline[list])) continue;
    const now = new Set(compute(report));
    const was = new Set(baseline[list]);
    for (const id of now) if (!was.has(id)) regressions.push({ list, id });
    for (const id of was) if (!now.has(id)) fixed.push({ list, id });
  }
  const problems = [];
  if (exemptionsFile) {
    if (!fs.existsSync(exemptionsFile)) problems.push(`exemptions ${rel(exemptionsFile)} does not exist (--write-baseline creates it)`);
    else problems.push(...exemptionProblems(baseline, readJson(exemptionsFile)));
  }
  return { file: rel(file), exists: true, exemptions: exemptionsFile ? rel(exemptionsFile) : null, regressions, fixed, problems };
}

/**
 * Write the baseline from a report (the lists already in the file, else `lists`),
 * and bring the exemptions in step: an empty record for each new entry, none for
 * an entry no longer listed. Returns { baseline, added, dropped }.
 */
function writeBaseline(report, file, { exemptionsFile = null, lists = null, on = today() } = {}) {
  const prev = fs.existsSync(file) ? readJson(file) : {};
  const use = lists || Object.keys(RATCHET_LISTS).filter((l) => Array.isArray(prev[l]));
  const names = use.length ? use : DEFAULT_LISTS;
  const baseline = { _comment: prev._comment || BASELINE_COMMENT };
  for (const l of names) {
    if (!RATCHET_LISTS[l]) throw new Error(`unknown baseline list ${l} (one of ${Object.keys(RATCHET_LISTS).join(', ')})`);
    baseline[l] = [...new Set(RATCHET_LISTS[l](report))].sort();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(baseline, null, 2) + '\n');
  const added = [];
  const dropped = [];
  if (exemptionsFile) {
    const was = fs.existsSync(exemptionsFile) ? readJson(exemptionsFile) : {};
    const next = { _comment: was._comment || EXEMPTIONS_COMMENT };
    if (was.reasons) next.reasons = was.reasons;
    for (const l of names) {
      next[l] = {};
      const old = was[l] || {};
      for (const id of baseline[l]) {
        if (old[id]) next[l][id] = old[id];
        else { next[l][id] = { reason: null, notes: '', listedAt: on, reviewBy: null }; added.push(`${l} ${id}`); }
      }
      for (const id of Object.keys(old)) if (!next[l][id]) dropped.push(`${l} ${id}`);
    }
    fs.writeFileSync(exemptionsFile, JSON.stringify(next, null, 2) + '\n');
  }
  return { baseline, added, dropped };
}

/** Exemption records as rows, soonest review first; `due` = review by `within` days or undecided. */
function exemptionRows(baselineFile, exemptionsFile, { within = 14, on = today() } = {}) {
  const baseline = readJson(baselineFile);
  const exemptions = fs.existsSync(exemptionsFile) ? readJson(exemptionsFile) : {};
  const soon = addDays(on, within);
  const rows = [];
  for (const list of Object.keys(RATCHET_LISTS)) {
    for (const id of baseline[list] || []) {
      const r = (exemptions[list] || {})[id] || {};
      rows.push({ list, id, ...r, due: !r.reason || !isDate(r.reviewBy) || r.reviewBy <= soon });
    }
  }
  return rows.sort((a, b) => String(a.reviewBy || '').localeCompare(String(b.reviewBy || '')) || a.list.localeCompare(b.list) || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// Gates and output.
// ---------------------------------------------------------------------------

/**
 * Gate failures, as strings (empty = pass).
 *   strict               orphan tags and catalog/source problems fail
 *   minCoverage / minStrong   floors, in percent
 *   requireFreshResults  results must be given, exist and be newer than the sources
 * A baseline in the report always gates: a regression, an entry that should come
 * off it, or an exemption problem fails.
 */
function gate(report, { strict = false, minCoverage = null, minStrong = null, requireFreshResults = false } = {}) {
  const f = [];
  if (strict && report.orphans.length) f.push(`${report.orphans.length} orphan tag(s): ${report.orphans.map((o) => o.id).join(', ')}`);
  if (strict && report.problems.length) f.push(`${report.problems.length} problem(s) in the catalogs or sources`);
  if (minCoverage != null && report.summary.coveragePercent < minCoverage) f.push(`coverage ${report.summary.coveragePercent}% is below --min-coverage ${minCoverage}%`);
  if (minStrong != null && report.summary.strongPercent < minStrong) f.push(`strong coverage ${report.summary.strongPercent}% is below --min-strong ${minStrong}%`);
  if (requireFreshResults && !report.results.files.some((x) => x.exists && !x.stale)) f.push('no fresh results (missing, or older than the newest .ikt source)');
  const b = report.baseline;
  if (b) {
    if (b.regressions.length) f.push(`${b.regressions.length} new shortfall(s) not on the baseline: ${b.regressions.map((r) => `${r.list} ${r.id}`).join(', ')}`);
    if (b.fixed.length) f.push(`${b.fixed.length} baseline entr${b.fixed.length === 1 ? 'y is' : 'ies are'} now fine — take ${b.fixed.length === 1 ? 'it' : 'them'} off with --write-baseline: ${b.fixed.map((r) => `${r.list} ${r.id}`).join(', ')}`);
    if (b.problems.length) f.push(`${b.problems.length} baseline/exemption problem(s)`);
  }
  report.gate = { failures: f };
  return f;
}

/** The human-readable report. */
function format(report, { untestedOnly = false, strength: showWeak = false, scenarioGaps = false, title = 'IKT coverage' } = {}) {
  const s = report.summary;
  const out = [];
  const line = (x = '') => out.push(x);
  line(title);
  line('='.repeat(title.length));
  line(`Catalogs: ${report.catalogs.map((c) => `${c.path} (${c.entries} ${c.type === 'features' ? 'features' : 'actions'})`).join(', ')}`);
  line(`Sources:  ${report.sources.files} .ikt file(s), ${report.sources.tests} tests/scenarios, ${report.sources.tagged} tagged`);
  line('');
  line(`Entries:     ${s.entries}`);
  line(`Covered:     ${s.covered} (${s.coveragePercent}%)${s.partial ? `, ${s.partial} partial` : ''}`);
  line(`Strong:      ${s.strong} (${s.strongPercent}%) — a tagged test checks an outcome that can be wrong`);
  line(`Weak:        ${s.weak} — tagged, outcome never asserted${showWeak ? '' : ' (--strength lists them)'}`);
  line(`Uncovered:   ${s.uncovered}`);
  line(`Orphan tags: ${s.orphans}`);
  if (s.knownGaps) line(`Known gaps:  ${s.knownGaps} (notCovered, with a reason)`);
  const rf = report.results.files;
  if (rf.length) {
    for (const f of rf) {
      if (!f.exists) line(`Results:     ${f.path} — missing`);
      else if (f.stale && !report.results.used) line(`Results:     ${f.path} — STALE (older than the newest .ikt source), not shown`);
      else line(`Results:     ${f.path} — ${f.rows} row(s)${f.stale ? ' (stale, shown anyway)' : ''}`);
    }
    if (s.results) line(`Last run:    ${s.results.pass} passed, ${s.results.fail} failed, ${s.results.skip} skipped${s.results.compiled ? `, ${s.results.compiled} compiled only` : ''}, ${s.results['not-run']} not run`);
  }

  const byCat = new Map();
  if (!untestedOnly) {
    for (const e of report.entries) for (const c of (e.categories.length ? e.categories : ['(none)'])) {
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c).push(e);
    }
    if (byCat.size > 1) {
      line('');
      line('By category (strong / covered / entries):');
      const w = Math.max(...[...byCat.keys()].map((k) => k.length));
      for (const [c, es] of [...byCat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const strongN = es.filter((e) => e.strong).length;
        const p = Math.round((strongN / es.length) * 20);
        line(`  ${c.padEnd(w)} ${'█'.repeat(p)}${'░'.repeat(20 - p)} ${strongN}/${es.filter((e) => e.status === 'covered').length}/${es.length}`);
      }
    }
  }
  const unc = report.entries.filter((e) => e.status !== 'covered');
  if (unc.length) {
    line('');
    line(`Not covered (${unc.length}):`);
    for (const e of unc) line(`  ${e.status === 'partial' ? 'partial  ' : 'uncovered'} ${e.id}${e.status === 'partial' ? ` — ${e.children.filter((k) => (report.entries.find((x) => x.id === k) || {}).status !== 'covered').join(', ')} not covered` : ''}`);
  }
  if (showWeak) {
    const weak = report.entries.filter((e) => e.status !== 'uncovered' && !e.strong);
    if (weak.length) {
      line('');
      line(`Weakly checked (${weak.length}) — tagged, but no tagged test checks an outcome:`);
      const notStrong = (id) => { const x = report.entries.find((y) => y.id === id); return x && !x.strong; };
      for (const e of weak) {
        line(`  ${e.verdict.padEnd(12)} ${e.id}${e.verdict === 'weak-child' ? ` — not strong: ${e.children.filter(notStrong).join(', ')}` : ''}`);
        if (e.verdict === 'weak-child') continue;
        for (const t of e.tests.slice(0, 3)) line(`      at ${t.site}  ${t.container ? `${t.container} › ` : ''}${t.name}${t.called === false ? ' (tag only)' : ''}`);
      }
    }
  }
  if (scenarioGaps) {
    const gaps = report.entries.filter((e) => e.status !== 'uncovered' && !e.inScenario && !(e.children || []).length);
    if (gaps.length) { line(''); line(`In no scenario (${gaps.length}): ${gaps.map((e) => e.id).join(', ')}`); }
  }
  if (report.results.used && !untestedOnly) {
    const bad = report.entries.filter((e) => e.result === 'fail' || e.result === 'not-run');
    if (bad.length) {
      line('');
      line('Last run, not passing:');
      for (const e of bad) line(`  ${e.result.padEnd(8)} ${e.id}`);
    }
  }
  if (report.orphans.length) {
    line('');
    line(`Orphan tags (${report.orphans.length}) — a test names an id no catalog has (renamed or removed?):`);
    for (const o of report.orphans) { line(`  [${o.id}]`); for (const st of o.sites) line(`      at ${st}`); }
  }
  if (report.problems.length) {
    line('');
    line(`Problems (${report.problems.length}):`);
    for (const p of report.problems) line(`  ${p}`);
  }
  const b = report.baseline;
  if (b) {
    line('');
    line(`Baseline ${b.file}: ${b.regressions.length} new shortfall(s), ${b.fixed.length} to take off${b.problems.length ? `, ${b.problems.length} problem(s)` : ''}`);
    for (const r of b.regressions) line(`  new       ${r.list} ${r.id}`);
    for (const r of b.fixed) line(`  now fine  ${r.list} ${r.id}`);
    for (const p of b.problems) line(`  ${p}`);
  }
  if (report.gate && report.gate.failures.length) {
    line('');
    line(`✗ coverage gate failed: ${report.gate.failures.join('; ')}`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Command line (bin/ikt.js `coverage` calls main).
// ---------------------------------------------------------------------------

const USAGE = `ikt coverage — what the .ikt tests cover, against a catalog (docs/IKT-COVERAGE-GUIDE.md)

  ikt coverage [project|dir] [options]

  With no --source/--catalog, the settings come from the project's ikt.project.js
  (its \`coverage\` block); options given here override them.

  --source DIR|FILE      .ikt sources (repeatable)
  --catalog FILE         an action catalog or feature registry (repeatable)
  --results FILE         last run's results: IKT run JSON or JUnit XML (repeatable)
  --json                 the whole report as JSON
  --untested-only        only what is not covered, orphans and problems
  --strength             list what is covered but only weakly checked
  --scenario-gaps        list what no scenario covers
  --strict               fail on orphan tags and catalog/source problems
  --min-coverage N       fail below N% covered
  --min-strong N         fail below N% strong
  --require-fresh-results   fail when the results are missing or older than the sources
  --use-stale-results    show results even when older than the sources
  --baseline FILE        ratchet: fail when something newly falls short, or is now fine
  --exemptions FILE      why each baseline entry is exempt (checked with --baseline)
  --write-baseline       write the baseline (and exemption records) from this tree
  --exemptions-list [--due]  list the exemption records (--due: review within 14 days)
`;

function parseArgs(argv) {
  const o = { sources: [], catalogs: [], results: [], positional: [] };
  const num = (flag, v) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`${flag} expects a percentage, e.g. ${flag} 90`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    switch (a) {
      case '--source': o.sources.push(next()); break;
      case '--catalog': o.catalogs.push(next()); break;
      case '--results': o.results.push(next()); break;
      case '--json': o.json = true; break;
      case '--untested-only': o.untestedOnly = true; break;
      case '--strength': o.strength = true; break;
      case '--scenario-gaps': o.scenarioGaps = true; break;
      case '--strict': o.strict = true; break;
      case '--min-coverage': o.minCoverage = num(a, next()); break;
      case '--min-strong': o.minStrong = num(a, next()); break;
      case '--require-fresh-results': o.requireFreshResults = true; break;
      case '--use-stale-results': o.useStaleResults = true; break;
      case '--baseline': o.baseline = next(); break;
      case '--exemptions': o.exemptions = next(); break;
      case '--write-baseline': o.writeBaseline = true; break;
      case '--exemptions-list': o.exemptionsList = true; break;
      case '--due': o.due = true; break;
      case '-h': case '--help': o.help = true; break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
        o.positional.push(a);
    }
  }
  return o;
}

/**
 * Run the command. Returns the exit code: 0 pass, 1 gate failure, 2 usage error.
 * `loadProject(arg)` (optional) gives a project's config { root, coverage } when no
 * sources/catalogs are passed.
 */
function main(argv, { log = console.log, error = console.error, loadProject = null, cwd = process.cwd() } = {}) {
  let a;
  try { a = parseArgs(argv); } catch (e) { error(`ikt coverage: ${e.message}`); return 2; }
  if (a.help) { log(USAGE); return 0; }
  let root = cwd;
  let cfg = {};
  if (!a.sources.length || !a.catalogs.length) {
    let project = null;
    try { project = loadProject ? loadProject(a.positional[0]) : null; } catch (e) { error(`ikt coverage: ${e.message}`); return 2; }
    if (project && project.coverage) { root = project.root; cfg = project.coverage; }
    else if (!a.sources.length && !a.catalogs.length) { error('ikt coverage: give --source and --catalog, or run it in a project whose ikt.project.js has a `coverage` block\n'); log(USAGE); return 2; }
  }
  const pick = (k) => (a[k] != null ? a[k] : cfg[k]);
  const opts = {
    root,
    sources: a.sources.length ? a.sources.map((s) => path.resolve(cwd, s)) : [].concat(cfg.sources || []),
    catalogs: a.catalogs.length ? a.catalogs.map((s) => path.resolve(cwd, s)) : [].concat(cfg.catalogs || []),
    results: a.results.length ? a.results.map((s) => path.resolve(cwd, s)) : [].concat(cfg.results || []),
    skipDirs: cfg.skipDirs, strongCalls: cfg.strongCalls, rawCalls: cfg.rawCalls, defaultStrongCalls: cfg.defaultStrongCalls,
    useStaleResults: pick('useStaleResults'),
    baseline: a.baseline ? path.resolve(cwd, a.baseline) : cfg.baseline,
    exemptions: a.exemptions ? path.resolve(cwd, a.exemptions) : cfg.exemptions,
  };
  if (!opts.sources.length || !opts.catalogs.length) { error('ikt coverage: need at least one --source and one --catalog'); return 2; }

  if (a.exemptionsList) {
    if (!opts.baseline || !opts.exemptions) { error('ikt coverage: --exemptions-list needs --baseline and --exemptions'); return 2; }
    let rows = exemptionRows(path.resolve(root, opts.baseline), path.resolve(root, opts.exemptions));
    if (a.due) rows = rows.filter((r) => r.due);
    if (a.json) { log(JSON.stringify(rows, null, 2)); return 0; }
    if (!rows.length) { log(a.due ? 'nothing due for review' : 'no exemptions'); return 0; }
    for (const r of rows) {
      log(`${r.reviewBy || '----------'}  ${String(r.reason || '(none)').padEnd(18)} ${r.list.padEnd(13)} ${r.id}`);
      if (r.notes) log(`            ${r.notes}`);
    }
    return 0;
  }

  let report;
  const forWrite = { ...opts, baseline: undefined };
  try { report = coverage(a.writeBaseline ? forWrite : opts); } catch (e) { error(`ikt coverage: ${e.message}`); return 2; }
  if (a.writeBaseline) {
    if (!opts.baseline) { error('ikt coverage: --write-baseline needs --baseline FILE (or coverage.baseline in ikt.project.js)'); return 2; }
    const file = path.resolve(root, opts.baseline);
    const { baseline, added, dropped } = writeBaseline(report, file, { exemptionsFile: opts.exemptions ? path.resolve(root, opts.exemptions) : null });
    log(`wrote ${path.relative(cwd, file) || file}: ${Object.entries(baseline).filter(([k]) => k !== '_comment').map(([k, v]) => `${v.length} ${k}`).join(', ')}`);
    for (const d of dropped) log(`  record removed (no longer on the baseline): ${d}`);
    if (added.length) {
      log(`  ${added.length} new exemption record(s) need a reason, notes and a review date:`);
      for (const x of added) log(`    ${x}`);
    }
    return 0;
  }
  const failures = gate(report, {
    strict: pick('strict'), minCoverage: pick('minCoverage'), minStrong: pick('minStrong'),
    requireFreshResults: pick('requireFreshResults'),
  });
  if (a.json) log(JSON.stringify(report, null, 2));
  else log(format(report, { untestedOnly: a.untestedOnly, strength: a.strength, scenarioGaps: a.scenarioGaps, title: cfg.title || 'IKT coverage' }));
  return failures.length ? 1 : 0;
}

module.exports = {
  coverage, loadCatalog, readResults, gate, format, main, USAGE,
  checkBaseline, writeBaseline, exemptionRows, exemptionProblems, RATCHET_LISTS,
};
