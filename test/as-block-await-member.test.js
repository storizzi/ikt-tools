'use strict';
// A property read off a client call inside an `as` block.
//
// emitExpr awaited `client.x.y(...).id` before reading `.id`; emitExprInAs —
// the emitter for `as "someone" { ... }` blocks — did not. So
//
//   as "owner" { given { state.shareId = client.shares.sharesCreate({...}).id } }
//
// compiled to `state.shareId = _ctx.client.shares.sharesCreate({...}).id`,
// which reads `.id` off a pending Promise: state.shareId was undefined and the
// next call went to /shares/undefined (a 404 that looks like a server bug).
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
    '    given {',
    `      ${body}`,
    '    }',
    '  }',
    '}',
    ''
  ].join('\n');
  const r = ikt.compileScenario(src, { lang: 'node' });
  const code = r.code || '';
  return {
    errors: r.errors || [],
    line: (code.split('\n').find(l => l.includes('state.rows =')) || '').trim(),
  };
}

console.log('IKT as-block: member access on an async call\n');

{
  const r = compileAs('state.rows = client.items.itemsCreate({ title: "x" }).id');
  check('compiles', r.errors.length === 0, JSON.stringify(r.errors.map(e => e.message)));
  check('awaits the call before reading .id',
    r.line.startsWith('state.rows = (await _ctx.client.items.itemsCreate('), r.line);
  check('binds the as-block client', r.line.includes('_ctx.client') && !/[^_]ctx\.client/.test(r.line), r.line);
}
{
  const r = compileAs('state.rows = client.items.itemsList()[0]');
  check('index access awaits the call', r.line.startsWith('state.rows = (await _ctx.client.items.itemsList())[0]'), r.line);
}
{
  const r = compileAs('state.rows = state.other.id');
  check('plain member access is untouched', r.line === 'state.rows = state.other.id;', r.line);
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nall passed');
