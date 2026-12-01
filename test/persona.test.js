'use strict';
// Personas outside scenarios: `seed persona "name"` as a statement in any block,
// items made by the host's ctx.persona.create(fields) (client.items items when there
// is no host), the item vocabulary from the compile's personaTypes, and
// `with { … }` fields per item. Run in node (runtime/node.js) and python
// (runtime/python/ikt_api.py); bash says it can't.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

const TYPES = ['epic', 'ticket'];
const PERSONA = `
persona "small-project" {
  epic "Checkout" as checkout {
    ticket "Card payments" ("Take a card") as cards @payments with { status: "Open", role: "BE" }
    ticket "Gift cards" @payments @later
  }
  epic "Search" as search
  link "Depends on" from search to checkout
}
`;
const SUITE = PERSONA + `
suite seeded {
  state made

  before {
    seed persona "small-project"
  }

  test "the before hook seeded the persona and its refs are in state" [notes-list] {
    assert.equal(len(ctx.made), 5)
    assert.ok(state.personaCheckout)
    assert.ok(state.personaCards)
  }

  test "a test can seed it again" [notes-list] {
    seed persona "small-project"
    assert.equal(len(ctx.made), 10)
  }
}
`;
const ACTIONS = [{ id: 'notes-list', version: '1.0.0', method: 'GET', path: '/notes', pathParams: [], hasBody: false }];

function compile(src, lang, extra = {}) {
  return ikt.compile(src, { lang, actions: ACTIONS, personaTypes: TYPES, ...extra });
}

