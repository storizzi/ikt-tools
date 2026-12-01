'use strict';
/**
 * `with config { … }` / `with flags { … }` — suite-level environment variation.
 *
 * What has to be true for this construct to be worth having, and is therefore
 * tested here rather than asserted in a comment:
 *
 *  1. The RESTORE is compiler-owned and registered LAST, so it runs after the
 *     suite's own after hook.
 *  2. The restore runs even when a before hook throws. This is the case the
 *     runner used to skip entirely, and it is exactly when an override is
 *     stranded.
 *  3. The restore puts back the PREVIOUS value, not a default — and clears the
 *     key when there was no previous override.
 *  4. Both directions pass `target: "json"` EXPLICITLY. The two admin endpoints
 *     disagree on their default (`PUT` → env, `DELETE` → json), so the obvious
 *     pair writes the server's `.env` file and then deletes an overlay that was
 *     never created. That asymmetry leaking is the whole reason the language
 *     owns the pair.
 *  5. A half-applied override is rolled back rather than left in place.
 */
const assert = require('assert');
const ikt = require('../src/index');
const rt = require('../runtime/node');
const { applyOverrides, restoreOverrides } = require('../runtime/overrides');

let failures = 0;
const check = (label, cond) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.log(`  ✗ ${label}`); failures++; }
};

const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items/{id}', pathParams: ['id'], hasBody: false, category: 'items' }];
const compile = (src, lang = 'node') => ikt.compile(src, { lang, displayName: 'X', actions: ACTIONS });

// --- grammar -----------------------------------------------------------------
console.log('with config / with flags — grammar');

const header = compile(`
suite ratelimits with config { SIGNUP_RATE_LIMIT_MAX: 2 } with flags { "signups-open": "enabled" } {
  test "x" [items-get] { res = client.items.itemsGet("a") }
}
`);
check('header form compiles', header.errors.length === 0);
check('header form emits the apply', header.code.includes('applyOverrides(ctx, _iktOverrideSpec)'));
check('header form emits the restore', header.code.includes('restoreOverrides(ctx, _iktOverrideToken)'));

const member = compile(`
suite ratelimits {
  with config { SIGNUP_RATE_LIMIT_MAX: 2 }
  with flags { "signups-open": "enabled" }
  test "x" [items-get] { res = client.items.itemsGet("a") }
}
`);
check('member form compiles', member.errors.length === 0);
check('member and header forms produce the same spec',
  /config: \{ SIGNUP_RATE_LIMIT_MAX: 2 \}/.test(member.code) && /flags: \{ 'signups-open': 'enabled' \}/.test(member.code));

const dup = compile(`
suite dup with config { A: 1 } {
  with config { B: 2 }
  test "x" [items-get] { res = client.items.itemsGet("a") }
}
`);
check('a second `with config` is an error, not a silent overwrite', dup.errors.some((e) => /twice/.test(e.message || String(e))));

const none = compile(`suite plain { test "x" [items-get] { res = client.items.itemsGet("a") } }`);
check('a suite with no overrides is byte-unchanged (no import churn)',
  none.code.includes("const { suite, test, before, after, assert } = require('../helpers/test-framework');")
  && !none.code.includes('applyOverrides'));

// --- ordering ----------------------------------------------------------------
console.log('with config / with flags — hook ordering');
const ordered = compile(`
suite ordered with config { A: 1 } {
  before { res = client.items.itemsGet("setup") }
  test "x" [items-get] { res = client.items.itemsGet("a") }
  after { res = client.items.itemsGet("teardown") }
}
`);
const applyAt = ordered.code.indexOf('applyOverrides(ctx, _iktOverrideSpec)');
const userBeforeAt = ordered.code.indexOf("itemsGet('setup')");
const userAfterAt = ordered.code.indexOf("itemsGet('teardown')");
const restoreAt = ordered.code.indexOf('restoreOverrides(ctx, _iktOverrideToken)');
check('apply is registered before the suite\'s own before hook', applyAt > -1 && applyAt < userBeforeAt);
check('restore is registered after the suite\'s own after hook', restoreAt > userAfterAt && userAfterAt > -1);

