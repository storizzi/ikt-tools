'use strict';
/**
 * `scenario "…" [action-id, …]` — crediting a cross-cutting scenario with the
 * endpoints it actually drives.
 *
 * Before this, a scenario could not say which actions it exercised, so every
 * coverage tool scored 37 scenarios as testing nothing and consumers wrote the
 * ids into `#` comments instead. A comment is not checkable: one naming a
 * long-deleted action (`[page-template]`) sat in two suites for months and was
 * the single thing failing a consumer's `--strict` coverage gate, because the
 * scanner could not tell prose from a reference.
 *
 * The syntax has to coexist with the data-driven form, which also uses `[`.
 */
const assert = require('assert');
const ikt = require('../src/index');

let failures = 0;
const check = (label, cond) => {
  if (cond) console.log(`  ✓ ${label}`); else { console.log(`  ✗ ${label}`); failures++; }
};

const ACTIONS = [
  { id: 'shares-create', version: '1.2.0', method: 'POST', path: '/shares', hasBody: true, category: 'shares' },
  { id: 'shares-get', version: '1.0.0', method: 'GET', path: '/shares/{id}', pathParams: ['id'], hasBody: false, category: 'shares' },
];
const compile = (src) => ikt.compileScenario(src, { lang: 'node', actions: ACTIONS });

const tagged = compile(`
scenario "Share a board" [shares-create, shares-get] {
  when { res = client.shares.sharesCreate({ itemId: "x" }) }
  then { assert.isObject(res) }
}
`);
check('compiles', tagged.errors.length === 0);
check('ACTIONS carries the declared ids', tagged.code.includes("const ACTIONS = ['shares-create', 'shares-get'];"));
check('VERSIONS resolves each id against the action catalog', tagged.code.includes("'shares-create': '1.2.0'"));
check('the registered test carries them too (so a RUN credits them)', tagged.code.includes("test('Share a board', ['shares-create', 'shares-get']"));

const untagged = compile(`
scenario "Plain" {
  when { res = client.shares.sharesCreate({ itemId: "x" }) }
  then { assert.isObject(res) }
}
`);
check('an untagged scenario is unchanged (empty ACTIONS)', untagged.errors.length === 0 && untagged.code.includes('const ACTIONS = [];'));

// The `[` ambiguity with the data-driven form.
const dataDriven = compile(`
scenario "Rows" with (a, b) [("x", 1), ("y", 2)] {
  when { res = client.shares.sharesCreate({ itemId: a }) }
  then { assert.isObject(res) }
}
`);
check('the data-row list is still parsed as data rows, not action ids',
  dataDriven.errors.length === 0 && dataDriven.code.includes('const ACTIONS = [];') && /Rows \[x, 1\]/.test(dataDriven.code));

const both = compile(`
scenario "Both" [shares-create] with (a) [("x")] {
  when { res = client.shares.sharesCreate({ itemId: a }) }
  then { assert.isObject(res) }
}
`);
check('ids and data rows can coexist',
  both.errors.length === 0 && both.code.includes("const ACTIONS = ['shares-create'];") && /Both \[x\]/.test(both.code));

const quoted = compile(`
scenario "Quoted" ["shares-get"] {
  when { res = client.shares.sharesGet("x") }
  then { assert.isObject(res) }
}
`);
check('quoted ids are accepted, as they are on a test', quoted.errors.length === 0 && quoted.code.includes("const ACTIONS = ['shares-get'];"));

assert.strictEqual(failures, 0, `${failures} scenario-action-id check(s) failed`);
console.log('scenario action ids: all checks passed');
