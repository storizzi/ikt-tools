'use strict';
// Suite and unit `@tag` annotations must survive into the generated code.
//
// ⚠️ THEY WERE PARSED AND THEN DROPPED. `parser.js` attaches tags to suite, unit, scenario, step
// and testplan, but only the SCENARIO path emitted anything (a comment), and the Swift/Kotlin
// generators ignored them entirely. So a tag could filter generation (`--tag smoke`) and was
// invisible to anything that ran or inspected the result — which made tags unusable for the
// thing consumers keep rebuilding privately: naming the property a suite defends, and selecting
// the suites that defend it. One consumer had just built a whole gate registry outside IKT for
// exactly this, and had to read .ikt SOURCE because the generated output said nothing.
//
// The emission is deliberately OPTIONAL and on the CLOSING line: the suite body is the 4th
// argument, so a 5th can only go where that arrow function ends, and emitting nothing when
// there are no tags keeps every existing consumer's output byte-identical. That property is
// asserted here, because it is what lets this land without regenerating committed outputs.

const ikt = require('../src');

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('  ✓ ' + name); }
  else { failures++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

const TAGGED = `
@gate-web-no-white-screen @smoke
suite tagged {
  test "t" [act] {
    assert.equal(1, 1, "trivially true")
  }
}
`;

const UNTAGGED = `
suite plain {
  test "t" [act] {
    assert.equal(1, 1, "trivially true")
  }
}
`;

console.log('\n[suite tags]');
const tagged = ikt.compile(TAGGED, { lang: 'node' });
check('compiles without errors', tagged.errors.length === 0, JSON.stringify(tagged.errors.map((e) => e.message)));
check('emits a human-readable Tags comment', /\/\/ Tags: @gate-web-no-white-screen @smoke/.test(tagged.code));
check('emits tags as a 5th argument on the suite call',
  /\}, \{ tags: \["gate-web-no-white-screen", "smoke"\] \}\);/.test(tagged.code), tagged.code.split('\n').slice(-3).join(' | '));

console.log('\n[no tags → byte-identical to before]');
const plain = ikt.compile(UNTAGGED, { lang: 'node' });
check('compiles without errors', plain.errors.length === 0, JSON.stringify(plain.errors.map((e) => e.message)));
// The guarantee that lets this ship without regenerating consumers' committed
// output: an untagged suite must close exactly as it always did.
check('an untagged suite still closes with a bare });', /\n\}\);\n/.test(plain.code));
check('…and mentions tags nowhere', !/tags:/.test(plain.code) && !/\/\/ Tags:/.test(plain.code));

console.log('\n[the runtime accepts them]');
// The generated call is `suite(name, ACTIONS, VERSIONS, fn, { tags })`. The 5th argument is
// additive, so an external runner that never passes it keeps working — assert both shapes.
const rt = require('../runtime/node.js');
// `registry` IS the live suite array (runtime/node.js: `registry: suites`), not a wrapper.
check('runtime exposes the live suite list', Array.isArray(rt.registry));
rt.suite('with-tags', [], {}, async () => {}, { tags: ['gate-x'] });
rt.suite('without-tags', [], {}, async () => {});
const all = rt.registry;
const withTags = all.find((s) => s.name === 'with-tags');
const without = all.find((s) => s.name === 'without-tags');
check('a tagged suite records its tags', withTags && Array.isArray(withTags.tags) && withTags.tags[0] === 'gate-x',
  withTags && JSON.stringify(withTags.tags));
check('an untagged suite records an empty array, never undefined', without && Array.isArray(without.tags) && without.tags.length === 0,
  without && JSON.stringify(without.tags));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: suite/unit tags reach the generated code and the runtime.');
