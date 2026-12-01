/**
 * Identifiers that collide with Object.prototype must tokenise as identifiers.
 *
 * KEYWORD_ALIASES was a plain object literal, so `KEYWORD_ALIASES['toString']`
 * found the inherited function, which is truthy, and the tokenizer emitted a
 * token whose TYPE was `function toString() { [native code] }`. The parser then
 * reported "Unexpected token 'toString' (function toString() ...)" — a message
 * that points nowhere near the cause. Every name on Object.prototype was
 * affected, so `buf.toString()`, `x.valueOf()` and a field called `constructor`
 * were all unparseable.
 */
const assert = require('assert');
const { tokenize, T } = require('../src/tokenizer');
const { compileUnit } = require('../src/index');

const PROTO_NAMES = [
  'toString', 'valueOf', 'constructor', 'hasOwnProperty',
  'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
];

for (const name of PROTO_NAMES) {
  const tokens = tokenize(`x = a.${name}()`);
  const found = tokens.find((t) => t.value === name);
  assert.ok(found, `${name} produced no token`);
  assert.strictEqual(found.type, T.IDENT, `${name} must tokenise as an identifier, not as an inherited prototype member`);
}

// End to end through the unit compiler, which is where this surfaced.
const { code, errors } = compileUnit(`
unit "prototype-named members" {
  require { captureRawBody } from "./x"

  test "a buffer's toString is callable" {
    b = Buffer.from("hi")
    assert.strictEqual(b.toString(), "hi")
    assert.strictEqual(b.constructor.name, "Buffer")
  }
}
`);
assert.deepStrictEqual(errors, [], 'compileUnit reported errors: ' + JSON.stringify(errors));
assert.ok(code.includes('b.toString()'), 'the emitted jest must call .toString()');

console.log('✓ tokenizer-prototype-names');
