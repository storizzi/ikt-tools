'use strict';
// `for x in <async call>` awaits the call.
//
// `for t in client.userFeatures.userFeaturesList()` emitted
// `for (const t of ctx.client.userFeatures.userFeaturesList())` — a Promise,
// which is not iterable, so the test died with "... is not a function or its
// return value is not iterable" while `list = client...(); for t in list` worked.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
const SOURCE = `
suite items {
  test "loops" [items-get] {
    for t in client.items.itemsGet() {
      x = t.id
    }
    list = [1, 2]
    for n in list {
      y = n
    }
  }
}
`;
const r = ikt.compile(SOURCE, { lang: 'node', displayName: 'Items', actions: ACTIONS });
if (r.errors && r.errors.length) throw new Error(r.errors.map(e => e.message).join('; '));
const code = r.code;

console.log('\n[for-in over an async client call]');
const callLoop = code.split('\n').find(l => /for \(const t of/.test(l)) || '';
check('the client call is awaited', /for \(const t of \(await ctx\.client\.items\.itemsGet\(\)\)\)/.test(callLoop), callLoop.trim());
const plainLoop = code.split('\n').find(l => /for \(const n of/.test(l)) || '';
check('a plain local is not awaited', /for \(const n of list\)/.test(plainLoop), plainLoop.trim());

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nfor-in-async-call: all checks passed');