// --- scenarios carry the same construct ---------------------------------------
console.log('with config / with flags — scenarios');
const scen = ikt.compileScenario(`
scenario "Paged" [items-get] with config { SYNC_MAX_CHANGES_PER_RESPONSE: 2 } {
  when { res = client.items.itemsGet("a") }
  then { assert.isObject(res) }
}
`, { lang: 'node', actions: ACTIONS });
check('a scenario accepts with config', scen.errors.length === 0);
check('a scenario emits the apply', scen.code.includes('applyOverrides(ctx, _iktOverrideSpec)'));
check('a scenario emits the restore', scen.code.includes('restoreOverrides(ctx, _iktOverrideToken)'));
check('a scenario imports the runtime helpers', scen.code.includes('assert, applyOverrides, restoreOverrides }'));
const scenApply = scen.code.indexOf('applyOverrides(ctx, _iktOverrideSpec)');
const scenBody = scen.code.indexOf("test('Paged'");
const scenRestore = scen.code.indexOf('restoreOverrides(ctx, _iktOverrideToken)');
check('a scenario applies before its body and restores after it', scenApply < scenBody && scenBody < scenRestore);

// `with (…)` (data-driven) and `with config { … }` share the keyword; the
// lookahead that separates them is worth a test, because getting it wrong turns
// every existing data-driven scenario into a parse error.
const scenData = ikt.compileScenario(`
scenario "Rows" with (a) [("x"), ("y")] {
  when { res = client.items.itemsGet(a) }
  then { assert.isObject(res) }
}
`, { lang: 'node', actions: ACTIONS });
check('the data-driven `with (…)` form still parses', scenData.errors.length === 0 && /Rows \[x\]/.test(scenData.code));
const scenBoth = ikt.compileScenario(`
scenario "Both" with config { A: 1 } with (a) [("x")] {
  when { res = client.items.itemsGet(a) }
  then { assert.isObject(res) }
}
`, { lang: 'node', actions: ACTIONS });
check('both `with` forms can appear together', scenBoth.errors.length === 0 && scenBoth.code.includes('applyOverrides'));

// --- other backends say so, loudly -------------------------------------------
console.log('with config / with flags — other backends');
const py = compile('suite r with config { A: 1 } { test "x" [items-get] { res = client.items.itemsGet("a") } }', 'python');
check('python compiles and warns that it does not apply the override',
  py.errors.length === 0 && /WARNING: suite-level environment overrides NOT APPLIED/.test(py.code));
const sh = compile('suite r with config { A: 1 } { test "x" [items-get] { res = client.items.itemsGet("a") } }', 'bash');
check('bash compiles and warns that it does not apply the override',
  sh.errors.length === 0 && /WARNING: suite-level environment overrides NOT APPLIED/.test(sh.code));

// --- runtime semantics --------------------------------------------------------
console.log('with config / with flags — runtime');

function fakeCtx({ config = {}, flags = {}, failOn = null } = {}) {
  const calls = [];
  const ctx = {
    accessToken: 'tok',
    calls,
    probe: {
      async json(token, method, location, options = {}) {
        calls.push({ method, location, body: options.body || null, query: options.query || null, pathParams: options.pathParams || null });
        if (failOn && failOn(method, location, options)) return { status: 500, body: { message: 'boom' } };
        if (method === 'GET' && location === '/admin/config') {
          const key = options.query.search;
          return { status: 200, body: { data: { entries: [{ key, currentValue: key in config ? config[key] : null }] } } };
        }
        if (method === 'PUT' && location === '/admin/config/:key') {
          config[options.pathParams.key] = options.body.value; return { status: 200, body: { data: {} } };
        }
        if (method === 'DELETE' && location === '/admin/config/:key') {
          delete config[options.pathParams.key]; return { status: 200, body: { data: {} } };
        }
        if (method === 'GET' && location === '/admin/feature-flags/:id') {
          const id = options.pathParams.id;
          return id in flags ? { status: 200, body: { data: { status: flags[id] } } } : { status: 404, body: null };
        }
        if (method === 'PATCH' && location === '/admin/feature-flags/:id/status') {
          flags[options.pathParams.id] = options.body.status; return { status: 200, body: { data: {} } };
        }
        return { status: 404, body: null };
      },
    },
  };
  return { ctx, config, flags, calls };
}

