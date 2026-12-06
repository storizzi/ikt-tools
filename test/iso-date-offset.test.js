'use strict';
// isoDate(offsetMs) — an ISO timestamp shifted from now.
//
// Anything time-triggered needs a fixture relative to NOW: an alarm whose event
// is an hour away but whose reminder was due two hours before it, a schedule
// that started a minute ago, a link that expired yesterday. isoDate() could
// only say "now", and the language has no date arithmetic, so those tests could
// not be written at all. The optional argument is the whole extension; the
// no-argument form is unchanged in every generator.
const { execSync } = require('child_process');
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const ACTIONS = [
  { id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false },
];

const SOURCE = `
suite dates {
  test "dates" [items-get] {
    now = isoDate()
    later = isoDate(3600000)
    earlier = isoDate(-60000)
  }
}
`;

function compile(lang) {
  const r = ikt.compile(SOURCE, { lang, displayName: 'Dates', actions: ACTIONS });
  if (r.errors && r.errors.length) throw new Error(`${lang}: ${r.errors.map(e => e.message).join('; ')}`);
  return r.code;
}

console.log('IKT isoDate(offsetMs) test\n');

const node = compile('node');
check('node: no-arg form unchanged', node.includes('new Date().toISOString()'));
check('node: offset form shifts Date.now()', node.includes('new Date(Date.now() + (3600000)).toISOString()'));
check('node: negative offset is carried through', node.includes('new Date(Date.now() + (-60000)).toISOString()'));

const python = compile('python');
check('python: no-arg form unchanged', python.includes('datetime.datetime.utcnow().isoformat() + "Z"'));
check('python: offset form uses timedelta(milliseconds=)', python.includes('datetime.timedelta(milliseconds=(3600000))'));
// The generated module must import what those expressions use: it never did,
// so any python suite with isoDate() failed with NameError: name 'datetime'.
check('python: imports datetime', /^import datetime$/m.test(python));
if (!require('child_process').spawnSync('python3', ['--version']).error) {
  const expr = python.match(/\(datetime\.datetime\.utcnow\(\) \+ datetime\.timedelta\(milliseconds=\(3600000\)\)\)\.isoformat\(\) \+ "Z"/);
  const header = python.split('\n').filter((l) => /^import /.test(l)).join('\n');
  const out = expr ? execSync('python3 -W ignore -', { input: `${header}\nprint(${expr[0]})`, encoding: 'utf8' }).trim() : '';
  const delta = Date.parse(out) - Date.now();
  check('python: the imports + offset expression run and land an hour ahead', delta > 3500000 && delta < 3700000, `got ${out}`);
}

const bash = compile('bash');
check('bash: no-arg form unchanged', bash.includes('$(date -u +%Y-%m-%dT%H:%M:%SZ)'));
check('bash: offset form adds seconds to the epoch', bash.includes('(3600000) / 1000'));

// The emitted bash must actually RUN on this machine and land an hour ahead —
// GNU date takes -d @epoch, BSD/macOS -r epoch, and the emitter tries both.
const bashExpr = bash.match(/\$\(_ikt_t=\$\(\( \$\(date \+%s\) \+ \(3600000\) \/ 1000 \)\);[^\n]*?%SZ\)/);
check('bash: offset expression found in output', !!bashExpr);
if (bashExpr) {
  const out = execSync(`bash -c 'echo ${bashExpr[0].replace(/'/g, "'\\''")}'`, { encoding: 'utf8' }).trim();
  const delta = Date.parse(out) - Date.now();
  check('bash: emitted expression evaluates to about an hour ahead', delta > 3500000 && delta < 3700000, `got ${out}`);
}

// And the node form evaluates to the same shift.
const nodeLater = eval('new Date(Date.now() + (3600000)).toISOString()'); // eslint-disable-line no-eval
const nodeDelta = Date.parse(nodeLater) - Date.now();
check('node: expression evaluates to an hour ahead', nodeDelta > 3590000 && nodeDelta < 3610000);

if (failures) { console.error(`\n${failures} isoDate check(s) failed`); process.exit(1); }
console.log('\nAll isoDate checks passed');
