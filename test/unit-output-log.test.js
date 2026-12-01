'use strict';
// `output.addLog(...)` in a unit test. Scenarios have it from the harness; a unit had
// nothing, so a unit that logged what it measured failed with "output is not defined"
// at run time. A unit now gets a console-backed `output` — only when it names one and
// requires nothing by that name, so every other unit's generated code is unchanged.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
console.log('IKT output.addLog in units\n');

const logs = ikt.compileUnit('unit "u" {\n  test "t" {\n    output.addLog("seen " + 1)\n    assert.ok(true)\n  }\n}\n', { lang: 'node' });
check('compiles', (logs.errors || []).length === 0, JSON.stringify(logs.errors));
check('declares a console-backed output', logs.code.includes('const output = { addLog: (...parts) => console.log(...parts) };'), logs.code.split('\n').slice(0, 8).join(' | '));
// It runs: the generated module's prelude defines output before the test calls it.
const prelude = logs.code.split('\n').find(line => line.startsWith('const output'));
const seen = [];
const original = console.log;
console.log = (...parts) => seen.push(parts.join(' '));
try { new Function(`${prelude}\noutput.addLog('seen', 1);`)(); } finally { console.log = original; }
check('writes to the console', seen.includes('seen 1'), JSON.stringify(seen));

const helper = ikt.compileUnit('unit "u" {\n  fn note(x) {\n    output.addLog(x)\n    return x\n  }\n  test "t" {\n    assert.ok(note(1))\n  }\n}\n', { lang: 'node' });
check('a helper that logs gets it too', (helper.code || '').includes('const output = {'), JSON.stringify(helper.errors));

const plain = ikt.compileUnit('unit "u" {\n  test "t" {\n    assert.ok(true)\n  }\n}\n', { lang: 'node' });
check('a unit that never logs is unchanged', !(plain.code || '').includes('const output'), '');

const own = ikt.compileUnit('unit "u" {\n  require output from "./out"\n  test "t" {\n    output.addLog(1)\n  }\n}\n', { lang: 'node' });
check('one that requires its own output keeps it', !(own.code || '').includes('const output = {'), (own.code || '').split('\n').filter(l => l.includes('output')).join(' | '));

console.log(failures ? `\n${failures} failure(s)` : '\nAll unit output checks passed');
process.exit(failures ? 1 : 0);
