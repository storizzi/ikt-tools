'use strict';
/**
 * `assert.shape` / `assert.shapeExact` — one assertion for a response's WHOLE shape.
 *
 * Why this exists
 * ---------------
 * The alternative in the corpus is a pile of `assert.ok(res.x)` lines. That pile
 * has three specific blind spots, and this assertion is built to close each one
 * and to tell them apart when it fails:
 *
 *   1. A RENAMED field. `assert.ok(res.title)` on a response that now calls it
 *      `name` fails with "Expected truthy, got undefined" — which reads as "the
 *      value is empty", not "the field is gone". Worse, the pile usually only
 *      covers the two or three fields someone happened to care about, so a rename
 *      of any other field is not noticed at all.
 *   2. A field whose TYPE drifted. `assert.ok(res.count)` passes for `3`, `"3"`,
 *      `[]` and `{}` alike — and `"3"` is exactly the regression a client breaks on.
 *      It also *fails* for the legitimate `0`, so authors delete it.
 *   3. A field that APPEARED. Nothing in the pile can see one. A response that
 *      starts carrying `passwordHash`, or an internal `_id`, is invisible to a
 *      test that only names the fields it wants.
 *
 * So a failure separates the three, and names every offending field at once
 * rather than dying on the first:
 *
 *   Shape mismatch (1 missing, 1 wrong type, 1 unexpected):
 *     missing:    "shareRoleId" (expected string)
 *     wrong type: "count" — expected number, got string (3)
 *     unexpected: "passwordHash" (string) — not in the expected shape
 *
 * Openness is a DELIBERATE two-verb choice, not an option flag:
 *   - `assert.shape(res, {...})`      — extra keys are allowed. This is what you
 *     want almost everywhere: a server may add a field without breaking a client,
 *     and a suite that fails on every additive change gets its assertions deleted.
 *   - `assert.shapeExact(res, {...})` — extra keys FAIL. Use it where the key set
 *     is itself the contract: a response that must not leak, a projection, a
 *     public payload, a settings blob a client round-trips.
 *
 * Spec grammar (the value against each key)
 * -----------------------------------------
 *   "string" | "number" | "boolean" | "object" | "array" | "null" | "function" | "any"
 *   "string?"          optional — absent, null or undefined all pass
 *   "string|null"      union — any listed type passes
 *   { … }              nested shape, checked recursively with the same openness
 *   [ spec ]           an array whose EVERY element matches `spec` (`[]` = any array)
 *   true / 42 / "…"    a non-type literal is compared for equality
 *
 * `"any"` still requires the key to be PRESENT — it is how you say "I don't care
 * what this is, but it must exist", which is precisely the renamed-field case.
 *
 * The implementation is a single factory so that ONE copy of it serves both
 * consumers: the runtime (`runtime/node.js`) calls the factory directly, and the
 * unit-suite preamble in `gen-node` inlines `makeShapeAsserts.toString()`. The
 * older vocabulary helpers are hand-mirrored in both places and have drifted;
 * emitting the same function source removes that possibility here.
 */

/**
 * @param {(msg:string, fallback:string) => never} fail  the caller's failure thrower
 * @param {(v:any) => string} j                          the caller's safe JSON stringifier
 * @returns {{ shape: Function, shapeExact: Function }}
 */
function makeShapeAsserts(fail, j) {
  const TYPES = {
    string: (v) => typeof v === 'string',
    number: (v) => typeof v === 'number' && !Number.isNaN(v),
    boolean: (v) => typeof v === 'boolean',
    object: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    array: (v) => Array.isArray(v),
    null: (v) => v === null,
    function: (v) => typeof v === 'function',
    any: () => true,
  };

  const typeName = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

  // Is this spec string a TYPE spec (as opposed to a literal to compare)?
  const isTypeSpec = (s) => String(s).replace(/\?$/, '').split('|').every((t) => Object.prototype.hasOwnProperty.call(TYPES, t.trim()));

  function walk(value, spec, path, exact, out) {
    // Nested object spec
    if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      if (!TYPES.object(value)) {
        out.wrongType.push({ path, expected: 'object', got: typeName(value), value });
        return;
      }
      compare(value, spec, path, exact, out);
      return;
    }
    // Array-of spec: [] = any array, [spec] = every element matches
    if (Array.isArray(spec)) {
      if (!Array.isArray(value)) {
        out.wrongType.push({ path, expected: 'array', got: typeName(value), value });
        return;
      }
      if (spec.length) {
        for (let i = 0; i < value.length; i++) walk(value[i], spec[0], `${path}[${i}]`, exact, out);
      }
      return;
    }
    // Type spec string
    if (typeof spec === 'string' && isTypeSpec(spec)) {
      const optional = spec.endsWith('?');
      const alts = spec.replace(/\?$/, '').split('|').map((t) => t.trim());
      if (optional && (value === null || value === undefined)) return;
      if (alts.some((t) => TYPES[t](value))) return;
      out.wrongType.push({ path, expected: alts.join('|') + (optional ? '?' : ''), got: typeName(value), value });
      return;
    }
    // Literal
    if (value !== spec) out.wrongType.push({ path, expected: `= ${j(spec)}`, got: typeName(value), value });
  }

  function compare(value, spec, prefix, exact, out) {
    for (const key of Object.keys(spec)) {
      const path = prefix ? `${prefix}.${key}` : key;
      const sub = spec[key];
      const optional = typeof sub === 'string' && sub.endsWith('?');
      const present = Object.prototype.hasOwnProperty.call(value, key);
      if (!present) {
        if (!optional) out.missing.push({ path, expected: typeof sub === 'string' ? sub : (Array.isArray(sub) ? 'array' : 'object') });
        continue;
      }
      walk(value[key], sub, path, exact, out);
    }
    if (exact) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(spec, key)) {
          const path = prefix ? `${prefix}.${key}` : key;
          out.unexpected.push({ path, got: typeName(value[key]) });
        }
      }
    }
  }

  function check(value, spec, msg, exact) {
    const label = exact ? 'assert.shapeExact' : 'assert.shape';
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      fail(msg, `${label}: the expected shape must be an object literal, got ${typeName(spec)}`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail(msg, `${label}: expected an object to match the shape, got ${typeName(value)}${value === undefined ? '' : ' ' + j(value)}`);
    }
    const out = { missing: [], wrongType: [], unexpected: [] };
    compare(value, spec, '', exact, out);
    const n = out.missing.length + out.wrongType.length + out.unexpected.length;
    if (!n) return;
    const counts = [];
    if (out.missing.length) counts.push(`${out.missing.length} missing`);
    if (out.wrongType.length) counts.push(`${out.wrongType.length} wrong type`);
    if (out.unexpected.length) counts.push(`${out.unexpected.length} unexpected`);
    const lines = [`Shape mismatch (${counts.join(', ')}):`];
    for (const m of out.missing) lines.push(`  missing:    "${m.path}" (expected ${m.expected})`);
    for (const w of out.wrongType) lines.push(`  wrong type: "${w.path}" — expected ${w.expected}, got ${w.got} (${j(w.value)})`);
    for (const u of out.unexpected) lines.push(`  unexpected: "${u.path}" (${u.got}) — not in the expected shape`);
    fail(msg ? `${msg}\n${lines.join('\n')}` : lines.join('\n'), lines.join('\n'));
  }

  return {
    shape(value, spec, msg) { check(value, spec, msg, false); },
    shapeExact(value, spec, msg) { check(value, spec, msg, true); },
  };
}

module.exports = { makeShapeAsserts };
