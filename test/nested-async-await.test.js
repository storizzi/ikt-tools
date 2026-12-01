'use strict';
// An async call NESTED anywhere in an expression is awaited where it stands.
//
// Reported 2026-11-22 by a consumer's test authors, who had to assign to a
// variable first:
//
//   client.waitlist.waitlistConfirm({ token: mongo.getWaitlistTokenFromEmail(e) })
//     → { token: mongoValidator.getWaitlistTokenFromEmail(e) }   (a Promise sent as the token)
//   find(client.x.y(), "id", v)
//     → await ctx.client.x.y().find(x => …)   (`await` binds to the whole chain,
//                                               so .find ran on the Promise)
//
// The root cause was that only SOME composite emitters awaited their async
// children (member reads, operator operands, builtin arguments — the latter as a
// bare `await x`, which breaks as soon as the builtin puts it in receiver
// position). Object and array literal values, spreads, `new` arguments, index
// expressions, `??` sides, chained receivers, step arguments and `if`/`for`
// heads outside UI scenarios were emitted raw. Every child position now goes
// through one rule: an async child is emitted `(await …)`.
//
// This test RUNS the generated code against a fake client and mongo validator
// whose methods resolve asynchronously, so a missed await shows up as a wrong
// value, not as a regex that happens to match.
const nodeAssert = require('assert');
const ikt = require('../src');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

const later = (v) => new Promise((r) => setTimeout(() => r(v), 1));
const ROWS = [{ id: 'a', n: 1 }, { id: 'b', n: 2 }];
const calls = [];
function fakeClient() {
  const ns = {
    waitlist: { waitlistConfirm: (body) => { calls.push(['confirm', body]); return later({ token: body.token }); } },
    items: {
      list: () => later(ROWS.map((r) => ({ ...r }))),
      one: () => later({ id: 'one' }),
      none: () => later(null),
      get: (id) => later({ id: `got-${id}` }),
      echo: (v) => later(v),
    },
  };
  return ns;
}
const mongoValidator = {
  getToken: (email) => later(`tok:${email}`),
  doc: () => later({ d: 1 }),
  ts: () => later(0),
  key: () => later('k'),
};

