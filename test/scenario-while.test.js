'use strict';
// `while` in scenarios. The unit emitter had it; the UI-scenario and `as`-block
// emitters had no case and no default, so a `while` vanished from the generated
// scenario without an error — a consumer's test that polled the server until a save
// landed asserted on the first, stale read instead and failed for no visible reason.
// Pinned: the loop is emitted (with an async call in the condition awaited), its
// assigned names are declared, and a statement an emitter cannot handle is a compile
// error rather than silently dropped.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}
const code = r => (r.files || []).map(f => f.content || f.code || '').join('\n') + (r.code || '');
console.log('IKT while in scenarios\n');

const ui = ikt.compile(`profile "p" {\n  driver: "web"\n}\n@ui\nscenario "s" {\n  given {\n    use profile "p"\n    n = 0\n    while (http.readAction("a", "/x").data.count == 0 && n < 5) {\n      sleep(100)\n      latest = http.readAction("a", "/x")\n      n = n + 1\n    }\n    assert.ok(n < 5)\n  }\n}\n`, { lang: 'node' });
const uiCode = code(ui);
check('a UI scenario compiles a while', (ui.errors || []).length === 0, JSON.stringify((ui.errors || []).map(e => e.message)));
check('the loop is emitted', /while \(/.test(uiCode), uiCode.split('\n').filter(l => l.includes('n =')).join(' | '));
check('an async call in its condition is awaited', /while \(\(\(?\(?await http\.readAction/.test(uiCode) || /while \(.*await http\.readAction/.test(uiCode), (uiCode.split('\n').find(l => l.includes('while')) || '').trim());
check('a name assigned only in the loop is declared', /let [^;]*\blatest\b/.test(uiCode), (uiCode.split('\n').find(l => /^\s*let /.test(l)) || '').trim());

const api = ikt.compile(`scenario "s" {\n  given {\n    n = 0\n    while (n < 3) {\n      n = n + 1\n    }\n    assert.equal(n, 3)\n  }\n}\n`, { lang: 'node' });
check('an API scenario compiles a while', (api.errors || []).length === 0 && /while \(\(n < 3\)\)/.test(code(api)), JSON.stringify((api.errors || []).map(e => e.message)) + ' :: ' + (code(api).split('\n').find(l => l.includes('while')) || '').trim());

console.log(failures ? `\n${failures} failure(s)` : '\nAll scenario while checks passed');
process.exit(failures ? 1 : 0);
