'use strict';
// An async call used as an operator operand is awaited in place.
//
// `assert.equal(mongo.countDocs("items", {...}) > 2, true)` emitted
// `(mongoValidator.countDocs(...) > 2)` — a Promise compared with 2, always
// false — so the assertion failed (or, with `<`, passed) whatever the data.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
const SOURCE = `
suite items {
  test "operands" [items-get] {
    assert.equal(mongo.countDocs("items", { userId: "x" }) > 2, true)
    ok = !mongo.findDoc("users", { id: "x" })
    both = client.items.itemsGet() && n > 1
    local = n > 2
  }
}
`;
const r = ikt.compile(SOURCE, { lang: 'node', displayName: 'Items', actions: ACTIONS });
if (r.errors && r.errors.length) throw new Error(r.errors.map(e => e.message || JSON.stringify(e)).join('; '));
const lines = r.code.split('\n');
const find = (re) => lines.find(l => re.test(l)) || '';

console.log('\n[async calls as operator operands]');
const cmp = find(/countDocs/);
check('a comparison awaits its async operand', /\(\(await mongoValidator\.countDocs\('items', \{ userId: 'x' \}\)\) > 2\)/.test(cmp), cmp.trim());
const not = find(/findDoc/);
check('a negation awaits its async operand', /!\(await mongoValidator\.findDoc\(/.test(not), not.trim());
const and = find(/itemsGet/);
check('a logical operator awaits its async operand', /\(\(await ctx\.client\.items\.itemsGet\(\)\) && \(n > 1\)\)/.test(and), and.trim());
const plain = find(/local = /);
check('a plain comparison gets no await', !/await/.test(plain), plain.trim());
try { new Function(`return (async () => {\n${r.code.replace(/^.*require\(.*$/gm, '')}\n})`); check('the emitted module parses', true); }
catch (e) { check('the emitted module parses', false, e.message); }

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nasync-operand: all checks passed');
