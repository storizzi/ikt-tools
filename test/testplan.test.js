'use strict';
// Test plans compile to a TestPlan JSON document and a shell orchestration
// script. What is app-specific - endpoints, action ids, auth header, batch
// action names, tester defaults, deploy lanes - is a profile: the original app's by
// default (so its output is unchanged), any other app's through
// compile(src, { testplan: { ... } }).

const assert = require('assert');
const { compile } = require('../src/index.js');

const SRC = `
testplan "Release 2" {
  cohort "core" {
    provision { email: "a@x.test", role: "beta-tester" }
    provision { name: "Bee" }
  }
  area "Boards" {
    testcase "Create a board" {
      priority: "high"
      steps: ["Open", "Create"]
      expected: "A board"
    }
  }
  deploy { testflight: "beta" }
  teardown { preserveResults: false }
}
`;

function build(options) {
  const r = compile(SRC, Object.assign({ lang: 'node' }, options || {}));
  assert.deepStrictEqual(r.errors, []);
  return r.code;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok   ' + name);
}

test('the default profile is the built-in one', () => {
  const code = build();
  assert.ok(code.includes('# Test Plan Orchestration — Release 2'));
  assert.ok(code.includes('curl -s -X POST "$API_BASE/api/admin/batch/$action_id"'));
  assert.ok(code.includes('-H "X-Action-Id: admin-testplans-create"'));
  assert.ok(code.includes('-H "X-API-Key: $API_KEY"'));
  assert.ok(code.includes('TEST_PLAN_ID=$(jq -r ".id" /tmp/testplan-result.json)'));
  assert.ok(code.includes('run_batch "provision-beta-tester" \'{"email":"a@x.test"'));
  assert.ok(code.includes('{"email":"tester@ikt.test","name":"Bee"'), 'tester default email');
  assert.ok(code.includes('run_batch "provision-test-cycle"'));
  assert.ok(code.includes('run_batch "ios-build" \'{"lane": "testflight_beta"}\''));
  assert.ok(code.includes('echo "Build deployed to TestFlight"'));
  assert.ok(code.includes('run_batch collect-test-results'));
  assert.ok(code.includes('run_batch teardown-test-cycle'));
  assert.ok(code.includes('API_BASE="${API_BASE:-https://localhost:3213}"'));
});

test('another app\'s profile replaces every default-profile value', () => {
  const code = build({ testplan: {
    title: 'Example Test Plan',
    apiBase: 'http://localhost:9000',
    authHeader: 'Authorization',
    plan: { path: '/api/plans', actionId: 'plans-create', idField: '.data.id' },
    batch: { path: '/api/jobs/', actionId: 'jobs-run' },
    actions: { provisionTester: 'add-tester', provisionCycle: 'start-cycle', collectResults: 'collect',
               teardownCycle: 'end-cycle', deploy: 'ship' },
    tester: { email: 'tester@example.local' },
    deployLanes: { testflight: { internal: 'tf-int', beta: 'tf-beta' } },
  } });
  for (const s of ['/api/admin', 'admin-', 'X-API-Key', 'provision-',
                   'ios-build', 'collect-test-results', 'teardown-test-cycle', '3213', 'testflight_']) {
    assert.ok(!code.includes(s), 'left over: ' + s);
  }
  assert.ok(code.includes('# Example Test Plan — Release 2'));
  assert.ok(code.includes('curl -s -X POST "$API_BASE/api/jobs/$action_id"'));
  assert.ok(code.includes('-H "Authorization: $API_KEY"'));
  assert.ok(code.includes('TEST_PLAN_ID=$(jq -r ".data.id" /tmp/testplan-result.json)'));
  assert.ok(code.includes('{"email":"tester@example.local"'));
  assert.ok(code.includes('run_batch "ship" \'{"lane": "tf-beta"}\''));
  assert.ok(code.includes('API_BASE="${API_BASE:-http://localhost:9000}"'));
});

test('a partial profile keeps the rest of the default, map by map', () => {
  const code = build({ testplan: { actions: { deploy: 'android-build' }, tester: { role: 'qa' } } });
  assert.ok(code.includes('run_batch "android-build" \'{"lane": "testflight_beta"}\''));
  assert.ok(code.includes('run_batch "provision-test-cycle"'), 'other actions kept');
  assert.ok(code.includes('tester@ikt.test'), 'tester email kept');
});

test('a deploy key the profile names picks its lane', () => {
  const r = compile(SRC.replace('testflight: "beta"', 'store: "play"'), { lang: 'node',
    testplan: { deployLanes: { store: { play: 'play_internal' } } } });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.code.includes('run_batch "ios-build" \'{"lane": "play_internal"}\''));
  assert.ok(r.code.includes('echo "Build deployed (store: play_internal)"'));
});

console.log(passed + ' passed');
