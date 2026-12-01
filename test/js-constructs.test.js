'use strict';
// Four everyday JavaScript constructs that IKT source refused:
//
// 1. Regex literals — `html.match(/<img[^>]*>/g) || []` failed with
//    "Unexpected token '/'": every '/' was division. The tokenizer now decides
//    the way JavaScript lexers do, by the token before it: division after a
//    value (name, number, string, ')' ']' '}'), a regex anywhere else.
// 2. Block-bodied arrows — `f = (url) => { … }` — pinned here in every block
//    kind (unit test, fn, API test, scenario clause), with the constructs below
//    inside them.
// 3. Shorthand properties — `{ fetchImage }` was "Expected ':' after property
//    name".
// 4. Braceless if / else — `if (x) return y`, `if (x) foo()` were
//    "Expected '{'".
//
// The node output is not only inspected but RUN on the shared runtime.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ikt = require('../src');
const fw = require('../runtime/node');

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}
const msgs = r => JSON.stringify((r.errors || []).map(e => e.message));
const codeOf = r => (r.files || []).map(f => f.content || f.code || '').join('\n') + (r.code || '');

async function runShared(code, name) {
  const runtimePath = path.resolve(__dirname, '..', 'runtime', 'node.js');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-')), `${name}.js`);
  fs.writeFileSync(file, code.replace("require('ikt-tools/runtime/node')", `require(${JSON.stringify(runtimePath)})`));
  fw.reset();
  require(file);
  return fw.runSuites([name], {});
}

function emitted(expr) {
  const src = `unit "u" {\n  test "t" {\n    y = ${expr}\n    assert.ok(y)\n  }\n}\n`;
  const r = ikt.compileUnit(src, { lang: 'node' });
  const line = ((r.code || '').split('\n').find(l => l.includes('y =')) || '').trim();
  return { errors: r.errors || [], line };
}

