'use strict';
// A UI .ikt file that declares more than one scenario must FAIL the compile.
//
// The functional-test runner loads one scenario per file — `module.exports` is a
// single object — so a second scenario in the same file cannot run. That was a
// WARNING until 2026-09-02, and the compile still exited 0.
//
// Why a warning was not enough, from the case that prompted this: a consumer
// authored two scenarios, one was never compiled, and the run reported every
// scenario it knew about as passing. The missing one showed up only as a count
// that did not match what had been written. The warning had been printed and
// lost — the invocation filtered compiler output for "error", which does not
// match "WARNING". Discarding a test the author wrote is a build failure, and
// the only signal a filtered pipeline cannot swallow is a non-zero exit.
//
// `_variantPass` re-emits ONE scenario per platform and must stay exempt, or
// every platform-tagged scenario would fail to build.
const assert = require('assert');
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
}

const ONE = `
profile "p" { driver: "web" viewport: 800, 600 }

@ui @web
scenario "only one here" {
  given { use profile "p" }
  when { output.addLog("x") }
  then { assert.ok(true, "fine") }
}
`;

const TWO = ONE + `
@ui @web
scenario "the second one, which cannot run" {
  given { use profile "p" }
  when { output.addLog("y") }
  then { assert.ok(true, "fine") }
}
`;

// 1. The single-scenario case still compiles.
// compileScenario is what the functional-test generator calls (not `compile`).
let out = null, err = null;
try { out = ikt.compileScenario(ONE, { target: 'node' }); } catch (e) { err = e; }
check('a one-scenario UI file still compiles', !err && out && typeof out.code === 'string' && out.code.length > 0,
  err ? err.message : `code length ${out && out.code && out.code.length}`);

// 2. Two scenarios is a hard failure, not a warning.
err = null;
try { ikt.compileScenario(TWO, { target: 'node' }); } catch (e) { err = e; }
check('a two-scenario UI file THROWS rather than dropping one', !!err,
  'compile succeeded — the second scenario would be silently discarded');
check('…and the error is identifiable by code', err && err.iktCode === 'MULTI_SCENARIO_UI_FILE',
  err ? `iktCode was ${JSON.stringify(err.iktCode)}` : 'no error thrown');
check('…and it NAMES the scenario that would be dropped', !!(err && /the second one, which cannot run/.test(err.message)),
  err ? err.message : 'no error thrown');

// 3. The variant pass legitimately holds several and must not be broken by this.
err = null;
try { ikt.compileScenario(TWO, { target: 'node', _variantPass: true }); } catch (e) { err = e; }
check('a platform variant pass is exempt', !err, err && err.message);

console.log(failures ? `\n${failures} failure(s)` : '\nmulti-scenario-ui-file: all pass');
process.exit(failures ? 1 : 0);
