'use strict';
// A UI scenario's drivers — browser, remote, http — are async WHEREVER a call
// to one sits, not only when it is a whole statement.
//
// The statement-level emitters knew (they passed `uiMode`), but the nested
// checks — a property read off a call, a call in argument position — asked
// without it, so these compiled with no `await` at all:
//
//   x = http.readAction("items-create", "/api/items", {...}).data.id
//   assert.equal(http.readAction("items-get", path).data.status, "done")
//
// The first threw "Cannot read properties of undefined (reading 'id')" at run
// time; the second compared `undefined` — a read off an unresolved Promise.
// Found writing a consumer's link-aware Done test, where reading the server's
// copy inline is the natural way to assert a write landed.
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
}

const SRC = `
profile "p" { driver: "web" viewport: 800, 600 }

@ui @web
scenario "nested driver calls" {
  given { use profile "p" }
  when {
    id = http.readAction("items-create", "/api/items", { method: "POST", body: { title: "x" } }).data.id
    first = remote.execute(session, "item.list", {}).result.data[0]
    assert.equal(http.readAction("items-get", "/api/items/" + id).data.status, "alive", "read inline")
    whole = http.readAction("items-get", "/api/items/" + id)
  }
  then { assert.ok(true, "fine") }
}
`;

const { code } = ikt.compileScenario(SRC, { target: 'node' });

check('a member read off an http call awaits it',
  code.includes("(await http.readAction('items-create'"), code.split('\n').find((l) => l.includes('items-create')));
check('…and off a remote call',
  code.includes("(await remote.execute(session, 'item.list'"), code.split('\n').find((l) => l.includes('item.list')));
check('a driver call read inside an assertion argument awaits it',
  code.includes("(await http.readAction('items-get', ('/api/items/' + id))).data.status"),
  code.split('\n').find((l) => l.includes('read inline')));
check('a whole-statement call is still awaited once',
  /whole = await http\.readAction\('items-get'/.test(code) && !code.includes('await (await'),
  code.split('\n').find((l) => l.includes('whole =')));

// The scope is the UI scenario only: an API suite has no browser/remote/http
// drivers, and a plain object of that name there must not gain an await.
const API = `
suite s {
  test "t" [items-get] {
    http = { readAction: (a) => ({ data: a }) }
    v = http.readAction("x").data
    assert.ok(v)
  }
}
`;
const api = ikt.compile(API, { target: 'node' });
const apiCode = typeof api === 'string' ? api : (api.code || JSON.stringify(api));
check('outside a UI scenario, `http` is not treated as a driver', !apiCode.includes('await http.readAction'),
  apiCode.split('\n').find((l) => l.includes('readAction')));

console.log(failures ? `\n${failures} failure(s)` : '\nui-nested-await: all pass');
process.exit(failures ? 1 : 0);