(async () => {
  console.log('[1. regex or division — by the token before the /]');
  const types = src => ikt.tokenize(src).filter(t => t.type !== 'newline' && t.type !== 'eof').map(t => t.type);
  check('a / b is division', types('a / b').join(' ') === 'ident / ident');
  check('(a + b) / 2 is division', types('(a + b) / 2').includes('/'));
  check('x[0] / 2 / 3 is division twice', types('x[0] / 2 / 3').filter(t => t === '/').length === 2);
  check('"s" / 2 is division', types('"s" / 2').includes('/'));
  check('state / 2 is division (keyword used as a name)', types('state / 2').includes('/'));
  for (const [label, src] of [
    ['after (', 's.match(/a/)'],
    ['after =', 'r = /a/'],
    ['after ,', 'f(s, /a/g)'],
    ['after ||', 'x || /a/'],
    ['after &&', 'x && /a/'],
    ['after !', '!/a/.test(s)'],
    ['after [', '[/a/, /b/]'],
    ['after :', '{ re: /a/ }'],
    ['after ?', 'c ? /a/ : /b/'],
    ['after return', 'return /a/.test(s)'],
    ['at the start of a line', 'x = 1\n/a/.test(s)'],
  ]) {
    check(`regex ${label}`, types(src).includes('regex'), types(src).join(' '));
  }
  const re = ikt.tokenize('x = /<img[^>/]*>\\/#x/gi').find(t => t.type === 'regex');
  check('a class may hold a slash, an escaped slash does not end it, # is not a comment',
    re && re.pattern === '<img[^>/]*>\\/#x' && re.flags === 'gi', JSON.stringify(re));
  check('a lone / with no closing / on its line falls back to division (and is reported)',
    ikt.compileUnit('unit "u" {\n  test "t" {\n    x = (/ 2)\n  }\n}\n', { lang: 'node' }).errors.length > 0);

  let r = emitted('a.contentHtml.match(/<img[^>]*>/g) || []');
  check('match(/<img[^>]*>/g) || [] emits the regex verbatim', r.errors.length === 0 && r.line.includes('.match(/<img[^>]*>/g) || [])'), msgs(r) + ' :: ' + r.line);
  r = emitted('/\\.\\.\\/Images\\/x\\.png/g');
  check('/\\.\\.\\/Images\\/x\\.png/g emits verbatim', r.errors.length === 0 && r.line.includes('/\\.\\.\\/Images\\/x\\.png/g'), msgs(r) + ' :: ' + r.line);
  r = emitted('n / 2 + total / count');
  check('division still emits as division', r.errors.length === 0 && r.line.includes('((n / 2) + (total / count))'), msgs(r) + ' :: ' + r.line);

  console.log('\n[2-4. shorthand, braceless if/else, block arrows — compiled and RUN]');
  const UNIT = `
unit "jsconstructs" {
  fn png() {
    return "PNG"
  }

  fn classify(n) {
    if (n < 0) return "negative"
    if (n == 0) return "zero"
    else if (n < 10) return "small"
    else return "large"
  }

  fn embed(html, opts) {
    out = html
    found = html.match(/<img src="([^"]+)"\\/>/g) || []
    each tag in found {
      url = tag.replace(/^<img src="/, "").replace(/"\\/>$/, "")
      bytes = opts.fetchImage(url)
      if (bytes) out = out.replace(url, "../Images/x.png")
      else out = out.replace(tag, "")
    }
    return { html: out, count: found.length }
  }

  test "block-bodied arrow, shorthand property, regex, braceless if" {
    fetched = []
    fetchImage = (url) => {
      fetched.push(url)
      if (url.includes("good")) { return png() }
      return null
    }
    html = "<p>a</p><img src=\\"https://cdn.test/good.png\\"/><img src=\\"https://cdn.test/bad.png\\"/>"
    res = embed(html, { fetchImage })
    assert.equal(fetched, ["https://cdn.test/good.png", "https://cdn.test/bad.png"])
    assert.equal(res.count, 2)
    assert.equal((res.html.match(/\\.\\.\\/Images\\/x\\.png/g) || []).length, 1)
    assert.ok(!res.html.includes("bad.png"))
  }

  test "braceless if and else, as statements" {
    hits = 0
    if (hits == 0) hits = hits + 1
    if (hits > 5) hits = 100
    else hits = hits + 10
    [1, 2].forEach((x) => {
      if (x == 2) hits = hits + x
    })
    assert.equal(hits, 13)
    assert.equal(classify(-1), "negative")
    assert.equal(classify(0), "zero")
    assert.equal(classify(3), "small")
    assert.equal(classify(30), "large")
  }

  test "shorthand mixed with ordinary keys, spread and trailing comma" {
    a = 1
    b = 2
    rest = { c: 3 }
    o = { a, b: b * 10, ...rest, }
    p = {
      a
      # a comment after a shorthand
    }
    assert.equal(o, { a: 1, b: 20, c: 3 })
    assert.equal(p, { a: 1 })
  }

  test "regex flags, test() and a parenthesised if followed by [" {
    s = "Hello World"
    assert.ok(/world/i.test(s))
    assert.ok(!/world/.test(s))
    half = s.length / 2
    assert.equal(half, 5.5)
    seen = []
    if (s) [1, 2].forEach((x) => { seen.push(x) })
    assert.equal(seen, [1, 2])
  }
}
`;
  const unit = ikt.compileUnit(UNIT, { lang: 'node', runtime: 'shared' });
  check('the unit compiles', unit.errors.length === 0, msgs(unit));
  if (unit.errors.length === 0) {
    const res = await runShared(unit.code, 'jsconstructs');
    check('…and RUNS: every test passes', res.failed === 0 && res.passed === 4, JSON.stringify(res.errors));
  }

  console.log('\n[the same constructs in an API test and in scenario clauses]');
  const api = ikt.compile(`suite s {
  test "t" [x] {
    f = (u) => {
      if (u) return /a/.test(u)
      return false
    }
    o = { f }
    if (o.f("a")) state.ok = true
    else state.ok = false
  }
}
`, { lang: 'node', displayName: 'S', actions: [{ id: 'x', version: '1.0.0', method: 'GET', path: '/x', pathParams: [], hasBody: false }] });
  check('API test (node) compiles', api.errors.length === 0, msgs(api));
  check('…with the regex, shorthand and braceless if in its output', /\/a\/\.test\(u\)/.test(codeOf(api)) && /f: f/.test(codeOf(api)), codeOf(api).split('\n').filter(l => /test\(u\)|f: f/.test(l)).join(' | '));

  const scen = ikt.compile(`
scenario "constructs in clauses" {
  given {
    pick = (s) => {
      m = s.match(/(\\d+)/)
      if (m) return Number(m[1])
      return 0
    }
  }
  when {
    n = pick("item 42")
    box = { n }
  }
  and {
    if (box.n > 40) box.big = true
    else box.big = false
  }
  then {
    assert.equal(box, { n: 42, big: true })
  }
}
`, { lang: 'node' });
  check('scenario given/when/and/then compile', scen.errors.length === 0, msgs(scen));

  const ui = ikt.compile(`profile "p" {\n  driver: "web"\n}\n@ui\nscenario "s" {\n  given {\n    use profile "p"\n    f = (s) => {\n      if (/x/.test(s)) return 1\n      return 2\n    }\n    o = { f }\n  }\n  when {\n    if (o.f("x") == 1) state.v = 1\n    else state.v = 2\n  }\n}\n`, { lang: 'node' });
  const uiCode = codeOf(ui);
  check('UI scenario compiles them too', ui.errors.length === 0 && uiCode.includes('if (/x/.test(s))') && uiCode.includes('o = { f: f }'), msgs(ui));

  console.log('\n[python and bash]');
  const py = ikt.compileUnit(`unit "u" {\n  test "t" {\n    ok = /wor ld/i.test(s)\n    o = { ok }\n    if (ok) x = 1\n    else x = 2\n  }\n}\n`, { lang: 'python' });
  const pyCode = py.code || '';
  check('python compiles', py.errors.length === 0, msgs(py));
  check("python: a regex is re.compile(…, re.I)", pyCode.includes(`__import__('re').compile("wor ld", __import__('re').I)`), (pyCode.split('\n').find(l => l.includes('compile')) || '').trim());
  check('python: shorthand is a key/value pair', /['"]ok['"]: ok/.test(pyCode), (pyCode.split('\n').find(l => l.includes('o =')) || '').trim());
  check('python: braceless if/else becomes if/else', /if [^\n]*ok[^\n]*:\n\s+x = 1\n\s*else:\n\s+x = 2/.test(pyCode), pyCode);

  const bash = ikt.compile(`suite s {\n  test "t" [x] {\n    r = /a/\n  }\n}\n`, { lang: 'bash', displayName: 'S', actions: [{ id: 'x', version: '1.0.0', method: 'GET', path: '/x', pathParams: [], hasBody: false }] });
  check('bash says a regex is unsupported rather than guessing', bash.errors.length === 0 && codeOf(bash).includes('unsupported in bash: regex literal'), msgs(bash));

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\njs-constructs: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
