'use strict';
// Smoke test for the `assert.throws` language construct — the block MUST throw;
// the test fails with the authored message if it completes. Replaces the
// hand-rolled `try { call; assert.fail(..) } catch (e) { assert.ok(e) }` pattern,
// which passed VACUOUSLY when assert.fail was missing from a runtime.
const ikt = require('../src');

const SRC = [
  'suite demo {',
  '  test "expected failure" [demo-get] {',
  '    assert.throws "dup must be rejected" {',
  '      client.demo.demoGet({ x: 1 })',
  '    } catch (err) {',
  '      assert.ok(err, "err captured")',
  '    }',
  '    assert.throws {',
  '      client.demo.demoGet({ x: 2 })',
  '    }',
  '  }',
  '}',
].join('\n');
const ACTIONS = [{ id: 'demo-get', version: '1.0.0', method: 'GET', path: '/demo' }];

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('IKT assert.throws smoke test\n');

const ast = ikt.parse(ikt.tokenize(SRC));
check('parses with no errors', ast.errors.length === 0, JSON.stringify(ast.errors.map(e => e.message)));
const stmts = ast.suites[0].tests[0].body;
check('AssertThrows nodes produced', stmts.filter(s => s.type === 'AssertThrows').length === 2);
check('message + catchVar captured', stmts[0].message === 'dup must be rejected' && stmts[0].catchVar === 'err');
check('message optional', stmts[1].message === null && stmts[1].catchVar === null);

const node = ikt.compile(SRC, { lang: 'node', displayName: 'Demo', actions: ACTIONS });
check('node compiles', node.errors.length === 0, JSON.stringify(node.errors.map(e => e.message)));
check('node: awaits the call inside try', node.code.includes('await ctx.client.demo.demoGet({ x: 1 });'));
check('node: fails when block completes', node.code.includes("if (!_iktThrew) throw new Error('dup must be rejected');"));
check('node: catch body emitted with authored var', /catch \(err\) \{[\s\S]*?err captured/.test(node.code));

const py = ikt.compile(SRC, { lang: 'python', displayName: 'Demo', actions: ACTIONS });
check('python compiles + raises on completion', py.errors.length === 0 && py.code.includes('raise AssertionError("dup must be rejected")'));
{
  // An apostrophe in the message must not end the python string (it did: the
  // message was put in '…' with only " escaped, so the output didn't parse).
  const q = ikt.compileUnit('unit "u" {\n  require m from "m"\n  test "t" {\n    assert.throws "it can\'t \\"pass\\"" { m.f() }\n  }\n}\n', { lang: 'python' });
  check("python: a message with ' and \" compiles and parses", q.errors.length === 0, JSON.stringify(q.errors.map(e => e.message)));
}

const sh = ikt.compile(SRC, { lang: 'bash', displayName: 'Demo', actions: ACTIONS });
check('bash compiles + fails on zero exit', sh.errors.length === 0 && sh.code.includes('ASSERT FAIL: dup must be rejected'));

// file(...) builtin → multipart marker (node/python), path passthrough (bash).
const fsrc = 'suite s {\n  test "u" [demo-get] {\n    r = client.demo.demoGet({ itemId: "x", file: file("fixtures/a.txt", "text/plain") })\n  }\n}';
const fnode = ikt.compile(fsrc, { lang: 'node', displayName: 'D', actions: ACTIONS });
check('file(): node emits __iktFile marker', fnode.errors.length === 0 && fnode.code.includes("{ __iktFile: 'fixtures/a.txt', mime: 'text/plain' }"), JSON.stringify(fnode.errors.map(e=>e.message)));
const fpy = ikt.compile(fsrc, { lang: 'python', displayName: 'D', actions: ACTIONS });
check('file(): python emits marker dict', fpy.errors.length === 0 && fpy.code.includes('"__iktFile"'));
const fsh = ikt.compile(fsrc, { lang: 'bash', displayName: 'D', actions: ACTIONS });
check('file(): bash compiles (path passthrough)', fsh.errors.length === 0);

// A plain assert.throwsX(...) call must still parse as an ordinary expression.
const plain = ikt.parse(ikt.tokenize('suite s {\n  test "t" [demo-get] {\n    assert.ok(true)\n  }\n}'));
check('ordinary assert calls unaffected', plain.errors.length === 0);

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: assert.throws compiles to node/python/bash.');
