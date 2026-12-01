'use strict';
// A call to a local arrow whose call yields a promise must be awaited.
//
//   pick = id => { browser.clickSelector("#" + id) }      (body awaits → async arrow)
//   state = k => browser.evalInPage("…" + k)             (expression body IS an async call)
//   pick("a")
//   value = JSON.parse(state("k"))
//
// was emitted `pick('a');` and `JSON.parse(state('k'))`: the click ran concurrently
// with the next statement (a menu click raced the selection it needed), and JSON.parse
// read "[object Promise]". Found by a VR UI test (spatial-room-model-web, 2026-11-08)
// whose `pickObject` helper "selected" the object while the next click opened a menu.
// A plain arrow (no await, no async call) stays unawaited, and a name re-bound to a
// non-arrow stops being awaited.
const assert = require('assert');
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
}

const SRC = `
profile "p" { driver: "web" viewport: 800, 600 }

@ui @web
scenario "helpers as arrows" {
  given {
    use profile "p"
    pick = id => {
      browser.clickSelector("#" + id)
      sleep(10)
    }
    state = k => browser.evalInPage("document.body.dataset." + k)
    twice = n => n * 2
  }
  when {
    pick("a")
    value = JSON.parse(state("k"))
    assert.equal(state("j"), "x", "read")
    doubled = twice(2)
    twice = 3
    output.addLog("after " + twice)
  }
  then { assert.ok(value, "fine") }
}
`;

const code = ikt.compileScenario(SRC, { target: 'node' }).code;
check('a block-body arrow that awaits is async', /pick = async \(id\) =>/.test(code), code.match(/pick = .*/)?.[0]);
check('a bare call to it is awaited', /await pick\('a'\);/.test(code), code.match(/.*pick\('a'\).*/)?.[0]);
check('an expression-body arrow returning an async call, called inside an argument, is awaited',
  /JSON\.parse\(\(await state\('k'\)\)\)/.test(code), code.match(/.*JSON\.parse.*/)?.[0]);
check('…and inside an assertion', /assert\.equal\(\(await state\('j'\)\)/.test(code), code.match(/.*state\('j'\).*/)?.[0]);
check('a plain arrow is not awaited', /doubled = twice\(2\);/.test(code), code.match(/.*twice\(2\).*/)?.[0]);
check('the module parses', (() => { try { new Function(code.replace(/^\s*(module\.exports|const .* = require\().*$/gm, '')); return true; } catch (e) { return /await is only valid/.test(e.message) ? false : true; } })());

console.log(failures ? `\n${failures} failure(s)` : '\narrow-call-await: all pass');
process.exit(failures ? 1 : 0);
