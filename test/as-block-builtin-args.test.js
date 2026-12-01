'use strict';
// Builtin arguments inside an `as` block.
//
// An `as "someone"` block exists to make the request AS that user: it binds a
// per-user client and renders client references against it (`_ctx.client`)
// rather than the shared scenario client (`ctx.client`). `emitExprInAs` did
// that for direct calls and member access, then handed BUILTINS to `emitCall`,
// which rendered their arguments with the module-level emitter. So:
//
//   as "target" { when { rows = toArray(client.items.itemsList(), "items") } }
//
// compiled to a call on `ctx.client` — the SHARED account — and, because the
// statement-level await looks only at the outer expression, without an `await`.
// `toArray` then read `.items` off a pending Promise and produced undefined.
//
// Both failures are silent. The test names a user, exercises a different one,
// and usually still passes, which is the worst property a test framework can
// have: it reports confidence it has not earned.
//
// `toArray` had a second defect in the same line — it interpolated its first
// argument two to four times, so a call in argument position was MADE up to
// three times.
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
  const code = r.code || '';
  return {
    errors: r.errors || [],
    line: (code.split('\n').find(l => l.includes('rows =')) || '').trim(),
  };
}

console.log('IKT as-block builtin arguments\n');

// --- the account the block names is the account that is used ---------------
{
  const r = compileAs('rows = toArray(client.items.itemsList(), "items")');
  check('compiles', r.errors.length === 0, JSON.stringify(r.errors.map(e => e.message)));
  check('a client call inside a builtin binds to the as-block client',
    r.line.includes('_ctx.client.items.itemsList('), r.line);
  check('…and never to the shared scenario client',
    !/(^|[^_])\bctx\.client\.items\.itemsList\(/.test(r.line), r.line);
  check('…and is awaited, inline, in argument position',
    r.line.includes('await _ctx.client.items.itemsList('), r.line);
}

// --- one call means one request --------------------------------------------
{
  const r = compileAs('rows = toArray(client.items.itemsList(), "items")');
  const calls = (r.line.match(/itemsList\(/g) || []).length;
  check('toArray makes the request exactly once', calls === 1,
    `emitted ${calls} call(s): ${r.line}`);
}

// --- the fallback keys still work off the resolved value -------------------
{
  const r = compileAs('rows = toArray(client.items.itemsList(), "items", "data")');
  check('every fallback key reads from the bound value',
    r.line.includes('_v.items') && r.line.includes('_v.data'), r.line);
  const calls = (r.line.match(/itemsList\(/g) || []).length;
  check('…still only one request with several keys', calls === 1,
    `emitted ${calls} call(s): ${r.line}`);
}

// --- a plain value is untouched (no await, no request) ---------------------
{
  const r = compileAs('rows = toArray(res, "items")');
  check('a non-async argument gains no await', !r.line.includes('await'), r.line);
  check('a plain value still unwraps', r.line.includes('_v.items'), r.line);
}

// --- other builtins get the same treatment ---------------------------------
{
  const r = compileAs('rows = len(client.items.itemsList())');
  check('len() also binds and awaits',
    r.line.includes('await _ctx.client.items.itemsList('), r.line);
}

// --- outside an `as` block nothing changes ---------------------------------
{
  const src = [
    'suite plain_suite {',
    '  state rows',
    '  test "t" [items-list] {',
    '    rows = toArray(client.items.itemsList(), "items")',
    '    assert.ok(rows)',
    '  }',
    '}',
    ''
  ].join('\n');
  const r = ikt.compile(src, { lang: 'node' });
  const line = ((r.code || '').split('\n').find(l => l.includes('rows =')) || '').trim();
  check('a plain suite still uses the scenario client',
    line.includes('client.items.itemsList('), line);
  check('…once', (line.match(/itemsList\(/g) || []).length === 1, line);
}

console.log('');
if (failures > 0) {
  console.error(`FAILED: ${failures} check(s) — a builtin argument is not honouring its as-block.`);
  process.exit(1);
}
console.log('PASSED: builtin arguments bind to the as-block client, awaited, once.');
