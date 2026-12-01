'use strict';
// Smoke test for the ported IKT core. Proves the dependency-free compiler
// (tokenize -> parse -> generate) works for all three target languages from a
// single .ikt source. This is the app-agnostic baseline; per-app adapters and
// runtime harnesses are layered on top (see README).
const assert = require('assert');
const ikt = require('../src');

const SOURCE = `
# Minimal app-agnostic suite — no app-specific (mongo/persona) features used.
suite demo {
  state itemId

  before {
    res = client.demo.demoCreate({ title: "Hello" })
    state.itemId = res.id
  }

  test "GET an item by id" [demo-get] {
    res = client.demo.demoGet(state.itemId)
    assert.isObject(res, "should be an object")
    assert.equal(res.id, state.itemId)
  }

  after {
    try {
      if state.itemId {
        client.demo.demoDelete(state.itemId)
      }
    }
  }
}
`;

// Node/Python only need id + version; Bash also needs method/path/pathParams/hasBody.
const ACTIONS = [
  { id: 'demo-create', version: '1.0.0', method: 'POST', path: '/demo', pathParams: [], hasBody: true },
  { id: 'demo-get', version: '1.0.0', method: 'GET', path: '/demo/{id}', pathParams: ['id'], hasBody: false },
  { id: 'demo-delete', version: '1.0.0', method: 'DELETE', path: '/demo/{id}', pathParams: ['id'], hasBody: false },
];

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('IKT core smoke test\n');

for (const lang of ['node', 'python', 'bash']) {
  console.log(`[${lang}]`);
  const result = ikt.compile(SOURCE, {
    lang,
    displayName: 'Demo',
    description: 'Smoke-test suite',
    actions: ACTIONS,
  });
  check('compiles with no parse/generation errors', result.errors.length === 0,
    JSON.stringify(result.errors));
  check('produces non-empty code', typeof result.code === 'string' && result.code.length > 0,
    `${result.code && result.code.length} chars`);
  check('returns the parsed AST', result.ast && result.ast.suites && result.ast.suites.length === 1);
}

// Language-specific shape checks (the same source must emit idiomatic code per target).
const node = ikt.compile(SOURCE, { lang: 'node', displayName: 'Demo', description: '', actions: ACTIONS }).code;
check('node: emits suite wrapper', /suite\(\s*['"]demo['"]/.test(node), 'no suite() call');
check('node: emits camelCase client call', node.includes('demoGet'), 'missing demoGet');

const py = ikt.compile(SOURCE, { lang: 'python', displayName: 'Demo', description: '', actions: ACTIONS }).code;
check('python: snake_cases the method', py.includes('demo_get'), 'missing demo_get');

const bash = ikt.compile(SOURCE, { lang: 'bash', displayName: 'Demo', description: '', actions: ACTIONS }).code;
check('bash: resolves action to api_call', /api_call\s+GET/.test(bash), 'no api_call GET');

console.log('');
if (failures > 0) {
  console.error(`FAILED: ${failures} check(s) failed.`);
  process.exit(1);
}
console.log('PASSED: IKT core ports cleanly and generates node/python/bash.');
