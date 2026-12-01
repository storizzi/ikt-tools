'use strict';
// A local reassigned inside a loop in a before/after hook is declared once.
const ikt = require('../src');
let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  ✓ ${label}`); else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}
const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
const SOURCE = `
suite items {
  state cp
  before {
    cp = 1
    n = 0
    while (n < 3) {
      n = n + 1
      cp = cp + n
    }
    state.cp = cp
  }
  after {
    m = 0
    while (m < 2) { m = m + 1 }
  }
  test "t" [items-get] {
    x = state.cp
  }
}
`;
const r = ikt.compile(SOURCE, { lang: 'node', displayName: 'Items', actions: ACTIONS });
if (r.errors && r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
const code = r.code;
console.log('\n[hook locals]');
check('cp is declared once (let) in the before hook', (code.match(/(const|let) cp\b/g) || []).length === 1 && /let cp = 1/.test(code), (code.match(/.*cp = .*/g) || []).join(' | '));
check('n is not redeclared inside the loop', (code.match(/(const|let) n\b/g) || []).length === 1);
check('m in the after hook is not redeclared inside the loop', (code.match(/(const|let) m\b/g) || []).length === 1);
if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nhook-reassign: all checks passed');