// Compile a suite and run its tests with the fakes. Returns { errors, code, results }.
async function runSuite(src) {
  const ACTIONS = [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/items', pathParams: [], hasBody: false }];
  const r = ikt.compile(src, { lang: 'node', displayName: 'Nested', actions: ACTIONS });
  if (r.errors && r.errors.length) return { errors: r.errors, code: r.code || '', results: [] };
  const tests = [];
  const framework = {
    suite: (_n, _a, _v, fn) => fn({}, { test: (name, _ids, body) => tests.push({ name, body }), assert: nodeAssert }),
    test: () => {}, before: () => {}, after: () => {}, assert: nodeAssert,
  };
  const body = r.code.replace(/^.*require\(.*$/gm, '');
  const mod = new Function('suite', 'test', 'before', 'after', 'assert', 'mongoValidator', 'module', body);
  mod(framework.suite, framework.test, framework.before, framework.after, nodeAssert, mongoValidator, { exports: {} });
  const results = [];
  for (const t of tests) {
    try { await t.body({ client: fakeClient() }, nodeAssert); results.push({ name: t.name, ok: true }); }
    catch (e) { results.push({ name: t.name, ok: false, error: e.message }); }
  }
  return { errors: [], code: r.code, results };
}

const SHAPES = {
  'a mongo call in an object-literal argument (the waitlist report)': `
    r = client.waitlist.waitlistConfirm({ token: mongo.getToken("a@x") })
    assert.equal(r.token, "tok:a@x")`,
  'a client call as a builtin receiver: find (the scenario report)': `
    f = find(client.items.list(), "id", "b")
    assert.equal(f.n, 2)`,
  'first / last / contains / pluck / len on a client call': `
    assert.equal(first(client.items.list()).id, "a")
    assert.equal(last(client.items.list()).id, "b")
    assert.ok(contains(pluck(client.items.list(), "id"), "b"))
    assert.equal(len(client.items.list()), 2)`,
  'array literal elements and nested literals': `
    arr = [mongo.getToken("x"), 1]
    nested = { a: { b: [client.items.one()] } }
    assert.equal(arr[0], "tok:x")
    assert.equal(nested.a.b[0].id, "one")`,
  'object spread and merge of async values': `
    sp = merge({ ...mongo.doc() }, { z: 1 })
    assert.equal(sp.d, 1)
    assert.equal(sp.z, 1)`,
  'a method chained on a client call': `
    picked = client.items.list().filter(x => x.id == "a")
    mapped = client.items.list().map(x => x.id).join(",")
    assert.equal(picked.length, 1)
    assert.equal(mapped, "a,b")`,
  'conditional, operators and coalesce': `
    flag = true
    tern = flag ? mongo.getToken("t") : "n"
    bin = "t:" + mongo.getToken("q")
    co = client.items.none() ?? "fallback"
    assert.equal(tern, "tok:t")
    assert.equal(bin, "t:tok:q")
    assert.equal(co, "fallback")`,
  'arguments of a plain function, a method and new': `
    s = JSON.stringify(mongo.doc())
    d = new Date(mongo.ts())
    e = client.items.echo(mongo.getToken("e"))
    assert.equal(s, "{\\"d\\":1}")
    assert.equal(d.getTime(), 0)
    assert.equal(e, "tok:e")`,
  'an async index expression': `
    lookup = { k: 7 }
    assert.equal(lookup[mongo.key()], 7)`,
  'if and for heads outside a UI scenario': `
    hit = false
    if client.items.none() { hit = true }
    assert.equal(hit, false)
    seen = []
    for row in client.items.list() { seen.push(row.id) }
    assert.equal(seen.join(","), "a,b")`,
  'map with a promise-yielding arrow is awaited as Promise.all': `
    ids = ["x", "y"].map(v => client.items.get(v).id)
    objs = ["x"].map(v => ({ t: mongo.getToken(v) }))
    raw = ["x"].map(v => client.items.get(v))
    assert.equal(ids.join(","), "got-x,got-y")
    assert.equal(objs[0].t, "tok:x")
    assert.equal(raw[0].id, "got-x")`,
  'a promise chain is awaited whole, its receiver left a promise': `
    t = client.items.one().then(o => o.id + "!")
    c = mongo.getToken("c").then(v => v.toUpperCase()).catch(e => "no")
    assert.equal(t, "one!")
    assert.equal(c, "TOK:C")`,
  'an arrow whose body is an object holding an async call is async': `
    mk = v => ({ t: mongo.getToken(v) })
    o = mk("m")
    assert.equal(o.t, "tok:m")`,
};

(async () => {
  console.log('\n[async calls nested in expressions — run against async fakes]');
  const names = Object.keys(SHAPES);
  const src = `suite nested {\n${names.map((n, i) => `  test "${i}" [items-get] {${SHAPES[n]}\n  }`).join('\n')}\n}\n`;
  const out = await runSuite(src);
  check('the suite compiles', out.errors.length === 0, JSON.stringify(out.errors.map((e) => e.message || e)));
  for (let i = 0; i < names.length; i++) {
    const res = out.results.find((x) => x.name === String(i));
    check(names[i], res && res.ok, res ? res.error : 'not run');
  }
  const confirm = calls.find((c) => c[0] === 'confirm');
  check('the waitlist token reached the client as a string', confirm && typeof confirm[1].token === 'string');
  {
    const src2 = `suite s {\n  test "t" [items-get] {\n    all = Promise.all(["x"].map(v => client.items.get(v)))\n    p = Promise.resolve().then(() => 1)\n  }\n}\n`;
    const r2 = ikt.compile(src2, { lang: 'node', displayName: 'S', actions: [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/i', pathParams: [], hasBody: false }] });
    const code2 = r2.code || '';
    check('Promise.all over a promise map is not wrapped twice', /Promise\.all\(\['x'\]\.map\(/.test(code2) && !/Promise\.all\(Promise\.all/.test(code2), code2.split('\n').find((l) => l.includes('Promise.all')));
    check('Promise.resolve().then(…) is left a promise', /const p = Promise\.resolve\(\)\.then\(/.test(code2), code2.split('\n').find((l) => l.includes('Promise.resolve')));
  }
  check('no await binds to a whole chain (`await x().find`)', !/[^(]await [\w.]+\([^)]*\)\.(find|filter|map)\(/.test(out.code));

  console.log('\n[async callbacks to the other array methods are refused]');
  for (const m of ['filter', 'find', 'some', 'every', 'forEach', 'reduce', 'findIndex', 'flatMap', 'sort']) {
    const bad = `suite s {\n  test "t" [items-get] {\n    r = rows.${m}(x => client.items.get(x).id)\n  }\n}\n`;
    let msg = '';
    try {
      const r = ikt.compile(bad, { lang: 'node', displayName: 'S', actions: [{ id: 'items-get', version: '1.0.0', method: 'GET', path: '/i', pathParams: [], hasBody: false }] });
      msg = (r.errors || []).map((e) => e.message || String(e)).join('; ');
    } catch (e) { msg = e.message; }
    check(`.${m}(async arrow) is a compile error`, /promise/i.test(msg) && msg.includes(`.${m}(`), msg || 'compiled');
  }

  console.log('\n[scenarios: step arguments and as-blocks]');
  {
    const src = [
      '@integration',
      'scenario "s" {',
      '  state got',
      '  given "seed" (mongo.getToken("s"))',
      '  as "u" {',
      '    when {',
      '      got = client.waitlist.waitlistConfirm({ token: mongo.getToken("u") })',
      '      x = client.items.echo(mongo.getToken("v"))',
      '      y = find(client.items.list(), "id", "a")',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
    const r = ikt.compileScenario(src, { lang: 'node' });
    const code = r.code || '';
    const line = (re) => (code.split('\n').find((l) => re.test(l)) || '').trim();
    check('a step argument is awaited', /steps\['seed'\]\(ctx, state, assert, \(await mongoValidator\.getToken\('s'\)\)\)/.test(code), line(/steps\['seed'\]/));
    check('as-block: an object-literal value is awaited', /token: \(await mongoValidator\.getToken\('u'\)\)/.test(code), line(/getToken\('u'\)/));
    check('as-block: a direct call argument is awaited', /_ctx\.client\.items\.echo\(\(await mongoValidator\.getToken\('v'\)\)\)/.test(code), line(/getToken\('v'\)/));
    check('as-block: a builtin receiver is awaited in parentheses', /\(await _ctx\.client\.items\.list\(\)\)\.find\(/.test(code), line(/items\.list/));
  }

  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nnested-async-await: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
