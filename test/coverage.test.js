'use strict';
// tools/coverage (`ikt coverage`): coverage from the [ids] on .ikt tests, measured
// against action catalogs and feature registries; strength; parents; results;
// gates; the baseline ratchet; the command line. Each case writes a small project
// into a temporary folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cov = require('../tools/coverage');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); failures++; }
}

let n = 0;
function project(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ikt-coverage-${n++}-`));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  }
  return dir;
}
const byId = (report) => new Map(report.entries.map((e) => [e.id, e]));
const run = (dir, opts = {}) => cov.coverage({ root: dir, sources: ['ikt'], catalogs: ['catalog.json'], ...opts });

console.log('coverage:');

// --- an action catalog: tags, strength through calls -----------------------------
const ACTIONS = [
  { id: 'items-create', method: 'POST' },
  { id: 'items-get', method: 'GET' },
  { id: 'items-list', method: 'GET' },
  { id: 'items-delete', method: 'DELETE' },
  { id: 'items-move', method: 'POST' },
  { id: 'items-share', method: 'POST' },
  { id: 'items-tidy', method: 'POST' },
  { id: 'items-never', method: 'GET' },
];
{
  const dir = project({
    'catalog.json': ACTIONS,
    'ikt/items.ikt': `
# A comment with [items-bogus] in brackets is not a tag.
suite items {
  state id

  before {
    state.id = client.items.itemsCreate({ title: "x" }).id
  }

  test "weak: only that something came back" [items-list] {
    res = client.items.itemsList()
    assert.isObject(res)
  }

  test "create is verified by reading it back" [items-create, items-get] {
    made = client.items.itemsCreate({ title: "a" })
    got = client.items.itemsGet(made.id)
    assert.equal(got.title, "a")
  }

  test "a different write closes the window" [items-move] {
    client.items.itemsMove(state.id, "b")
    client.items.itemsShare(state.id)
    assert.equal(1, 1)
  }

  test "refused with an exact status" [items-delete] {
    assert.throws "no such item" {
      client.items.itemsDelete("nope")
    } catch (err) {
      assert.statusError(err, 404)
    }
  }

  test "a guarded assertion is weak" [items-share] {
    res = client.items.itemsShare(state.id)
    if state.id {
      assert.equal(res.shared, true)
    }
  }

  test "tag only" [items-tidy] {
    assert.equal(1, 1)
  }

  test "an array in the body is not a tag" [items-get] {
    xs = [items-never]
    res = client.items.itemsGet(state.id)
    assert.ok(res.title == "x")
  }
}
`,
  });
  const r = run(dir);
  const e = byId(r);
  check('actions: no problems', r.problems.length === 0, r.problems);
  check('actions: a tagged action is covered', e.get('items-list').status === 'covered');
  check('actions: an untagged one is uncovered', e.get('items-never').status === 'uncovered');
  check('actions: isObject after the call is weak', e.get('items-list').verdict === 'weak', e.get('items-list').verdict);
  check('actions: create → get → equal makes the create strong (read-back)', e.get('items-create').verdict === 'strong');
  check('actions: …and the get', e.get('items-get').strong === true);
  check('actions: a different write between the call and the assertion leaves it weak', e.get('items-move').verdict === 'weak', e.get('items-move').verdict);
  check('actions: assert.throws + statusError is refusal-only', e.get('items-delete').verdict === 'refusal-only', e.get('items-delete').verdict);
  check('actions: an assertion inside `if state.…` is weak', e.get('items-share').verdict === 'weak');
  check('actions: tagged but never called is weak (tag only)', e.get('items-tidy').verdict === 'weak' && e.get('items-tidy').tests[0].called === false);
  check('actions: no orphans (a comment and an array literal are not tags)', r.orphans.length === 0, r.orphans);
  check('actions: summary', r.summary.entries === 8 && r.summary.covered === 7 && r.summary.strong === 2 && r.summary.coveragePercent === 87.5, r.summary);
  check('actions: a test site is file:line', e.get('items-list').tests[0].site === 'ikt/items.ikt:10', e.get('items-list').tests[0].site);
  check('actions: a test is named with its suite', e.get('items-list').tests[0].container === 'items');
}

// --- binding read later, raw calls, strong calls ---------------------------------------
{
  const dir = project({
    'catalog.json': { actions: [{ id: 'a-make', method: 'POST' }, { id: 'b-write', method: 'POST' }, { id: 'c-raw', method: 'GET' }, { id: 'd-store', method: 'POST', callName: 'storeIt' }] },
    'ikt/t.ikt': `
suite t {
  test "a later assertion that reads the call's result" [a-make] {
    made = client.x.aMake()
    client.x.bWrite()
    assert.equal(made.ok, true)
  }
  test "a raw call names its action in a string" [c-raw] {
    res = http.readAction("c-raw", {})
    assert.equal(res.n, 1)
  }
  test "a call that is an assertion" [d-store] {
    client.x.storeIt()
    store.assertSaved("x")
  }
}
`,
  });
  const e = byId(run(dir, { rawCalls: ['\\bhttp\\.readAction\\(\\s*"([a-z-]+)"'] }));
  check('binding: an assertion reading the result after another write still verifies it', e.get('a-make').strong);
  check('rawCalls: a call found by pattern is judged like a client call', e.get('c-raw').strong, e.get('c-raw'));
  check('strongCalls: store.assert* is an assertion; callName names the method', e.get('d-store').strong);
  const e2 = byId(run(dir));
  check('rawCalls: without the pattern, the raw call is not seen (tag only)', e2.get('c-raw').verdict === 'weak');
}

// --- a feature registry: units, native units, scenarios, steps, parents --------------
const REGISTRY = {
  version: 1,
  features: [
    { featureId: 'parsing', shortName: 'Parsing', description: '', categories: ['core'], parentIds: [] },
    { featureId: 'parse-numbers', shortName: 'Numbers', description: '', categories: ['core'], parentIds: ['parsing'] },
    { featureId: 'parse-dates', shortName: 'Dates', description: '', categories: ['core'], parentIds: ['parsing'] },
    { featureId: 'exporting', shortName: 'Exporting', description: '', categories: ['io'], parentIds: [] },
    { featureId: 'export-csv', shortName: 'CSV', description: '', categories: ['io'], parentIds: ['exporting'] },
    { featureId: 'export-json', shortName: 'JSON', description: '', categories: ['io'], parentIds: ['exporting'] },
    { featureId: 'sharing', shortName: 'Sharing', description: '', categories: ['io'], parentIds: [] },
    { featureId: 'share-link', shortName: 'Links', description: '', categories: ['io'], parentIds: ['sharing'] },
    { featureId: 'native-maths', shortName: 'Native maths', description: '', categories: ['native'], parentIds: [] },
    { featureId: 'flows', shortName: 'Flows', description: '', categories: ['scenario'], parentIds: [] },
    { featureId: 'data-rows', shortName: 'Data rows', description: '', categories: ['scenario'], parentIds: [] },
    { featureId: 'test', shortName: 'A reserved word as an id', description: '', categories: ['core'], parentIds: [] },
  ],
  notCovered: [{ id: 'printing', why: 'no printer here' }],
};
const FEATURE_SOURCES = {
  'ikt/units.ikt': `
unit "parse" {
  require p from "./p"
  test "numbers" [parse-numbers, test] {
    assert.equal(p.num("1"), 1)
  }
  test "dates, weakly" [parse-dates] {
    d = p.date("2026-01-01")
    assert.ok(d)
  }
  test "csv by a predicate" [
    export-csv,
  ] {
    assert.ok(p.isCsv("a,b"))
  }
  test "json, only something came back" [export-json] {
    assert.isObject(p.json())
  }
  test "untagged" {
    assert.equal(1, 1)
  }
}

unit "Maths" {
  swift "Maths"
  test "adds" [native-maths] {
    expect Int add(a: 1, b: 2) == 3
  }
}
`,
  'ikt/steps.ikt': `
step "it is shown" (x) {
  assert.equal(x, "shown")
}
`,
  'ikt/flow.ikt': `
@smoke
scenario "A flow" [flows] {
  given { x = "shown" }
  then "it is shown" (x)
}

scenario "Rows" [data-rows] with (a, b) [
  ("one", "one"),
  ("two", "two"),
] {
  then { assert.equal(a, b) }
}
`,
};
{
  const dir = project({ 'catalog.json': REGISTRY, ...FEATURE_SOURCES });
  const r = run(dir);
  const e = byId(r);
  check('features: no problems', r.problems.length === 0, r.problems);
  check('features: a unit test\'s [ids] cover', e.get('parse-numbers').status === 'covered');
  check('features: a reserved word is an id', e.get('test').status === 'covered');
  check('features: an unconditional strong assertion makes it strong', e.get('parse-numbers').strong);
  check('features: ok(value) is weak', !e.get('parse-dates').strong, e.get('parse-dates').verdict);
  check('features: a wrapped list with a trailing comma; ok(predicate(…)) is strong', e.get('export-csv').status === 'covered' && e.get('export-csv').strong);
  check('features: isObject is weak', !e.get('export-json').strong);
  check('features: a native unit\'s expect is strong', e.get('native-maths').strong && e.get('native-maths').tests[0].container === 'Maths');
  check('features: a step\'s assertion counts for the scenario that calls it', e.get('flows').strong && e.get('flows').inScenario);
  check('features: a data-driven scenario\'s ids (rows are not tags)', e.get('data-rows').status === 'covered' && r.orphans.length === 0, r.orphans);
  check('parents: all children covered → covered', e.get('parsing').status === 'covered');
  check('parents: strong only when every child is', !e.get('parsing').strong && e.get('parsing').verdict !== 'strong');
  check('parents: no child covered and not tagged → uncovered', e.get('sharing').status === 'uncovered');
  check('parents: exporting covered, not strong (json is weak)', e.get('exporting').status === 'covered' && !e.get('exporting').strong);
  check('notCovered: known gaps are listed, not counted', r.summary.knownGaps === 1 && r.summary.entries === 12);
  check('summary: covered / partial / uncovered', r.summary.covered === 10 && r.summary.partial === 0 && r.summary.uncovered === 2, r.summary);
}
{
  // partial: one child covered; a tagged parent whose child is not
  const reg = JSON.parse(JSON.stringify(REGISTRY));
  reg.features.push({ featureId: 'share-file', shortName: 'Files', description: '', categories: ['io'], parentIds: ['sharing'] });
  const dir = project({
    'catalog.json': reg,
    ...FEATURE_SOURCES,
    'ikt/share.ikt': 'unit "s" {\n  require s from "./s"\n  test "file" [share-file] {\n    assert.equal(s.file(), 1)\n  }\n  test "the parent itself" [sharing] {\n    assert.equal(s.any(), 1)\n  }\n}\n',
  });
  const e = byId(run(dir));
  check('parents: one child covered → partial', e.get('sharing').status === 'partial');
  check('parents: its own tag does not make up for the uncovered child', e.get('sharing').status !== 'covered' && e.get('share-link').status === 'uncovered');
}

// --- catalog problems and orphans -------------------------------------------------------
{
  const dir = project({
    'catalog.json': { version: 1, features: [{ featureId: 'a', parentIds: ['nope'] }, { featureId: 'b', parentIds: ['c'] }, { featureId: 'c', parentIds: ['b'] }, { shortName: 'no id' }], notCovered: [{ id: 'z' }, { id: 'a', why: 'x' }] },
    'more.json': [{ id: 'a' }],
    'ikt/t.ikt': 'unit "u" {\n  require m from "./m"\n  test "t" [a, ghost] {\n    assert.equal(m.x(), 1)\n  }\n  test "u" [ghost] {\n    assert.equal(m.x(), 1)\n  }\n}\n',
  });
  const r = cov.coverage({ root: dir, sources: ['ikt'], catalogs: ['catalog.json', 'more.json'] });
  const has = (re) => r.problems.some((p) => re.test(p));
  check('problems: an entry with no id', has(/has no featureId/));
  check('problems: a parent that does not exist', has(/parent nope is not in any catalog/));
  check('problems: an id in two catalogs', has(/a: in catalog\.json and more\.json/));
  check('problems: a parentIds cycle', has(/cycle/));
  check('problems: notCovered without why', has(/notCovered entry needs id and why/));
  check('problems: notCovered that is also an entry', has(/listed as notCovered and as an entry/));
  check('orphans: an id no catalog has, with every site', r.orphans.length === 1 && r.orphans[0].id === 'ghost' && r.orphans[0].sites.length === 2, r.orphans);
  const f = cov.gate(r, { strict: true });
  check('gate: --strict fails on orphans and problems', f.length === 2, f);
  check('gate: without --strict they are reported, not failed', cov.gate(r, {}).length === 0);
}

// --- results -------------------------------------------------------------------------
{
  const dir = project({ 'catalog.json': REGISTRY, ...FEATURE_SOURCES });
  const later = (rel, text) => { const p = path.join(dir, rel); fs.writeFileSync(p, text); const t = new Date(Date.now() + 60000); fs.utimesSync(p, t, t); return rel; };
  const json = later('results.json', JSON.stringify({ tests: [
    { suite: 'parse', name: 'numbers', status: 'pass' },
    { suite: 'parse', name: 'dates, weakly', status: 'fail', error: 'x' },
    { suite: 'Rows [one, one]', name: 'Rows [one, one]', status: 'pass' },
    { suite: 'Rows [two, two]', name: 'Rows [two, two]', status: 'pass' },
    { suite: 'whatever', name: 'renamed in the run', status: 'skip', ids: ['export-json'] },
    { suite: 'Maths', name: 'adds', status: 'compiled', kind: 'kotlin' },
  ] }));
  const r = run(dir, { results: [json] });
  const e = byId(r);
  check('results: used when newer than the sources', r.results.used && r.results.files[0].stale === false);
  check('results: matched by container and name', e.get('parse-numbers').result === 'pass');
  check('results: a failure', e.get('parse-dates').result === 'fail');
  check('results: a data-driven scenario\'s rows match its name', e.get('data-rows').result === 'pass');
  check('results: a row with ids counts for them, whatever it is called', e.get('export-json').result === 'skip');
  check('results: compiled', e.get('native-maths').result === 'compiled');
  check('results: a tagged test with no row is not-run', e.get('flows').result === 'not-run');
  check('results: a parent with no row of its own takes its children\'s', e.get('parsing').result === 'fail');
  check('results: summary counts', r.summary.results && r.summary.results.fail >= 1 && r.summary.results['not-run'] >= 1, r.summary.results);

  // kind: only rows of that kind count
  const reg = JSON.parse(JSON.stringify(REGISTRY));
  reg.features.find((f) => f.featureId === 'native-maths').kind = 'swift';
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(reg));
  const t = new Date(Date.now() - 60000); fs.utimesSync(path.join(dir, 'catalog.json'), t, t);
  check('results: an entry\'s kind filters the rows', byId(run(dir, { results: [json] })).get('native-maths').result === 'not-run');

  // JUnit, with ikt.ids
  const xml = later('units.xml', '<?xml version="1.0"?>\n<testsuites><testsuite name="parse"><testcase classname="parse" name="numbers" time="0.1"/>'
    + '<testcase classname="other" name="x" time="0"><properties><property name="ikt.ids" value="export-csv"/></properties><failure message="no">no</failure></testcase></testsuite></testsuites>\n');
  const e3 = byId(run(dir, { results: [xml] }));
  check('results: JUnit by classname and name', e3.get('parse-numbers').result === 'pass');
  check('results: JUnit <property name="ikt.ids">', e3.get('export-csv').result === 'fail');

  // getTestedActions() map
  const map = later('tested.json', JSON.stringify({ 'parse-dates': { suite: 'parse', test: 'dates, weakly', status: 'passed' } }));
  check('results: a getTestedActions() map', byId(run(dir, { results: [map] })).get('parse-dates').result === 'pass');

  // stale
  const old = path.join(dir, 'old.json');
  fs.writeFileSync(old, JSON.stringify([{ suite: 'parse', name: 'numbers', status: 'fail' }]));
  const past = new Date(Date.now() - 3600000); fs.utimesSync(old, past, past);
  const rs = run(dir, { results: ['old.json'] });
  check('results: older than the newest source → stale, not shown', !rs.results.used && rs.results.files[0].stale && byId(rs).get('parse-numbers').result === null);
  check('results: --use-stale-results shows them', byId(run(dir, { results: ['old.json'], useStaleResults: true })).get('parse-numbers').result === 'fail');
  check('gate: --require-fresh-results fails on stale results', cov.gate(rs, { requireFreshResults: true }).length === 1);
  check('gate: …and on none', cov.gate(run(dir), { requireFreshResults: true }).length === 1);
  check('results: a missing file is reported', run(dir, { results: ['nope.json'] }).results.files[0].exists === false);
}

// --- floors --------------------------------------------------------------------------
{
  const dir = project({ 'catalog.json': REGISTRY, ...FEATURE_SOURCES });
  const r = run(dir);
  check('gate: --min-coverage fails below the floor', cov.gate(r, { minCoverage: 90 }).length === 1 && cov.gate(r, { minCoverage: 80 }).length === 0, r.summary.coveragePercent);
  check('gate: --min-strong fails below the floor', cov.gate(r, { minStrong: 60 }).length === 1 && cov.gate(r, { minStrong: 40 }).length === 0, r.summary.strongPercent);
  const text = cov.format(r, { strength: true, scenarioGaps: true });
  check('format: names the counts', /Covered:\s+10 \(83\.3%\)/.test(text) && /Strong:/.test(text), text);
  check('format: --strength lists the weak, with sites', /weak\s+parse-dates/.test(text) && /at ikt\/units\.ikt:7/.test(text), text);
  check('format: a parent weak because of a child says which', /weak-child\s+parsing — not strong: parse-dates/.test(text), text);
  check('format: --untested-only leaves out the categories', !/By category/.test(cov.format(r, { untestedOnly: true })));
}

// --- the baseline ratchet --------------------------------------------------------------
{
  const dir = project({ 'catalog.json': REGISTRY, ...FEATURE_SOURCES });
  const base = path.join(dir, 'baseline.json');
  const ex = path.join(dir, 'exemptions.json');
  const w = cov.writeBaseline(run(dir), base, { exemptionsFile: ex, on: '2026-01-01' });
  check('baseline: written (leaves only)', JSON.stringify(w.baseline.uncovered) === '["share-link"]' && w.baseline.notStrong.includes('parse-dates') && !w.baseline.notStrong.includes('parsing'), w.baseline);
  check('baseline: an empty exemption record per entry', w.added.length === w.baseline.uncovered.length + w.baseline.notStrong.length);
  let r = run(dir, { baseline: 'baseline.json', exemptions: 'exemptions.json' });
  check('baseline: nothing new, nothing to take off', r.baseline.regressions.length === 0 && r.baseline.fixed.length === 0);
  check('exemptions: a record with no reason is a problem', r.baseline.problems.some((p) => /no reason/.test(p)) && cov.gate(r).length === 1, r.baseline.problems);

  const records = JSON.parse(fs.readFileSync(ex, 'utf8'));
  records.reasons = { later: { description: 'not yet', reviewDays: 90 } };
  for (const list of ['uncovered', 'notStrong']) for (const id of Object.keys(records[list])) Object.assign(records[list][id], { reason: 'later', notes: 'why', reviewBy: '2099-01-01' });
  records.notStrong['parse-dates'].reviewBy = '2020-01-01';
  records.uncovered['share-link'].reason = 'whim';
  records.notStrong.gone = { reason: 'later', notes: 'x', reviewBy: '2099-01-01' };
  fs.writeFileSync(ex, JSON.stringify(records));
  r = run(dir, { baseline: 'baseline.json', exemptions: 'exemptions.json' });
  const ps = r.baseline.problems;
  check('exemptions: a passed review date', ps.some((p) => /parse-dates: review was due 2020-01-01/.test(p)), ps);
  check('exemptions: a reason not in `reasons`', ps.some((p) => /unknown reason "whim"/.test(p)), ps);
  check('exemptions: a record for an id not on the baseline', ps.some((p) => /gone: has a record but is not on the baseline/.test(p)), ps);
  check('exemptions: --exemptions-list rows, due first', cov.exemptionRows(base, ex, { on: '2026-01-01' })[0].id === 'parse-dates');

  // a regression and a fix
  fs.appendFileSync(path.join(dir, 'ikt/units.ikt'), '\nunit "more" {\n  require p from "./p"\n  test "link" [share-link] {\n    assert.equal(p.link(), "l")\n  }\n}\n');
  fs.writeFileSync(path.join(dir, 'ikt/units.ikt'), fs.readFileSync(path.join(dir, 'ikt/units.ikt'), 'utf8').replace('assert.equal(p.num("1"), 1)', 'assert.isObject(p.num("1"))'));
  r = run(dir, { baseline: 'baseline.json' });
  check('baseline: newly weak is a regression', r.baseline.regressions.some((x) => x.list === 'notStrong' && x.id === 'parse-numbers'), r.baseline.regressions);
  check('baseline: newly fine must come off', r.baseline.fixed.some((x) => x.list === 'uncovered' && x.id === 'share-link'), r.baseline.fixed);
  check('gate: both fail', cov.gate(r).length === 2, cov.gate(r));
  const w2 = cov.writeBaseline(r, base, { exemptionsFile: ex });
  check('baseline: rewriting keeps the decided records, drops the stale, adds the new', w2.dropped.includes('uncovered share-link') && w2.dropped.includes('notStrong gone') && w2.added.includes('notStrong parse-numbers'), w2);
  check('baseline: a missing file is a problem', run(dir, { baseline: 'none.json' }).baseline.problems.length === 1);
}

// --- the command line -----------------------------------------------------------------
{
  const dir = project({
    'catalog.json': REGISTRY, ...FEATURE_SOURCES,
    'ikt.project.js': "module.exports = { name: 'p', tiers: [], coverage: { sources: ['ikt'], catalogs: ['catalog.json'], minCoverage: 90 } };\n",
  });
  const out = [];
  const io = { log: (x) => out.push(x), error: (x) => out.push(x), cwd: dir };
  const inventory = require('../runtime/inventory');
  const loadProject = (arg) => inventory.loadProject(path.resolve(dir, arg || '.'));
  check('cli: the project\'s coverage block, its floor failing → 1', cov.main([], { ...io, loadProject }) === 1 && /below --min-coverage 90%/.test(out.join('\n')), out.join('\n').slice(-300));
  out.length = 0;
  check('cli: a flag overrides the project (min 50) → 0', cov.main(['--min-coverage', '50'], { ...io, loadProject }) === 0, out.join('\n').slice(-300));
  out.length = 0;
  check('cli: --source/--catalog without a project, --json', cov.main(['--source', 'ikt', '--catalog', 'catalog.json', '--json'], io) === 0 && JSON.parse(out[0]).summary.entries === 12);
  out.length = 0;
  check('cli: nothing to read → usage, 2', cov.main([], { ...io, loadProject: () => null }) === 2);
  check('cli: an unknown option → 2', cov.main(['--nope'], io) === 2);
  check('cli: --min-coverage needs a number → 2', cov.main(['--min-coverage', 'lots'], io) === 2);
  out.length = 0;
  check('cli: --write-baseline', cov.main(['--source', 'ikt', '--catalog', 'catalog.json', '--baseline', 'b.json', '--exemptions', 'e.json', '--write-baseline'], io) === 0 && fs.existsSync(path.join(dir, 'b.json')) && fs.existsSync(path.join(dir, 'e.json')), out.join('\n'));
  out.length = 0;
  check('cli: --exemptions-list --due', cov.main(['--source', 'ikt', '--catalog', 'catalog.json', '--baseline', 'b.json', '--exemptions', 'e.json', '--exemptions-list', '--due'], io) === 0 && /share-link/.test(out.join('\n')), out.join('\n'));
}

if (failures) { console.error(`coverage: ${failures} failure(s)`); process.exit(1); }
console.log('coverage: all passed');
