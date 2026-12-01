'use strict';
// A client call NESTED in a composite expression inside an `as` block.
//
// emitExprInAs bound `client` to the block's user for direct calls, member
// access and builtin arguments, but anything else (an object literal, an
// array, an operator, a conditional) fell through to the module-level emitter,
// which rendered `client` as the SHARED scenario client:
//
//   as "stranger" { then {
//     client.attachments.attachmentsCreateItemLink({ itemId: client.items.itemsGetRoot().id, ... })
//   } }
//
// called the stranger's client with the DEFAULT user's root id — a test of
// "a stranger cannot link" that was really exercising "not your item". The
// block's user now binds for the whole expression, however deep.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

function compileAs(body) {
  const src = [
    '@integration',
    'scenario "s" {',
    '  state rows',
    '  as "target" {',
    '    when {',
    `      ${body}`,
    '    }',
    '    then {',
    '      assert.ok(rows)',
    '    }',
    '  }',
    '}',
    ''
  ].join('\n');
  const r = ikt.compileScenario(src, { lang: 'node' });
  return { errors: r.errors || [], code: r.code || '' };
}

const SHARED = /(^|[^_])\bctx\.client\./;

console.log('IKT as-block nested client calls\n');

{
  const r = compileAs('rows = client.items.itemsCreate({ parentId: client.items.itemsGetRoot().id, title: "x" })');
  check('compiles', r.errors.length === 0, JSON.stringify(r.errors.map(e => e.message)));
  check('a call inside an object-literal argument binds to the as-block client',
    r.code.includes('(await _ctx.client.items.itemsGetRoot()).id'), r.code.split('\n').filter(l => l.includes('itemsGetRoot')).join(' | '));
  check('…and the shared client is never used', !SHARED.test(r.code));
}

{
  const r = compileAs('rows = [client.items.itemsGetRoot().id, "x"]');
  check('inside an array literal too', r.code.includes('_ctx.client.items.itemsGetRoot(') && !SHARED.test(r.code));
}

{
  const r = compileAs('rows = client.items.itemsGetRoot().id == "x" ? 1 : 2');
  check('inside a comparison / conditional too', r.code.includes('_ctx.client.items.itemsGetRoot(') && !SHARED.test(r.code));
}

// Outside an as-block the scenario client is still used.
{
  const src = [
    '@integration',
    'scenario "s" {',
    '  state rows',
    '  when {',
    '    rows = client.items.itemsCreate({ parentId: client.items.itemsGetRoot().id })',
    '  }',
    '  then { assert.ok(rows) }',
    '}',
    ''
  ].join('\n');
  const r = ikt.compileScenario(src, { lang: 'node' });
  const code = r.code || '';
  check('outside an as-block the nested call keeps the scenario client',
    /(^|[^_])ctx\.client\.items\.itemsGetRoot\(/.test(code) && !code.includes('_ctx.client.items.itemsGetRoot('));
}

console.log('');
if (failures > 0) {
  console.error(`FAILED: ${failures} check(s) — a nested client call is not honouring its as-block.`);
  process.exit(1);
}
console.log('PASSED: nested client calls bind to the as-block client.');