console.log('persona: compile checks');
{
  const r = ikt.compile(PERSONA + 'suite s {\n  test "t" [notes-list] {\n    seed persona "small-project"\n  }\n}\n',
    { lang: 'node', actions: ACTIONS });
  check('the default vocabulary (board/list/card): epic is refused',
    r.errors.some(e => /Unknown persona item type 'epic'.*board, list, card/.test(e.message)),
    r.errors.map(e => e.message).join('; '));
  const r2 = compile('suite s {\n  test "t" [notes-list] {\n    seed persona "nobody"\n  }\n}\n', 'node');
  check('seeding an undeclared persona is an error',
    r2.errors.some(e => /seed persona "nobody": no such persona/.test(e.message)));
  const r3 = compile('persona "p" {\n  epic "A" as a\n  link "L" from a to b\n}\nsuite s {\n  test "t" [notes-list] {\n    seed persona "p"\n  }\n}\n', 'node');
  check('a link naming an undeclared ref is an error',
    r3.errors.some(e => /names 'b', which no item declares/.test(e.message)));
  const r4 = compile('suite s {\n  test "t" [notes-list] {\n    seed = 1\n    seed.persona = 2\n  }\n}\n', 'node');
  check('seed stays an ordinary name everywhere else', r4.errors.length === 0, r4.errors.map(e => e.message).join('; '));
  const bash = compile(SUITE, 'bash');
  check('bash says it cannot seed from a block', bash.errors.length === 0 && /unsupported in bash: seed persona/.test(bash.code));
  // A keyword as a ref or item type, and stray tokens, used to loop the
  // parser until it ran out of memory. Parsed in a child with a timeout so a
  // regression fails here rather than hanging the run.
  const parseIn = (src) => spawnSync('node', ['-e',
    `const ikt=require(${JSON.stringify(path.join(__dirname, '..', 'src'))});`
    + `const a=ikt.parse(ikt.tokenize(${JSON.stringify(src)}));console.log(JSON.stringify(a.errors.map(e=>e.message)))`],
  { timeout: 10000, encoding: 'utf8' });
  const kw = parseIn('persona "p" {\n  folder "d" as area {\n    doc "T" as for\n  }\n  link "L" from area to for\n}\n');
  check('a keyword is an ordinary ref name', kw.status === 0 && kw.stdout.trim() === '[]', kw.stdout + kw.stderr);
  const junk = parseIn('persona "p" {\n  "stray" 42 ( \n  card "ok"\n}\n');
  check('stray tokens are errors, not a hang', junk.status === 0 && JSON.parse(junk.stdout).length > 0,
    `status ${junk.status} ${junk.signal || ''} ${junk.stdout}`);
  const scen = compile(PERSONA +'scenario "seeded in a when" {\n  when {\n    seed persona "small-project"\n  }\n  then {\n    assert.ok(state.personaSearch)\n  }\n}\n', 'node');
  check('a scenario body can seed too, and gets a state', scen.errors.length === 0
    && /await _seedPersona_small_project\(ctx, state\)/.test(scen.code) && /const state = \{\}/.test(scen.code),
    scen.errors.map(e => e.message).join('; '));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ikt-persona-'));
fs.mkdirSync(path.join(tmp, 'helpers'));
fs.mkdirSync(path.join(tmp, 'generated'));

(async () => {
  console.log('persona: node, with a host');
  {
    fs.writeFileSync(path.join(tmp, 'helpers', 'test-framework.js'),
      `module.exports = require(${JSON.stringify(path.join(__dirname, '..', 'runtime', 'node'))});\n`);
    const r = compile(SUITE, 'node');
    check('compiles', r.errors.length === 0, r.errors.map(e => e.message).join('; '));
    const file = path.join(tmp, 'generated', 'seeded.js');
    fs.writeFileSync(file, r.code);
    const fw = require(path.join(__dirname, '..', 'runtime', 'node'));
    fw.reset();
    require(file);
    const made = [];
    const ctx = {
      made,
      persona: {
        root: async () => 'ROOT',
        create: async (fields) => { made.push(fields); return { id: `id${made.length}` }; },
      },
    };
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    const res = await fw.runSuites(['seeded'], ctx);
    console.log = log; console.error = err;
    check('both tests pass', res.passed === 2 && res.failed === 0, JSON.stringify(res.errors));
    const cards = made.find(f => f.title === 'Card payments');
    check('an item gets its type, parent, description, tags and with-fields', cards
      && cards.type === 'ticket' && cards.parentId === 'id1' && cards.description === 'Take a card'
      && JSON.stringify(cards.tags) === '["payments"]' && cards.fields.status === 'Open' && cards.fields.role === 'BE',
      JSON.stringify(cards));
    check('top-level items hang off the host root', made[0].parentId === 'ROOT' && made[0].type === 'epic');
    const link = made.find(f => f.type === 'link');
    check('a link names both ends by id', link && link.parentId === 'id4' && link.linkedItemId === 'id1', JSON.stringify(link));
  }

  console.log('persona: node, client.items by default');
  {
    const r = ikt.compile(`
persona "board" {
  board "Kanban" as main {
    card "Fix login" @urgent @bug
    card "Plain" ("words") with { type: "ignored", checked: true }
  }
}
suite default_items {
  test "seeds items" [notes-list] {
    seed persona "board"
    assert.equal(state.personaMain, "i1")
  }
}
`, { lang: 'node', actions: ACTIONS });
    const file = path.join(tmp, 'generated', 'default_items.js');
    fs.writeFileSync(file, r.code);
    const fw = require(path.join(__dirname, '..', 'runtime', 'node'));
    fw.reset();
    require(file);
    const sent = [];
    const ctx = { client: { items: {
      itemsGetRoot: async () => ({ id: 'R' }),
      itemsCreate: async (item) => { sent.push(item); return { item: { id: `i${sent.length}` } }; },
    } } };
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    const res = await fw.runSuites(['default_items'], ctx);
    console.log = log; console.error = err;
    check('passes', res.passed === 1, JSON.stringify(res.errors));
    check('tags become the @-description, as they always did', JSON.stringify(sent[1])
      === JSON.stringify({ title: 'Fix login', type: 'card', parentId: 'i1', position: 0, description: '@urgent @bug' }),
      JSON.stringify(sent[1]));
    check('a description with no tags is sent as written', sent[2].description === 'words' && !('tags' in sent[2]));
    check('with-fields are merged in, the item\'s own keys winning', sent[2].checked === true && sent[2].type === 'card'
      && !('fields' in sent[2]), JSON.stringify(sent[2]));
    check('the root comes from itemsGetRoot', sent[0].parentId === 'R');
  }

  console.log('persona: python, with a host');
  if (spawnSync('python3', ['--version']).error) {
    console.log('  python3 not on PATH — skipped');
  } else {
    const runtime = path.join(__dirname, '..', 'runtime', 'python');
    fs.writeFileSync(path.join(tmp, 'helpers', 'test_framework.py'),
      `import sys\nsys.path.insert(0, ${JSON.stringify(runtime)})\nfrom ikt_api import *  # noqa\n`);
    fs.writeFileSync(path.join(tmp, 'helpers', '__init__.py'), '');
    const r = compile(SUITE, 'python');
    check('compiles', r.errors.length === 0, r.errors.map(e => e.message).join('; '));
    const file = path.join(tmp, 'generated', 'seeded.py');
    fs.writeFileSync(file, r.code);
    fs.writeFileSync(path.join(tmp, 'host.py'), `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(runtime)})
import ikt_api

made = []
class Host:
    def root(self):
        return "ROOT"
    def create(self, fields):
        made.append(fields)
        return {"id": "id%d" % len(made)}

@contextlib.contextmanager
def context(name):
    yield {"made": made, "persona": Host()}

results = ikt_api.run_modules(sys.argv[1:], context)
print(json.dumps({"results": [r._asdict() for r in results], "made": made}))
`);
    const run = spawnSync('python3', [path.join(tmp, 'host.py'), file], { encoding: 'utf8' });
    let out;
    try { out = JSON.parse(run.stdout.trim().split('\n').pop()); } catch (e) {
      check('the host produced results', false, run.stdout + run.stderr);
    }
    if (out) {
      check('both tests pass', out.results.length === 2 && out.results.every(x => x.ok), JSON.stringify(out.results));
      const cards = out.made.find(f => f.title === 'Card payments');
      check('an item gets its with-fields and tags', cards && cards.fields.status === 'Open'
        && cards.parentId === 'id1' && JSON.stringify(cards.tags) === '["payments"]', JSON.stringify(cards));
      const link = out.made.find(f => f.type === 'link');
      check('a link names both ends by id', link && link.parentId === 'id4' && link.linkedItemId === 'id1');
    }
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.error(`persona: ${failures} failed`); process.exit(1); }
  console.log('persona: ok');
})();