(async () => {
  // 4. target is always explicit and always json
  {
    const f = fakeCtx({ config: {} });
    const token = await applyOverrides(f.ctx, { config: { RATE: 2 } });
    const put = f.calls.find((c) => c.method === 'PUT');
    check('apply passes target:"json" explicitly (never the PUT default "env")', put && put.body.target === 'json');
    await restoreOverrides(f.ctx, token);
    const del = f.calls.find((c) => c.method === 'DELETE');
    check('clear passes target:"json" explicitly too', del && del.body && del.body.target === 'json');
    check('a key with no prior override is CLEARED, not set to a guess', !('RATE' in f.config));
  }

  // 3. a prior override is put back, not cleared
  {
    const f = fakeCtx({ config: { RATE: 99 } });
    const token = await applyOverrides(f.ctx, { config: { RATE: 2 } });
    check('apply actually changes the value', f.config.RATE === 2);
    await restoreOverrides(f.ctx, token);
    check('restore puts back the PREVIOUS override, not the default', f.config.RATE === 99);
  }

  // flags
  {
    const f = fakeCtx({ flags: { 'signups-open': 'disabled' } });
    const token = await applyOverrides(f.ctx, { flags: { 'signups-open': 'enabled' } });
    check('flag override applies', f.flags['signups-open'] === 'enabled');
    await restoreOverrides(f.ctx, token);
    check('flag restores to its prior status', f.flags['signups-open'] === 'disabled');
  }

  // 5. a half-applied set is rolled back
  {
    const f = fakeCtx({ config: { A: 1 }, failOn: (m, l, o) => m === 'PUT' && o.pathParams.key === 'B' });
    let threw = false;
    try { await applyOverrides(f.ctx, { config: { A: 10, B: 20 } }); } catch { threw = true; }
    check('a failing override reports rather than half-applying', threw);
    check('...and the key that DID land is rolled back', f.config.A === 1);
  }

  // an unknown key is a loud failure, not a silent no-op
  {
    const f = fakeCtx();
    f.ctx.probe.json = async (t, m, l, o) => (m === 'GET' && l === '/admin/config'
      ? { status: 200, body: { data: { entries: [] } } } : { status: 200, body: { data: {} } });
    let msg = '';
    try { await applyOverrides(f.ctx, { config: { NOPE: 1 } }); } catch (e) { msg = e.message; }
    check('an unknown config key fails loudly', /unknown config key "NOPE"/.test(msg));
  }

  // a non-admin context is refused with a comprehensible message
  {
    let msg = '';
    try { await applyOverrides({ probe: { json: async () => ({}) } }, { config: { A: 1 } }); } catch (e) { msg = e.message; }
    check('a context with no admin token is refused clearly', /ADMIN context/.test(msg));
  }

  // 2. the restore runs even when a before hook throws
  {
    rt.reset();
    const f = fakeCtx({ config: {} });
    let token = null;
    rt.suite('leaky', [], {}, async (ctx, { test, before, after }) => {
      before(async (c) => { token = await applyOverrides(c, { config: { RATE: 2 } }); });
      before(async () => { throw new Error('setup exploded'); });
      test('never runs', [], async () => {});
      after(async (c) => { await restoreOverrides(c, token); });
    });
    const results = await rt.runSuites(null, f.ctx);
    check('a failing before hook still fails the suite', results.failed > 0);
    check('...and the override was still restored', !('RATE' in f.config));
    rt.reset();
  }

  assert.strictEqual(failures, 0, `${failures} with-config/with-flags check(s) failed`);
  console.log('with config / with flags: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
