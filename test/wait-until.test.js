'use strict';
// waitUntil(read, cond?, opts?) — poll until a condition holds, return the value, or
// fail saying what was last seen.
//
// One consumer's suites held 89 hand-written polling loops in 46 files: each a counter,
// a sleep and a re-read, whose failure was the NEXT assertion's ("the text was saved")
// with no word of what the value actually was. On a slow emulator the save landed a
// second after the loop gave up ("The birds s"), and the log could not say so.
const { execSync } = require('child_process');
const ikt = require('../src');
const { waitUntil } = require('../runtime/wait');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

(async () => {
  console.log('IKT waitUntil() builtin test\n');

  // ── runtime ──
  let n = 0;
  const v = await waitUntil(() => ++n, (x) => x >= 3, { intervalMs: 1 });
  check('runtime: returns the first value that satisfies cond', v === 3 && n === 3, `${v} after ${n}`);

  n = 0;
  const t = await waitUntil(async () => (++n >= 2 ? 'ok' : ''), { intervalMs: 1 });
  check('runtime: no cond = truthy value; opts may be the second argument', t === 'ok' && n === 2);

  n = 0;
  const thr = await waitUntil(() => { if (++n < 3) throw new Error('not on screen'); return { y: 5 }; }, (r) => r.y === 5, { intervalMs: 1 });
  check('runtime: a throwing read counts as "not yet"', thr && thr.y === 5 && n === 3);

  let msg = '';
  n = 0;
  try { await waitUntil(() => ({ text: 'The birds s', n: ++n }), (r) => r.text.includes('sang'), { tries: 4, intervalMs: 1, message: 'the text was saved' }); } catch (e) { msg = e.message; }
  check('runtime: fails after `tries` reads', n === 4, `${n}`);
  check('runtime: the failure names what was waited for and the last value', msg.includes('the text was saved') && msg.includes('The birds s') && msg.includes('4 tries'), msg);

  n = 0;
  const soft = await waitUntil(() => ++n, (x) => x > 99, { tries: 2, intervalMs: 1, soft: true });
  check('runtime: soft returns the last value instead of throwing', soft === 2);

  n = 0;
  const started = Date.now();
  try { await waitUntil(() => ++n, (x) => false, { timeoutMs: 60, intervalMs: 20 }); } catch { /* expected */ }
  check('runtime: timeoutMs sets the number of tries', n === 4 && Date.now() - started < 1000, `${n}`);

  // ── node scenario: compiled, awaited, run ──
  const SCN = `
profile "p" { driver: "web" viewport: 800, 600 }
@ui @web
scenario "waits" {
  given {
    use profile "p"
    saved = waitUntil(() => browser.read(), (r) => r.done, { tries: 5, intervalMs: 1, message: "saved" })
  }
  then { assert.ok(saved.done, "done") }
}`;
  const code = ikt.compileScenario(SCN, { target: 'node' }).code;
  check('node: the call is awaited', /saved = await \(async function waitUntil/.test(code), code.split('\n').find((l) => l.includes('saved =')));
  check('node: emits the runtime inline (no package dependency)', !code.includes("require('ikt-tools"));
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  let reads = 0;
  const browser = new Proxy({}, { get: (_, k) => (k === 'read' ? async () => ({ done: ++reads >= 3 }) : async () => {}) });
  let ran = null;
  try {
    await mod.exports.run({ browser, remote: {}, http: {}, output: { addLog() {}, log() {} }, config: { param: (k, d) => d } });
    ran = true;
  } catch (e) { ran = e.message; }
  check('node: the compiled scenario polls until the value is ready', ran === true && reads === 3, `${ran} reads=${reads}`);

  // ── python suite ──
  const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
  const SUITE = `
suite waits {
  test "polls" [items-get] {
    v = waitUntil(() => 7, (x) => x == 7, { tries: 2, intervalMs: 1 })
    assert.equal(v, 7)
  }
}`;
  const py = ikt.compile(SUITE, { lang: 'python', displayName: 'Waits', actions: ACTIONS });
  const pyCode = py.code || '';
  check('python: defines and calls _ikt_wait_until', pyCode.includes('def _ikt_wait_until(') && pyCode.includes('_ikt_wait_until(lambda'), (py.errors || []).map((e) => e.message).join('; '));
  const helper = (pyCode.match(/def _ikt_wait_until[\s\S]*?\n\n/) || [''])[0];
  let out = null;
  try {
    out = execSync('python3 -', { input: `${helper}\nc = [0]\ndef rd():\n    c[0] += 1\n    return c[0]\nprint(_ikt_wait_until(rd, lambda x: x >= 3, {"tries": 5, "intervalMs": 1}))\ntry:\n    _ikt_wait_until(lambda: "The birds s", lambda x: "sang" in x, {"tries": 2, "intervalMs": 1, "message": "saved"})\nexcept AssertionError as e:\n    print(str(e))\n`, encoding: 'utf8' }).trim();
  } catch (e) { out = `error: ${e.message}`; }
  const lines = String(out).split('\n');
  check('python: the emitted helper polls until the condition holds', lines[0] === '3', out);
  check('python: and fails naming the wait and the last value', /saved: not true after 2 tries/.test(lines[1] || '') && (lines[1] || '').includes('The birds s'), lines[1]);

  // ── bash refuses ──
  let bashErr = '';
  try {
    const b = ikt.compile(SUITE, { lang: 'bash', displayName: 'Waits', actions: ACTIONS });
    bashErr = (b.errors || []).map((e) => e.message).join('; ');
  } catch (e) { bashErr = e.message; }
  check('bash: refuses waitUntil instead of running the read once', /waitUntil\(\) is not supported by the bash backend/.test(bashErr), bashErr);

  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nAll waitUntil() checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
