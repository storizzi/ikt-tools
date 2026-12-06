'use strict';

/**
 * Node's built-in `assert` covers ok/equal/strictEqual/deepStrictEqual and stops
 * there. IKT's vocabulary is wider — includes, isObject, notEmpty, every — and
 * scenario tests get that from the IKT runtime. UNIT tests compile to bare jest
 * and required node's assert directly, so exactly the same source line worked in
 * one kind of suite and died with "assert.includes is not a function" in the
 * other. Nothing in the language says the vocabulary is narrower here; an author
 * finds out by running it.
 *
 * So the unit preamble carries the missing vocabulary with it. Inline rather than
 * imported: the generated file lands wherever the consumer keeps its tests, and
 * must not depend on being able to resolve the compiler package from there.
 */
const { makeShapeAsserts } = require('../../runtime/assert-shape');
// totp() is emitted as its own source, inline — a compiled test then needs no
// run-time dependency on this package (see runtime/totp.js).
const TOTP_SOURCE = require('../../runtime/totp').totp.toString();
const WAIT_UNTIL_SOURCE = require('../../runtime/wait').waitUntil.toString();


/**
 * Inline size expression for len/count/isEmpty/notEmpty: arrays and strings by
 * `.length`, plain objects by their own keys. Inline (an IIFE) rather than a
 * runtime helper so it works in every emitted mode — API suites, UI scenarios
 * and jest units — without an import.
 *
 * ⚠️ null/undefined THROW, they are never sized as 0. The first cut of object
 * sizing (b001a62) answered 0 for them, and that quietly inverted the meaning
 * of the commonest emptiness assertion there is: `assert len(res.messages) == 0`
 * used to FAIL when the response had no `messages` field at all (`.length` of
 * undefined threw) and then started to PASS — a missing field became
 * indistinguishable from an empty one, so a response that had lost the field
 * entirely satisfied every "it is empty" check written against it. Python's
 * len(None) raises too, so this is also the behaviour the other targets have.
 * A test that genuinely accepts an absent field says so: `len(x ?? [])`.
 *
 * `fn` only feeds the message, which names the builtin and the argument as
 * emitted, so the failure points at the line that asked.
 */
/** The source-like text of an emitted argument for a message: `(await x())` → `x()`. */
function unawaitedLabel(arg) {
  if (!arg.startsWith('(await ') || !arg.endsWith(')')) return arg.replace(/^await /, '');
  // Only when the outer parentheses enclose the whole argument.
  let depth = 0;
  for (let i = 0; i < arg.length; i++) {
    if (arg[i] === '(') depth++;
    else if (arg[i] === ')') { depth--; if (depth === 0 && i < arg.length - 1) return arg; }
  }
  return arg.slice(7, -1);
}

function sizeOf(arg, fn = 'len') {
  const what = JSON.stringify(`${fn}(${unawaitedLabel(arg)})`);
  return `((v) => { if (v == null) throw new TypeError(${what} + ': value is ' + v + ' — a missing value has no size (write ' + ${JSON.stringify(fn)} + '(x ?? []) if absence is allowed)'); return typeof v === 'object' && typeof v.length !== 'number' ? Object.keys(v).length : v.length; })(${arg})`;
}

function assertPreambleLines(opts = {}) {
  const lines = [
    "const nodeAssert = require('assert');",
    '// IKT assert vocabulary — node\'s assert has no collection or type helpers.',
    "const __iktFail = (msg, fallback) => { throw new nodeAssert.AssertionError({ message: msg || fallback }); };",
    'const __j = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };',
    'const assert = Object.assign(function (value, message) { return nodeAssert.ok(value, message); }, nodeAssert, {',
    '  includes(haystack, needle, msg) {',
    '    if (!haystack || typeof haystack.includes !== \'function\' || !haystack.includes(needle)) {',
    '      __iktFail(msg, `${__j(needle)} not in ${__j(haystack)}`);',
    '    }',
    '  },',
    '  notIncludes(haystack, needle, msg) {',
    '    if (haystack && typeof haystack.includes === \'function\' && haystack.includes(needle)) {',
    '      __iktFail(msg, `${__j(needle)} should NOT be in ${__j(haystack)}`);',
    '    }',
    '  },',
    '  isObject(value, msg) {',
    '    if (!value || typeof value !== \'object\' || Array.isArray(value)) {',
    '      __iktFail(msg, `Expected object, got ${Array.isArray(value) ? \'array\' : typeof value}`);',
    '    }',
    '  },',
    '  isArray(value, msg) {',
    '    if (!Array.isArray(value)) __iktFail(msg, `Expected array, got ${value === null ? \'null\' : typeof value}`);',
    '  },',
    '  isString(value, msg) {',
    '    if (typeof value !== \'string\') __iktFail(msg, `Expected string, got ${typeof value}`);',
    '  },',
    '  isNumber(value, msg) {',
    '    if (typeof value !== \'number\' || Number.isNaN(value)) __iktFail(msg, `Expected number, got ${typeof value}`);',
    '  },',
    '  isFunction(value, msg) {',
    '    if (typeof value !== \'function\') __iktFail(msg, `Expected function, got ${value === null ? \'null\' : typeof value}`);',
    '  },',
    '  hasProperty(obj, prop, msg) {',
    '    if (!obj || typeof obj !== \'object\' || !(prop in obj)) __iktFail(msg, `Object missing property "${prop}"`);',
    '  },',
    '  greaterThan(a, b, msg) {',
    '    if (!(a > b)) __iktFail(msg, `Expected ${__j(a)} > ${__j(b)}`);',
    '  },',
    '  notEmpty(arr, msg) {',
    '    if (!Array.isArray(arr) || arr.length === 0) __iktFail(msg, `Expected non-empty array, got ${__j(arr)}`);',
    '  },',
    '  every(arr, prop, msg) {',
    '    if (!Array.isArray(arr)) __iktFail(msg, `Expected array for every(), got ${typeof arr}`);',
    '    arr.forEach((x, i) => { if (!x || !x[prop]) __iktFail(msg, `Item at index ${i} missing truthy "${prop}"`); });',
    '  },',
    '  some(arr, prop, msg) {',
    '    if (!Array.isArray(arr)) __iktFail(msg, `Expected array for some(), got ${typeof arr}`);',
    '    if (!arr.some((x) => x && x[prop])) __iktFail(msg, `No items have truthy "${prop}"`);',
    '  },',
    '});',
  ];
  // shape/shapeExact are NOT re-typed here. Every helper above this line exists
  // twice — once in runtime/node.js, once as a string in this array — and the two
  // copies have already drifted once. The shape checker is an order of magnitude
  // bigger, so it is emitted from the ONE implementation via Function.toString():
  // the inlined copy and the runtime cannot disagree because they ARE the same source.
  //
  // Emitted only when the file actually uses it. It is ~100 lines, and this
  // preamble lands in every compiled functional scenario; adding it unconditionally
  // rewrote 219 generated files in this repo and three committed ones in another
  // consumer, for a helper none of them call.
  if (opts.shape) {
    lines.push(`const __iktMakeShape = ${makeShapeAsserts.toString()};`);
    lines.push('Object.assign(assert, __iktMakeShape(__iktFail, __j));');
  }
  return lines;
}

/** Does this AST call assert.shape / assert.shapeExact anywhere? */
function usesShapeAssert(ast) {
  try { return /"method":"shapeExact"|"method":"shape"/.test(JSON.stringify(ast)); }
  catch { return true; }
}

const { indent, escapeString, formatComment, generatedHeader, seedsPersona, scenarioNeedsState, usesStore, usesWs } = require('./shared');

function generate(ast, options = {}) {
  const suite = ast.suites[0];
  if (!suite) return '';

  const lines = [];
  const usedFeatures = analyzeFeatures(suite);
  storeScope = true;

  // Header
  const displayName = options.displayName || suite.name;
  const description = options.description || '';
  lines.push(`/**`);
  lines.push(` * ${options.appName || 'IKT'} API Tests — ${displayName}`);
  if (description) lines.push(` * ${description}`);
  lines.push(` * Auto-generated by IKT compiler — do not edit manually.`);
  lines.push(` */`);
  lines.push('');

  // Trace preamble — always compiled in, only activates when IKT_TRACE=1
  lines.push('const _iktTrace = {');
  lines.push("  enabled: process.env.IKT_TRACE === '1',");
  lines.push('  depth: 0,');
  lines.push("  log(msg) { if (this.enabled) console.log('  '.repeat(this.depth) + '[IKT TRACE] ' + msg); },");
  lines.push("  enter(name) { this.log('\\u2192 ' + name); this.depth++; },");
  lines.push("  exit(name) { this.depth--; this.log('\\u2190 ' + name); },");
  lines.push('};');
  lines.push('');

  // Imports
  const hasOverrides = !!(suite.configOverrides || suite.flagOverrides);
  lines.push(hasOverrides
    ? "const { suite, test, before, after, assert, applyOverrides, restoreOverrides } = require('../helpers/test-framework');"
    : "const { suite, test, before, after, assert } = require('../helpers/test-framework');");
  if (usedFeatures.mongo) {
    lines.push("const mongoValidator = require('../helpers/mongo-validator');");
  }
  lines.push('');

  // ACTIONS and VERSIONS arrays — populated at generation time from options
  lines.push(`const ACTIONS = [${formatActionList(options.actions)}];`);
  lines.push(`const VERSIONS = { ${formatVersionMap(options.actions)} };`);
  lines.push('');

  emitPersonaFunctions(ast, lines);

  // Suite wrapper
  const destructured = buildDestructuredParams(suite);
  if (suite.tags && suite.tags.length > 0) {
    lines.push(`// Tags: ${suite.tags.map(t => '@' + t).join(' ')}`);
  }
  lines.push(`suite('${suite.name}', ACTIONS, VERSIONS, async (ctx, { ${destructured} }) => {`);
  lines.push('');

  // State declaration — also needed when a block seeds a persona
  if (suite.stateVars.length > 0 || seedsPersona(suite)) {
    lines.push(`${indent(1)}const state = {};`);
    lines.push('');
  }

  // `with config { … }` / `with flags { … }` — the APPLY half.
  //
  // Registered FIRST so it runs before the suite's own before hook (which may
  // legitimately depend on the overridden value), and paired with a restore
  // registered LAST, below. The author writes neither half: see
  // runtime/overrides.js for why, and for the `target: "env"` vs `target:
  // "json"` asymmetry that makes the hand-written pair leak permanently.
  emitOverrideApply(suite, lines, 1);

  // Before hook
  if (suite.before) {
    lines.push(`${indent(1)}before(async (ctx) => {`);
    emitStatements(suite.before.body, lines, 2, hookEmitCtx(suite.before.body));
    lines.push(`${indent(1)}});`);
    lines.push('');
  }

  // Tests
  const wsSuite = usesWs(suite);
  for (const test of suite.tests) {
    emitTest(test, lines, 1, wsSuite);
    lines.push('');
  }

  // After hook
  if (suite.after) {
    emitAfterHook(suite.after, lines, 1);
    lines.push('');
  }

  // Sockets a before hook opened are the suite's: closed after it, last.
  if (wsSuite) {
    lines.push(`${indent(1)}after(async (ctx) => { await _iktWs(ctx).closeAll(); });`);
    lines.push('');
  }

  // `with config` / `with flags` — the RESTORE half. Registered last so it runs
  // last; runSuites runs after hooks even when a before hook or a test threw.
  emitOverrideRestore(suite, lines, 1);

  lines.push(closeSuite(suite.tags));
  lines.push('');
  if (usesStore(suite)) emitStoreHelper(lines);
  if (usesWs(suite)) emitWsHelper(lines);

  return lines.join('\n');
}

// Analyze which features are used in the suite
/**
 * Close a `suite(...)` call, carrying its `@tag` annotations as an optional 5th argument.
 *
 * ⚠️ ON THE CLOSING LINE, and OPTIONAL. The suite body is the 4th argument — an arrow function
 * spanning the whole suite — so the only place a 5th argument can go is where that function
 * ends. Emitting nothing when there are no tags keeps output BYTE-IDENTICAL for every existing
 * suite, which is what lets this land without regenerating the consumers that commit output.
 *
 * A file-level `const TAGS = [...]` was rejected for the same reason the scenario path rejected
 * it: one file may hold several suites (or several tagged scenarios), so a const collides. An
 * argument belongs to exactly one call and cannot.
 */
function closeSuite(tags) {
  return (tags && tags.length > 0)
    ? `}, { tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}] });`
    : '});';
}

function analyzeFeatures(suite) {
  const features = { mongo: false, buffer: false };

  function walkExpr(expr) {
    if (!expr) return;
    if (expr.type === 'Call') {
      if (expr.object && expr.object.type === 'Identifier' && expr.object.name === 'mongo') {
        features.mongo = true;
      }
      if (expr.object) walkExpr(expr.object);
      expr.args.forEach(walkExpr);
    }
    if (expr.type === 'MemberAccess') walkExpr(expr.object);
    if (expr.type === 'IndexAccess') { walkExpr(expr.object); walkExpr(expr.index); }
    if (expr.type === 'NewExpression') expr.args.forEach(walkExpr);
    if (expr.type === 'Coalesce') { walkExpr(expr.left); walkExpr(expr.right); }
    if (expr.type === 'Conditional') { walkExpr(expr.test); walkExpr(expr.consequent); walkExpr(expr.alternate); }
    if (expr.type === 'Comparison') { walkExpr(expr.left); walkExpr(expr.right); }
    if (expr.type === 'BinaryOp') { walkExpr(expr.left); if (expr.right) walkExpr(expr.right); }
    if (expr.type === 'ObjectLiteral') expr.properties.forEach(p => walkExpr(p.value));
    if (expr.type === 'ArrayLiteral') expr.elements.forEach(walkExpr);
    if (expr.type === 'Spread') walkExpr(expr.argument);
    if (expr.type === 'Call' && expr.method === 'base64') features.buffer = true;
  }

  function walkStmts(stmts) {
    for (const stmt of stmts) {
      if (stmt.type === 'Assignment') { walkExpr(stmt.target); walkExpr(stmt.value); }
      if (stmt.type === 'ExprStatement') walkExpr(stmt.expression);
      if (stmt.type === 'If') { walkExpr(stmt.condition); walkStmts(stmt.body); if (stmt.elseBody) walkStmts(stmt.elseBody); }
      if (stmt.type === 'Try') walkStmts(stmt.body);
      if (stmt.type === 'ForEach') { walkExpr(stmt.iterable); walkStmts(stmt.body); }
      if (stmt.type === 'While') { walkExpr(stmt.condition); walkStmts(stmt.body); }
    }
  }

  for (const t of suite.tests) walkStmts(t.body);
  if (suite.before) walkStmts(suite.before.body);
  if (suite.after) walkStmts(suite.after.body);

  return features;
}

function buildDestructuredParams(suite) {
  const params = ['test', 'assert'];
  // `with config`/`with flags` compile to a before AND an after hook of their
  // own, so the suite callback needs both names even when the author wrote neither.
  if (suite.before || suite.after || suite.configOverrides || suite.flagOverrides) {
    params.push('before', 'after');
  }
  // Remove duplicates and return unique
  return [...new Set(params)].join(', ');
}

function formatActionList(actions) {
  if (!actions || actions.length === 0) return '';
  return actions.map(a => `'${a.id}'`).join(', ');
}

function formatVersionMap(actions) {
  if (!actions || actions.length === 0) return '';
  return actions.map(a => `'${a.id}': '${a.version || '1.0.0'}'`).join(', ');
}

// --- Statement emitters ---

function emitStatements(stmts, lines, depth, emitCtx) {
  withScope([], () => {
    for (const stmt of stmts) {
      emitStatement(stmt, lines, depth, emitCtx);
    }
  });
}

/**
 * The names declared by the blocks enclosing the code being emitted, innermost
 * last — one Set per block (emitStatements), plus the parameters of the
 * function, loop or catch that opened it, and a scenario's pre-declared locals.
 *
 * It exists for ONE question, asked by an arrow function's block body: is the
 * name this callback assigns already a variable of an ENCLOSING scope? If so the
 * assignment is a write to that variable (the whole point of
 * `p.then(() => { done = true })`), and emitting `const done = true` inside the
 * callback declared a fresh local that shadowed it — the outer `done` never
 * changed, so whatever the test observed through it was decided by the
 * generator. Tracked at EMISSION time, block by block, so a name declared only
 * in a sibling branch is (correctly) not visible.
 */
let scopeStack = [];

function withScope(names, emit) {
  scopeStack.push(new Set(names));
  try { return emit(); } finally { scopeStack.pop(); }
}

function declareInScope(name) {
  if (scopeStack.length) scopeStack[scopeStack.length - 1].add(name);
}

function visibleNames() {
  const all = new Set();
  for (const frame of scopeStack) for (const n of frame) all.add(n);
  return all;
}

/**
 * Identifiers assigned inside the BLOCK body of any arrow function nested in
 * `node` (at any depth, through nested arrows too), minus the parameters of the
 * arrows they sit in. These are writes the enclosing scope must treat as
 * reassignments: a name it declares and a callback later assigns must be `let`,
 * or the (now bare) assignment inside the callback is "Assignment to constant
 * variable".
 */
function arrowWrites(node, into = new Set(), exclude = new Set(), inArrow = false) {
  if (Array.isArray(node)) {
    for (const n of node) arrowWrites(n, into, exclude, inArrow);
    return into;
  }
  if (!node || typeof node !== 'object') return into;
  if (node.type === 'ArrowFunction') {
    const ex = new Set([...exclude, ...(node.params || [])]);
    arrowWrites(node.body, into, ex, !node.expressionBody || inArrow);
    return into;
  }
  if (inArrow && node.type === 'Assignment' && node.target && node.target.type === 'Identifier'
      && !isStateAccess(node.target) && !exclude.has(node.target.name)) {
    into.add(node.target.name);
  }
  for (const key of Object.keys(node)) {
    if (key === 'type') continue;
    const v = node[key];
    if (v && typeof v === 'object') arrowWrites(v, into, exclude, inArrow);
  }
  return into;
}

/**
 * Would emitting `node` put an `await` directly in the function being emitted
 * (NOT inside a nested arrow, which is a function of its own)? Mirrors the
 * places the emitters insert one — an async child in any awaitedChildren
 * position (emitOperand), a statement's async value. Used to make a `fn` helper or an arrow `async` exactly when
 * its body awaits — `await` in a plain function is a SyntaxError that stops the
 * whole generated module from loading.
 */
function awaitsHere(node) {
  if (Array.isArray(node)) return node.some(awaitsHere);
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'ArrowFunction') return false;
  if (awaitedChildren(node).some(c => isAsyncExpr(c))) return true;
  for (const key of Object.keys(node)) {
    if (key === 'type') continue;
    const v = node[key];
    if (v && typeof v === 'object' && awaitsHere(v)) return true;
  }
  return false;
}

function emitStatement(stmt, lines, depth, emitCtx) {
  switch (stmt.type) {
    case 'Assignment':
      emitAssignment(stmt, lines, depth, emitCtx);
      break;
    case 'ExprStatement':
      emitExprStatement(stmt, lines, depth, emitCtx);
      break;
    case 'If':
      emitIf(stmt, lines, depth, emitCtx);
      break;
    case 'Try':
      emitTry(stmt, lines, depth, emitCtx);
      break;
    case 'AssertThrows':
      emitAssertThrows(stmt, lines, depth, (b, l, d) => emitStatements(b, l, d, emitCtx));
      break;
    case 'While':
      emitWhile(stmt, lines, depth, emitCtx);
      break;
    case 'ForEach':
      emitForEach(stmt, lines, depth, emitCtx);
      break;
    case 'Return':
      lines.push(`${indent(depth)}return${stmt.expression ? ` ${emitExpr(stmt.expression)}` : ''};`);
      break;
    case 'Throw':
      lines.push(`${indent(depth)}throw ${emitExpr(stmt.expression)};`);
      break;
    case 'PersonaSeed':
      lines.push(`${indent(depth)}await ${personaNameToFunc(stmt.name)}(ctx, state);`);
      break;
    case 'Comment':
      lines.push(`${indent(depth)}${formatComment(stmt.text, 'node')}`);
      break;
  }
}

// A unit's `fn` helpers → plain function declarations inside the generated
// describe/suite block, emitted BEFORE the tests so every test can call them.
// Not awaitBareCalls: a helper builds a value (its calls are constructors and
// literals, not the async functions under test), and awaiting them would turn
// a returned object into a promise.
//
// A helper whose body AWAITS (a sleep(), a client call, a call to another async
// helper) is emitted `async function`, and every call to it is then an async
// expression (isAsyncExpr), so callers await it in statement, argument and
// operand position alike. Emitted as a plain `function`, the `await` inside it
// was a SyntaxError: the generated module failed to LOAD, and the compile had
// reported no errors at all.
function emitUnitHelpers(unit, lines, depth) {
  for (const helper of (unit.helpers || [])) {
    const isAsync = isAsyncUserCallable(helper.name);
    lines.push(`${indent(depth)}${isAsync ? 'async ' : ''}function ${helper.name}(${(helper.params || []).join(', ')}) {`);
    withScope(helper.params || [], () => {
      emitStatements(helper.body, lines, depth + 1, { tryLocals: collectTryLocals(helper.body), reassigned: collectReassigned(helper.body), declared: new Set(helper.params || []), awaitBareCalls: false });
    });
    lines.push(`${indent(depth)}}`);
  }
  if ((unit.helpers || []).length > 0) lines.push('');
}

function emitWhile(stmt, lines, depth, emitCtx) {
  lines.push(`${indent(depth)}while (${emitOperand(stmt.condition)}) {`);
  emitStatements(stmt.body, lines, depth + 1, emitCtx);
  lines.push(`${indent(depth)}}`);
}

/**
 * A `for x in <call>` iterable that is an async call (an API client method) is a
 * Promise until awaited, and a Promise is not iterable: `for t in
 * client.userFeatures.userFeaturesList()` died with "... is not a function or its
 * return value is not iterable" while `list = client...(); for t in list` worked.
 * Await it exactly as an assignment's value would be awaited.
 */
function forEachIterable(stmt, emitted, emitCtx) {
  const isAsync = isAsyncExpr(stmt.iterable) ||
    !!(emitCtx && emitCtx.awaitBareCalls && stmt.iterable && stmt.iterable.type === 'Call'
       && !isPureValueBuiltin(stmt.iterable));
  return isAsync ? `(await ${emitted})` : emitted;
}

function emitForEach(stmt, lines, depth, emitCtx) {
  lines.push(`${indent(depth)}for (const ${stmt.varName} of ${forEachIterable(stmt, emitExpr(stmt.iterable), emitCtx)}) {`);
  withScope([stmt.varName], () => emitStatements(stmt.body, lines, depth + 1, emitCtx));
  lines.push(`${indent(depth)}}`);
}

// Builtins that BUILD a value rather than invoking app code. awaitBareCalls must
// skip these: `await jest.fn()` yields the function (functions aren't thenable) so
// it still works, but it reads as a bug in the generated source.
const PURE_VALUE_BUILTINS = new Set(['mockFn', 'mockResolves', 'mockReturns']);

function isPureValueBuiltin(expr) {
  return !!expr && expr.type === 'Call' && !expr.object && PURE_VALUE_BUILTINS.has(expr.method)
    && !isUserCallable(expr.method);
}

/**
 * Names the unit being emitted declares itself — its `fn` helpers, the names it
 * `require`s, its `mock` bindings. Such a name SHADOWS the builtin of the same
 * name, as the nearest declaration does in JavaScript.
 *
 * Without this, `fn first() {…}` called as `first()` was inlined as the
 * builtin — `undefined[0]` — so the helper never ran and the test failed with
 * a TypeError from code its author never wrote; and `require { sort } from …`
 * silently ran the builtin sort instead of the module's. Set only while a unit
 * is being emitted (withUserCallables); API suites and scenarios have no way to
 * declare a function, so builtins there are unconditional.
 */
let userCallables = null;
// The unit's `fn` helpers whose bodies await — see emitUnitHelpers.
let asyncUserCallables = null;

function isUserCallable(name) {
  return !!userCallables && userCallables.has(name);
}

function isAsyncUserCallable(name) {
  return !!asyncUserCallables && asyncUserCallables.has(name);
}

/**
 * Local arrows bound to a name (`find = id => { browser.click(…) }`,
 * `state = k => browser.evalInPage(…)`) whose call yields a promise: the body
 * awaits, or an expression body IS an async call. A call to one by name is
 * awaited like a call to an async `fn` helper — without it `find(x)` ran
 * concurrently with the next statement and `JSON.parse(state("k"))` parsed
 * "[object Promise]". Set as the assignment is emitted (an arrow is bound
 * before it is called); a later non-arrow assignment to the name clears it.
 */
let asyncLocalArrows = new Set();

function isPromiseArrow(expr) {
  if (!expr || expr.type !== 'ArrowFunction') return false;
  return awaitsHere(expr.body) || (!!expr.expressionBody && isAsyncExpr(expr.body));
}

/** An assignment `name = …` as emitted: is `name` now a promise-returning arrow? */
function noteLocalArrow(stmt) {
  if (!stmt.target || stmt.target.type !== 'Identifier') return;
  if (isPromiseArrow(stmt.value)) asyncLocalArrows.add(stmt.target.name);
  else asyncLocalArrows.delete(stmt.target.name);
}

function withUserCallables(names, unit, emit) {
  const saved = userCallables;
  const savedAsync = asyncUserCallables;
  userCallables = names;
  asyncUserCallables = unit ? asyncHelpersOf(unit) : null;
  try { return emit(); } finally { userCallables = saved; asyncUserCallables = savedAsync; }
}

/**
 * A unit's helpers that must be `async`: those whose body awaits, to a fixed
 * point — a helper that calls an async helper awaits it, so it is async too.
 * Computed with `userCallables` already set, so a helper named like a builtin
 * (`fn sleep`) is the helper, not the builtin.
 */
function asyncHelpersOf(unit) {
  const helpers = unit.helpers || [];
  const found = new Set();
  asyncUserCallables = found;
  let grew = true;
  while (grew) {
    grew = false;
    for (const h of helpers) {
      if (!found.has(h.name) && awaitsHere(h.body)) { found.add(h.name); grew = true; }
    }
  }
  return found;
}

// File-scope declared names (requires + mock bindings are hoisted to one module
// scope in the jest target) plus the unit's own helpers.
function unitCallables(fileNames, unit) {
  const names = new Set(fileNames);
  for (const h of (unit.helpers || [])) names.add(h.name);
  for (const req of (unit.requires || [])) {
    if (req.names) req.names.forEach(n => names.add(n));
    else if (req.binding) names.add(req.binding);
  }
  for (const m of (unit.mocks || [])) if (m.binding) names.add(m.binding);
  return names;
}

function emitAssignment(stmt, lines, depth, emitCtx) {
  noteLocalArrow(stmt);
  const target = emitExpr(stmt.target);
  const value = emitExpr(stmt.value);
  // Unit bodies await every bare call (awaitBareCalls): units exercise
  // arbitrary app functions whose async-ness the compiler cannot know, and
  // `await` on a non-promise is a no-op, so awaiting is always safe there.
  const isAsync = isAsyncExpr(stmt.value) ||
    !!(emitCtx && emitCtx.awaitBareCalls && stmt.value && stmt.value.type === 'Call'
       && !isPureValueBuiltin(stmt.value));

  // Determine if this is a state assignment or a local variable
  if (isStateAccess(stmt.target) || stmt.target.type !== 'Identifier') {
    // state.xxx = value, or ANY member/index target (ctx.foo = ..., obj.x = ...,
    // arr[0] = ...) — a plain assignment, never a declaration.
    lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
  } else if (emitCtx && emitCtx.outer && emitCtx.outer.has(target)) {
    // Inside an arrow's block body, assigning a variable of an ENCLOSING scope
    // (see scopeStack): a write to it, never a fresh shadowing declaration.
    lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
  } else if (emitCtx && emitCtx.tryLocals && emitCtx.tryLocals.has(target)) {
    // Variable assigned inside a try block — needs let to avoid block-scoping issues
    if (emitCtx.declared.has(target)) {
      // Already declared — bare reassignment
      lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
    } else {
      // First occurrence — declare with let
      emitCtx.declared.add(target);
      declareInScope(target);
      lines.push(`${indent(depth)}let ${target} = ${isAsync ? 'await ' : ''}${value};`);
    }
  } else if (emitCtx && emitCtx.reassigned && emitCtx.reassigned.has(target)) {
    /**
     * Assigned more than once in this body. Every local was declared `const`
     * regardless, so the SECOND assignment emitted a second `const` and the
     * generated module died at load with "Identifier 'x' has already been
     * declared" — a SyntaxError, so it took the whole file with it, including
     * every suite that happened to share it.
     *
     * A step-by-step sequence is the natural shape for this: carry a flag
     * forward, act, assert, act again. Writing it any other way means hiding
     * the carried state in a helper, which is exactly what the DSL's `fn`
     * cannot do (no closures) — so the language was pushing authors toward a
     * construct it then failed to compile.
     *
     * `let` only where a body genuinely reassigns, so no existing consumer's
     * committed output moves: every single-assignment local still emits `const`.
     */
    if (emitCtx.declared.has(target)) {
      lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
    } else {
      emitCtx.declared.add(target);
      declareInScope(target);
      lines.push(`${indent(depth)}let ${target} = ${isAsync ? 'await ' : ''}${value};`);
    }
  } else if (emitCtx && emitCtx.declared && emitCtx.declared.has(target)) {
    // A PARAMETER of the fn helper or arrow being emitted (seeded into
    // `declared`): assigning it is a write, and `const p = …` beside the
    // parameter `p` is "Identifier 'p' has already been declared".
    lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
  } else {
    // Local variable, assigned exactly once: const x = value
    declareInScope(target);
    lines.push(`${indent(depth)}const ${target} = ${isAsync ? 'await ' : ''}${value};`);
  }
}

/**
 * Identifiers a body assigns MORE THAN ONCE — they must be `let`, not `const`.
 * Deliberately separate from collectTryLocals, which answers a different
 * question (assigned across two scopes); a variable can need `let` for either
 * reason, and conflating them would widen one of the two.
 */
function collectReassigned(stmts) {
  const twice = new Set();
  /**
   * ⚠️ PER SCOPE, and that is the whole subtlety. Counting across scopes marks a
   * name assigned once in an `if` branch and once in the `else` as reassigned —
   * but those are two separate blocks, each of which correctly declares its own
   * `const`. Emitting `let` in the first and a bare assignment in the second puts
   * the declaration inside a block the second branch cannot see, so the generated
   * code throws "res is not defined" at runtime: worse than the syntax error this
   * was fixing, because it only fails on the branch that is taken.
   *
   * Cross-scope cases are collectTryLocals' question, deliberately kept separate:
   * a variable can need `let` for either reason and conflating them widens one.
   */
  function scan(body) {
    const here = new Set();
    for (const stmt of body || []) {
      if (stmt.type === 'Assignment' && !isStateAccess(stmt.target) && stmt.target.type === 'Identifier') {
        const n = stmt.target.name;
        if (here.has(n)) twice.add(n); else here.add(n);
      }
      scan(stmt.body);
      scan(stmt.elseBody);
      scan(stmt.catchBody);
    }
  }
  scan(stmts);
  return twice;
}

function emitExprStatement(stmt, lines, depth, emitCtx) {
  const expr = emitExpr(stmt.expression);
  const isAsync = isAsyncExpr(stmt.expression) ||
    !!(emitCtx && emitCtx.awaitBareCalls && stmt.expression && stmt.expression.type === 'Call'
       && !isPureValueBuiltin(stmt.expression));
  lines.push(`${indent(depth)}${isAsync ? 'await ' : ''}${expr};`);
}

function emitIf(stmt, lines, depth, emitCtx) {
  // An async call as the condition is awaited: a Promise is always truthy.
  const cond = emitOperand(stmt.condition);
  lines.push(`${indent(depth)}if (${cond}) {`);
  emitStatements(stmt.body, lines, depth + 1, emitCtx);
  if (stmt.elseBody) {
    if (stmt.elseBody.length === 1 && stmt.elseBody[0].type === 'If') {
      // else if — recurse to handle chained else-if-else
      lines.push(`${indent(depth)}} else`);
      emitIf(stmt.elseBody[0], lines, depth, emitCtx);
    } else {
      lines.push(`${indent(depth)}} else {`);
      emitStatements(stmt.elseBody, lines, depth + 1, emitCtx);
      lines.push(`${indent(depth)}}`);
    }
  } else {
    lines.push(`${indent(depth)}}`);
  }
}

// assert.throws — the block MUST throw; failing (with the authored message) if it
// completes. Emitted self-contained (no runtime-assert dependency) so the same
// shape works in suite, as-block, scenario and UI contexts. `emitBody` is the
// calling context's statement emitter.
function emitAssertThrows(stmt, lines, depth, emitBody) {
  const msg = escapeString(stmt.message || 'assert.throws: expected the block to throw, but it completed', 'node');
  const errVar = stmt.catchVar || '_iktThrown';
  lines.push(`${indent(depth)}{`);
  lines.push(`${indent(depth + 1)}let _iktThrew = false;`);
  lines.push(`${indent(depth + 1)}try {`);
  emitBody(stmt.body, lines, depth + 2);
  lines.push(`${indent(depth + 1)}} catch (${errVar}) {`);
  lines.push(`${indent(depth + 2)}_iktThrew = true;`);
  if (stmt.catchBody) emitBody(stmt.catchBody, lines, depth + 2);
  lines.push(`${indent(depth + 1)}}`);
  lines.push(`${indent(depth + 1)}if (!_iktThrew) throw new Error('${msg}');`);
  lines.push(`${indent(depth)}}`);
}

function emitTry(stmt, lines, depth, emitCtx) {
  lines.push(`${indent(depth)}try {`);
  emitStatements(stmt.body, lines, depth + 1, emitCtx);
  if (stmt.catchBody) {
    const catchParam = stmt.catchVar ? `(${stmt.catchVar}) ` : '';
    lines.push(`${indent(depth)}} catch ${catchParam}{`);
    withScope(stmt.catchVar ? [stmt.catchVar] : [], () => emitStatements(stmt.catchBody, lines, depth + 1, emitCtx));
  } else {
    lines.push(`${indent(depth)}} catch (_e) {`);
    lines.push(`${indent(depth + 1)}if (_iktTrace.enabled) _iktTrace.log('catch: ' + _e.message);`);
  }
  lines.push(`${indent(depth)}}`);
}

function emitTest(test, lines, depth, wsSuite) {
  const actionIds = test.actionIds.map(id => `'${id}'`).join(', ');
  lines.push(`${indent(depth)}test('${escapeString(test.name, 'node')}', [${actionIds}], async (ctx, assert) => {`);
  // Detect variables assigned in nested blocks that are also assigned in the outer scope
  // — these need let instead of const to avoid block-scoping shadowing issues
  const tryLocals = collectTryLocals(test.body);
  const reassigned = collectReassigned(test.body);
  const emitCtx = { tryLocals, reassigned, declared: new Set() };
  if (wsSuite) {
    // The sockets a test opens are closed when it ends, pass or fail: a failed
    // expect must not leave one holding the process open.
    lines.push(`${indent(depth + 1)}const _iktWsMark = _iktWs(ctx).mark();`);
    lines.push(`${indent(depth + 1)}try {`);
    emitStatements(test.body, lines, depth + 2, emitCtx);
    lines.push(`${indent(depth + 1)}} finally {`);
    lines.push(`${indent(depth + 2)}await _iktWs(ctx).closeSince(_iktWsMark);`);
    lines.push(`${indent(depth + 1)}}`);
  } else {
    emitStatements(test.body, lines, depth + 1, emitCtx);
  }
  lines.push(`${indent(depth)}});`);
}

/**
 * Hooks get the same local analysis as a test body. Without it a local
 * reassigned inside a loop or branch was emitted as a fresh `const` in that
 * block, shadowing the outer one: `cp = a.id; while (more) { p = sync(cp); cp
 * = p.id }` died with "Cannot access 'cp' before initialization".
 */
function hookEmitCtx(body) {
  return { tryLocals: collectTryLocals(body), reassigned: collectReassigned(body), declared: new Set() };
}

function emitAfterHook(block, lines, depth) {
  lines.push(`${indent(depth)}after(async (ctx) => {`);
  emitStatements(block.body, lines, depth + 1, hookEmitCtx(block.body));
  lines.push(`${indent(depth)}});`);
}

// --- Expression emitters ---

/**
 * `client` is the suite's API client, reachable in the generated test as
 * `ctx.client` (or `_ctx.client` inside an as-block). Call expressions have
 * always been rewritten; PROPERTY reads had not, so `client.lastResponse.status`
 * compiled to a bare `client` and died with "client is not defined". Anything
 * the client exposes that is not a call - the last response's status, headers -
 * needs the same rewrite.
 *
 * @param {string} objStr - Already-emitted object expression
 * @param {string} prefix - 'ctx' in a suite, '_ctx' inside an as-block
 */
/**
 * Whose client a bare `client` means while emitting: 'ctx' in a suite,
 * '_ctx' inside an `as "someone"` block. Set for the whole of an as-block
 * expression (emitExprInAs), so a call nested anywhere in it — an object
 * literal argument, an array, an operand — binds to that block's user.
 * `{ itemId: client.items.itemsGetRoot().id }` as an argument inside an
 * as-block used to fall through to emitExpr and read the DEFAULT user's root.
 */
let clientCtx = 'ctx';
function withClientCtx(prefix, fn) {
  const prev = clientCtx;
  clientCtx = prefix;
  try { return fn(); } finally { clientCtx = prev; }
}

function rewriteClientRef(objStr, prefix) {
  return (objStr === 'client' || objStr.startsWith('client.'))
    ? `${prefix}.${objStr}`
    : objStr;
}

function emitExpr(expr) {
  if (!expr) return 'undefined';

  switch (expr.type) {
    case 'Identifier':
      return expr.name;

    case 'StringLiteral':
      return `'${escapeString(expr.value, 'node')}'`;

    case 'NumberLiteral':
      return String(expr.value);

    case 'BooleanLiteral':
      return String(expr.value);

    case 'NullLiteral':
      return 'null';

    // Emitted exactly as written: IKT's regex syntax is JavaScript's.
    case 'RegexLiteral':
      return `/${expr.pattern}/${expr.flags}`;

    case 'MemberAccess':
      // If the object is an async call (client/ctx/mongo/...), it MUST be awaited
      // before the property access — otherwise `.prop` reads off the unresolved
      // Promise and yields undefined (e.g. `client.items.create({...}).id`).
      if (isAsyncExpr(expr.object)) {
        return `(await ${emitExpr(expr.object)})${dotOf(expr)}${expr.property}`;
      }
      return `${rewriteClientRef(emitExpr(expr.object), clientCtx)}${dotOf(expr)}${expr.property}`;

    case 'IndexAccess':
      if (isAsyncExpr(expr.object)) {
        return `(await ${emitExpr(expr.object)})[${emitOperand(expr.index)}]`;
      }
      return `${rewriteClientRef(emitExpr(expr.object), clientCtx)}[${emitOperand(expr.index)}]`;

    /**
     * `params => expression` and `params => { statements }`.
     *
     * The expression form covers `.find(o => o.kind == "x")` / `.map(o => o.id)`.
     * The BLOCK form exists for callbacks a test has to install rather than
     * merely pass through a collection: an injected platform method that has to
     * record a call AND mutate a fake store, an event subscriber that pushes
     * into two arrays. Those were previously impossible to express, which meant
     * a whole class of dependency-injected unit — anything with a recording
     * double — could not be written in IKT at all.
     *
     * Block bodies are emitted with `awaitBareCalls: false`, exactly like a
     * `fn` helper. A callback is called BY the code under test, usually
     * synchronously (a `subscribe` handler, an array visitor), so inserting
     * `await` would silently turn it into an async function returning a
     * promise the caller never waits for — and, for a bus whose contract is
     * "synchronous handlers run in order", would break the very property the
     * test is asserting. A callback that genuinely needs to await something
     * should return a promise explicitly.
     */
    case 'ArrowFunction': {
      if (expr.expressionBody) {
        // The parser drops grouping parens, so `x => ({ a: 1 })` arrives as a
        // bare ObjectLiteral body. Emitted as-is, `(x) => { a: 1 }` is a BLOCK
        // with a label (returns undefined) or, with two keys, a SyntaxError.
        // Any body whose text opens with `{` — the literal itself, or a chain
        // off it like `({ a: 1 }).a` — gets its parentheses back.
        // `async` only when the body awaits (an async helper, a sleep) — the
        // same rule as a block body, below.
        // (An expression body that IS an async call is returned, not awaited —
        // the caller gets the promise — so it alone does not make it async.)
        const asyncKw = awaitsHere(expr.body) ? 'async ' : '';
        const body = withScope(expr.params || [], () => emitExpr(expr.body));
        return `${asyncKw}(${expr.params.join(', ')}) => ${body.startsWith('{') ? `(${body})` : body}`;
      }
      const bodyLines = [];
      // Names of the enclosing scopes, minus this arrow's own parameters: an
      // assignment to one of them is a closure WRITE (emitAssignment), not a
      // declaration of a local that shadows it.
      const params = expr.params || [];
      const outer = visibleNames();
      for (const p of params) outer.delete(p);
      withScope(params, () => emitStatements(expr.body, bodyLines, 1, {
        tryLocals: collectTryLocals(expr.body),
        reassigned: collectReassigned(expr.body),
        declared: new Set(params),
        outer,
        awaitBareCalls: false,
      }));
      // A body that awaits must be an async arrow, or the module will not parse.
      const asyncKw = awaitsHere(expr.body) ? 'async ' : '';
      if (bodyLines.length === 0) return `${asyncKw}(${expr.params.join(', ')}) => {}`;
      return `${asyncKw}(${expr.params.join(', ')}) => {\n${bodyLines.join('\n')}\n}`;
    }

    // Children through emitOperand: an async call in any of them is awaited in place.
    case 'NewExpression':
      return `new ${expr.callee}(${expr.args.map(a => emitOperand(a)).join(', ')})`;

    case 'Call':
      return emitCall(expr);

    case 'ObjectLiteral':
      return emitObjectLiteral(expr);

    case 'ArrayLiteral':
      return `[${expr.elements.map(e => emitOperand(e)).join(', ')}]`;

    case 'Spread':
      return `...${emitOperand(expr.argument)}`;

    case 'Coalesce':
      return emitCoalesce(expr);

    // Parenthesised whole, like BinaryOp (the parser drops grouping parens);
    // an async call in any part is awaited where it stands.
    case 'Conditional':
      return `(${emitOperand(expr.test)} ? ${emitOperand(expr.consequent)} : ${emitOperand(expr.alternate)})`;

    // An async call as an OPERAND (`mongo.countDocs(...) > 2`) is awaited in
    // place: comparing or combining the unresolved Promise gives a constant
    // (a Promise is never > 2), so the assertion was silently decided by the
    // generator, not the data.
    case 'Comparison':
      return `(${emitOperand(expr.left)} ${expr.op} ${emitOperand(expr.right)})`;

    // PARENTHESISED on purpose. The parser discards grouping parens (it returns
    // the inner expression), so precedence exists only in the tree shape — and
    // emitting a bare `a op b` loses it as soon as the result is nested in
    // another operator. `(x ?? 0) - (y ?? 0)` used to emit
    // `x || 0 - y || 0`, which evaluates to `x`: silently wrong arithmetic in a
    // passing test. Redundant parens in generated code cost nothing.
    case 'BinaryOp':
      if (expr.op === '!') return `!${emitOperand(expr.left)}`;
      if (expr.op === '~') return `(~${emitOperand(expr.left)})`;
      if (expr.op === 'delete') return `delete ${emitExpr(expr.left)}`;
      if (expr.op === 'typeof') return `(typeof ${emitOperand(expr.left)})`;
      return `(${emitOperand(expr.left)} ${expr.op} ${emitOperand(expr.right)})`;

    default:
      return `/* unknown: ${expr.type} */`;
  }
}

/**
 * Emit a builtin or method call.
 *
 * `emitArgExpr` is the emitter used for the ARGUMENTS. It matters because an
 * `as "someone"` block renders client references against that block's own
 * client (`_ctx.client`), and builtins used to render their arguments with the
 * module-level emitter regardless — so `toArray(client.x())` inside an `as`
 * block silently called the SHARED account, un-awaited, and the test passed
 * while proving nothing about the user it named.
 */
function emitCall(expr, emitArgExpr) {
  const emitRaw = emitArgExpr || emitExpr;
  // An async call in ARGUMENT position needs its await inline — a statement-level
  // await would resolve the builtin's return value, long after the builtin had
  // already inspected an unresolved Promise. `toArray(client.x(), "items")` read
  // `.items` off the Promise and quietly produced undefined.
  // Parenthesised (emitOperand), because a builtin may put it in RECEIVER
  // position: a bare `await x` there gave `await ctx.client.x().find(…)`.
  const emitArg = (a) => emitOperand(a, emitRaw);
  refuseAsyncArrayCallback(expr);
  // Promise.all(xs.map(cb)): the map stays a plain map — Promise.all is the await.
  const args = (expr.object && expr.object.type === 'Identifier' && expr.object.name === 'Promise')
    ? expr.args.map(a => { if (isPromiseMap(a)) { bareMaps.add(a); return emitRaw(a); } return emitArg(a); }).join(', ')
    : expr.args.map(emitArg).join(', ');

  // A unit's own runtime: patch()/skip() (runtime/node.js). Only inside a
  // unit, and only on the shared runtime: jest has no skipped-at-run-time
  // result and its own restore rules, so there they are refused rather than
  // half-working.
  if (unitRuntime && !expr.object && !isUserCallable(expr.method)
      && (expr.method === 'patch' || expr.method === 'skip')) {
    if (unitRuntime === 'jest') {
      throw new Error(`\`${expr.method}()\` in a unit needs IKT's own runtime — compile with `
        + "{ lang: 'node', runtime: 'shared' } or { lang: 'python' }. Under jest use jest.spyOn / test.skip.");
    }
    return `${expr.method === 'patch' ? '_iktPatch' : '_iktSkip'}(${args})`;
  }

  // Built-in functions — unless the unit declares that name itself.
  if (!expr.object && !isUserCallable(expr.method)) {
    switch (expr.method) {
      case 'toArray': {
        // toArray(res, "key1", "key2") → Array.isArray(res) ? res : res.key1 || res.key2
        // toArray(res) (no keys) → Array.isArray(res) ? res : []
        //
        // Bound to a parameter rather than interpolated: the argument appeared
        // two to four times in the output, so toArray(client.x(), "items") made
        // the request three times over.
        if (expr.args.length === 0) return '[]';
        const resArg = emitArg(expr.args[0]);
        const keys = expr.args.slice(1).map(a => `_v.${a.value}`);
        const fallback = keys.length > 0 ? keys.join(' || ') : '[]';
        return `((_v) => Array.isArray(_v) ? _v : (${fallback}))(${resArg})`;
      }
      case 'base64':
        return `Buffer.from(${emitArg(expr.args[0])}).toString('base64')`;
      case 'timestamp':
        return `Date.now()`;
      case 'isoDate':
        // isoDate() is now; isoDate(offsetMs) is now shifted by offsetMs
        // (negative = in the past) — for alarms, schedules and expiry fixtures.
        return expr.args.length > 0
          ? `new Date(Date.now() + (${emitArg(expr.args[0])})).toISOString()`
          : `new Date().toISOString()`;
      case 'epochZero':
        return `new Date(0).toISOString()`;
      case 'date':
        // date("2026-06-29T04:50:00") or date(2026, 5, 29, 4, 50) → a Date object
        return `new Date(${args})`;
      case 'file':
        // file("fixtures/x.png"[, "image/png"]) → a file-upload marker the API
        // client turns into a multipart/form-data part (path resolves against
        // IKT_FIXTURES_DIR, falling back to cwd). Field name = the body key.
        return `{ __iktFile: ${emitArg(expr.args[0])}, mime: ${expr.args[1] ? emitArg(expr.args[1]) : 'null'} }`;
      case 'param': {
        const paramName = expr.args.length > 0 ? emitArg(expr.args[0]) : "''";
        const paramDefault = expr.args.length > 1 ? emitArg(expr.args[1]) : 'undefined';
        return `config.param(${paramName}, ${paramDefault})`;
      }
      case 'log':
        return `console.log(${args})`;
      case 'sleep':
        return `new Promise(r => setTimeout(r, ${emitArg(expr.args[0])}))`;
      case 'randomString': {
        const lenArg = expr.args.length > 0 ? emitArg(expr.args[0]) : '8';
        return `require('crypto').randomBytes(${lenArg}).toString('hex').slice(0, ${lenArg})`;
      }
      case 'jsonStringify':
        return `JSON.stringify(${emitArg(expr.args[0])})`;
      case 'waitUntil':
        // waitUntil(read, cond?, opts?) — poll until cond(read()) holds, return the
        // value; fails with the last value seen (runtime/wait.js, inlined).
        return `(${WAIT_UNTIL_SOURCE})(${args})`;
      case 'totp':
        // totp(secretOrOtpauthUri[, atMs]) → the current RFC 6238 code, as the
        // user's authenticator app would show it (runtime/totp.js).
        return `(${TOTP_SOURCE})(${args})`;
      // Mock-value builders (unit tests). Usable anywhere an expression is —
      // notably as an object-literal value, which is how a chained collaborator
      // is faked: { lean: mockResolves(doc) } → a .lean() that resolves to doc.
      case 'mockFn':
        return `jest.fn()`;
      case 'mockResolves':
        return `jest.fn().mockResolvedValue(${expr.args.length ? emitArg(expr.args[0]) : 'undefined'})`;
      case 'mockReturns':
        return `jest.fn().mockReturnValue(${expr.args.length ? emitArg(expr.args[0]) : 'undefined'})`;
      // len/count/isEmpty/notEmpty: the SIZE of an array, string OR object.
      // Documented as "Array/object length" all along, and Python's len() and
      // bash's jq length already count object keys — but node emitted
      // `.length`, which is undefined for an object, so `len(obj) == 0` was
      // always false and the assertion misreported (found asserting an empty
      // response map in a consumer's integration test).
      case 'len':
        return sizeOf(emitArg(expr.args[0]));
      case 'keys':
        return `Object.keys(${emitArg(expr.args[0])})`;
      /**
       * merge(base, patch, ...) — a SHALLOW, right-biased object merge, and the
       * reason the grammar has no `...` spread.
       *
       * Table tests are written as "these defaults, with this one field
       * different", and every use of spread found across the consumers was that
       * and nothing else — no array spread, no rest parameters, no spread in a
       * call argument. Expressed as a builtin it needs no token, no parser rule
       * and no AST node, and it ports to every generator with objects; spread as
       * syntax would have to be understood by five.
       *
       * It matters most where the base is a value the test does NOT spell out —
       * a module's own exported constant, an element of a fixture array. Writing
       * such a literal longhand copies the module's data into the test, which
       * then stops tracking it: the module gains a field, the test keeps asserting
       * against the old shape, and nothing says so.
       *
       * Shallow and right-biased to match Object.assign exactly. A deep merge
       * would quietly do something different from the JS the author is picturing.
       */
      case 'merge': {
        if (expr.args.length === 0) return '{}';
        return `Object.assign({}, ${expr.args.map(emitArg).join(', ')})`;
      }
      // Collection functions
      case 'first':
        return `${emitArg(expr.args[0])}[0]`;
      // A call is bound to a parameter: the argument is emitted twice, so
      // last(client.x()) made the request twice over. A plain reference stays inline.
      case 'last': {
        const arrExpr = emitArg(expr.args[0]);
        if (isPlainReference(expr.args[0])) return `${arrExpr}[${arrExpr}.length - 1]`;
        return `((_v) => _v[_v.length - 1])(${arrExpr})`;
      }
      case 'find': {
        const arrE = emitArg(expr.args[0]);
        const prop = emitArg(expr.args[1]);
        const val = emitArg(expr.args[2]);
        return `${arrE}.find(x => x[${prop}] === ${val})`;
      }
      case 'filter': {
        const arrF = emitArg(expr.args[0]);
        const propF = emitArg(expr.args[1]);
        const valF = emitArg(expr.args[2]);
        return `${arrF}.filter(x => x[${propF}] === ${valF})`;
      }
      case 'contains':
      case 'includes':
        return `${emitArg(expr.args[0])}.includes(${emitArg(expr.args[1])})`;
      case 'notContains':
      case 'notIncludes':
        return `!${emitArg(expr.args[0])}.includes(${emitArg(expr.args[1])})`;
      case 'every':
        return `${emitArg(expr.args[0])}.every(x => x[${emitArg(expr.args[1])}])`;
      case 'some':
        return `${emitArg(expr.args[0])}.some(x => x[${emitArg(expr.args[1])}])`;
      case 'pluck':
        return `${emitArg(expr.args[0])}.map(x => x[${emitArg(expr.args[1])}])`;
      case 'sort': {
        const arrS = emitArg(expr.args[0]);
        if (expr.args.length > 1) {
          const propS = emitArg(expr.args[1]);
          return `[...${arrS}].sort((a, b) => a[${propS}] < b[${propS}] ? -1 : a[${propS}] > b[${propS}] ? 1 : 0)`;
        }
        return `[...${arrS}].sort()`;
      }
      case 'unique':
        return `[...new Set(${emitArg(expr.args[0])})]`;
      case 'flatten':
        return `${emitArg(expr.args[0])}.flat()`;
      case 'reverse':
        return `[...${emitArg(expr.args[0])}].reverse()`;
      case 'slice': {
        const arrSl = emitArg(expr.args[0]);
        const start = emitArg(expr.args[1]);
        const end = expr.args.length > 2 ? emitArg(expr.args[2]) : undefined;
        return end ? `${arrSl}.slice(${start}, ${end})` : `${arrSl}.slice(${start})`;
      }
      case 'count':
        return sizeOf(emitArg(expr.args[0]), 'count');
      // isEmpty/notEmpty are size comparisons and share len's contract: a
      // missing value is an error, not "empty". isEmpty(null) == true would be
      // the same silent pass len(null) == 0 was (see sizeOf). Parenthesised
      // because the comparison is an expression of its own: `!isEmpty(x)`
      // emitted `!size === 0`, i.e. `(!size) === 0` — false for every input.
      case 'isEmpty':
        return `(${sizeOf(emitArg(expr.args[0]), 'isEmpty')} === 0)`;
      case 'notEmpty':
        return `(${sizeOf(emitArg(expr.args[0]), 'notEmpty')} > 0)`;
    }
  }

  // client.namespace.method(args) → ctx.client.namespace.method(args)
  if (expr.object) {
    const objStr = isPromiseChain(expr) ? emitRaw(expr.object) : emitArg(expr.object);

    // Rewrite client → ctx.client
    if (objStr.startsWith('client.') || objStr === 'client') {
      return `${clientCtx}.${objStr}.${expr.method}(${args})`;
    }
    // Rewrite ctx references (ctx.jwtClient.xxx)
    if (objStr.startsWith('ctx.') || objStr.startsWith('_ctx.')) {
      return `${objStr}.${expr.method}(${args})`;
    }
    // assert.method(args) — no rewriting needed
    if (objStr === 'assert') {
      return `assert.${expr.method}(${args})`;
    }
    // mongo.method(args) → mongoValidator.method(args)
    if (objStr === 'mongo') {
      return `mongoValidator.${expr.method}(${args})`;
    }
    // store.method(args) → the runner's store validator, ctx.store
    if (objStr === 'store' && storeScope) {
      return `_iktStore(ctx).${expr.method}(${args})`;
    }
    // ws.method(args) (and `expect sock { … }`) → the WebSocket client
    if (objStr === 'ws' && storeScope) {
      return `_iktWs(ctx).${expr.method}(${args})`;
    }
    // screen.method(args) / device.method(args) in a UI scenario → the driver's
    // screen-text layer (runtime/screen-text), or a clear "not supported" error.
    if (isNativeNamespaceCall(expr)) {
      uiNativeUsed = true;
      return `_iktScreen(browser, '${objStr}.${expr.method}').${expr.method}(${args})`;
    }
    return promiseMap(expr, `${objStr}${dotOf(expr)}${expr.method}(${args})`);
  }

  return `${expr.method}(${args})`;
}

/**
 * `<promise>.then(…)` / `.catch(…)` / `.finally(…)`: the receiver is used AS a
 * promise, so it is not awaited in place (`(await x()).then` reads `.then` off
 * the value); the whole chain is a promise, awaited where it stands.
 */
function isPromiseChain(expr) {
  return !!(expr && expr.type === 'Call' && expr.object && (expr.method === 'then' || expr.method === 'catch' || expr.method === 'finally'));
}

/** A name, or a chain of member / literal-index reads off one — safe to emit twice. */
function isPlainReference(e) {
  if (!e) return false;
  if (e.type === 'Identifier') return true;
  if (e.type === 'MemberAccess') return isPlainReference(e.object);
  if (e.type === 'IndexAccess') {
    return isPlainReference(e.object) && !!e.index &&
      (e.index.type === 'NumberLiteral' || e.index.type === 'StringLiteral' || e.index.type === 'Identifier');
  }
  return false;
}

/** `xs.map(cb)` with a promise-yielding callback → `Promise.all(xs.map(cb))` (see isPromiseMap). */
function promiseMap(expr, emitted) {
  return isPromiseMap(expr) && !bareMaps.has(expr) ? `Promise.all(${emitted})` : emitted;
}

function emitObjectKey(key) {
  // Quote keys that aren't valid JS identifiers (e.g. dotted paths, dashes)
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : `'${key}'`;
}

function emitObjectLiteral(expr) {
  if (expr.properties.length === 0) return '{}';
  const property = p => p.value.type === 'Spread' ? emitExpr(p.value) : `${emitObjectKey(p.key)}: ${emitOperand(p.value)}`;
  if (expr.properties.length <= 3) {
    const props = expr.properties.map(property);
    const oneLine = `{ ${props.join(', ')} }`;
    if (oneLine.length <= 80) return oneLine;
  }
  // Multi-line object — use inline format for readability
  const props = expr.properties.map(property);
  return `{\n      ${props.join(',\n      ')},\n    }`;
}

// Parenthesised for the same reason as BinaryOp/Comparison: the parser drops
// grouping parens, so a coalesce nested inside another operator loses its
// precedence. `(a ?? 0) - (b ?? 0)` emitted `a || 0 - b || 0`, which evaluates
// to `a` — arithmetic silently wrong inside a test that still passes.
/** `.` or, for a member reached through `a?.b`, `?.`. */
function dotOf(expr) {
  return expr.optional ? '?.' : '.';
}

function emitCoalesce(expr) {
  const left = emitOperand(expr.left);
  const right = emitOperand(expr.right);

  // Use optional chaining pattern: res.id || res.item?.id
  // Detect if right side is a member chain and add ?. for safety
  if (expr.right.type === 'MemberAccess' && expr.right.object.type === 'MemberAccess') {
    // Deep access: res.item.id → res.item?.id
    const outerObj = emitExpr(expr.right.object.object);
    const midProp = expr.right.object.property;
    const endProp = expr.right.property;
    return `(${left} || ${outerObj}.${midProp}?.${endProp})`;
  }
  return `(${left} || ${right})`;
}

// --- Helpers ---

/**
 * Collect local variable names assigned inside try blocks within a statement list.
 * These need `let` instead of `const` so that reassignment inside the try block
 * actually modifies the outer variable rather than creating a new block-scoped one.
 */
function collectTryLocals(stmts) {
  // Collect variables that need `let` instead of `const`:
  // Variables assigned in multiple scopes (e.g. before a try + inside catch,
  // or at if-level + inside a nested try/catch within that if).
  const locals = new Set();

  function scan(body) {
    const scopeAssignments = new Set();
    const nestedAssignments = new Set();

    for (const stmt of body) {
      if (stmt.type === 'Assignment' && !isStateAccess(stmt.target) && stmt.target.type === 'Identifier') {
        scopeAssignments.add(stmt.target.name);
      }
      // A callback that assigns a name this scope declares (`done = false` …
      // `p.then(() => { done = true })`) reassigns it: `let`, not `const`.
      arrowWrites(stmt, nestedAssignments);
      if (stmt.type === 'Try') {
        collectFrom(stmt.body, nestedAssignments);
        if (stmt.catchBody) collectFrom(stmt.catchBody, nestedAssignments);
        // Recurse into try/catch bodies for deeper nesting
        scan(stmt.body);
        if (stmt.catchBody) scan(stmt.catchBody);
      }
      if (stmt.type === 'If') {
        collectFrom(stmt.body, nestedAssignments);
        if (stmt.elseBody) collectFrom(stmt.elseBody, nestedAssignments);
        // Recurse into if/else bodies
        scan(stmt.body);
        if (stmt.elseBody) scan(stmt.elseBody);
      }
      if (stmt.type === 'ForEach') {
        collectFrom(stmt.body, nestedAssignments);
        scan(stmt.body);
      }
      // `while` bodies exist to mutate something declared outside them — a
      // counter, an accumulator. Without this the body re-declares it with
      // `const` on every iteration, which is invalid JS and surfaces from the
      // runner as an opaque "Assignment to constant variable".
      if (stmt.type === 'While') {
        collectFrom(stmt.body, nestedAssignments);
        scan(stmt.body);
      }
    }

    for (const name of nestedAssignments) {
      if (scopeAssignments.has(name)) {
        locals.add(name);
      }
    }
  }

  function collectFrom(body, into) {
    for (const stmt of body) {
      if (stmt.type === 'Assignment' && !isStateAccess(stmt.target) && stmt.target.type === 'Identifier') {
        into.add(stmt.target.name);
      }
      if (stmt.type === 'Try') {
        collectFrom(stmt.body, into);
        if (stmt.catchBody) collectFrom(stmt.catchBody, into);
      }
      if (stmt.type === 'If') {
        collectFrom(stmt.body, into);
        if (stmt.elseBody) collectFrom(stmt.elseBody, into);
      }
      if (stmt.type === 'ForEach') {
        collectFrom(stmt.body, into);
      }
      if (stmt.type === 'While') {
        collectFrom(stmt.body, into);
      }
    }
  }

  scan(stmts);
  return locals;
}

function isStateAccess(expr) {
  if (expr.type === 'MemberAccess' && expr.object.type === 'Identifier' && expr.object.name === 'state') {
    return true;
  }
  return false;
}

/**
 * True while a UI scenario (functional test) is being emitted. Its driver
 * objects — browser, remote, http — are async, but only the statement-level
 * emitters passed `uiMode`; the NESTED checks (a member read off a call, a call
 * in argument position) asked without it. So
 *   `assert.equal(http.readAction("items-get", path).data.status, "done")`
 * compiled to a property read off an unresolved Promise — `.data` undefined —
 * and `x = http.readAction(...).data.id` threw "reading 'id'" at run time. The
 * scope makes every check inside a UI scenario know its drivers.
 */
let uiDriverScope = false;
// Set when a UI scenario uses screen.* / device.*: the file then gets _iktScreen.
let uiNativeUsed = false;

/**
 * `screen.<verb>(…)` / `device.<verb>(…)` inside a UI scenario: text on a native
 * device's screen (system UI included) and system prompts. Reserved names there.
 */
function isNativeNamespaceCall(expr) {
  return uiDriverScope && expr && expr.type === 'Call' && expr.object &&
    expr.object.type === 'Identifier' && (expr.object.name === 'screen' || expr.object.name === 'device');
}

function emitScreenHelper(lines) {
  lines.push('// screen.* / device.* — the driver\'s screen-text layer (ikt-tools/runtime/screen-text).');
  lines.push('function _iktScreen(browser, verb) {');
  lines.push("  const method = verb.slice(verb.indexOf('.') + 1);");
  lines.push("  const layer = browser && (verb.startsWith('device.') ? (browser.device || browser.screen) : browser.screen);");
  lines.push("  if (layer && typeof layer[method] === 'function') return layer;");
  lines.push("  const platform = (browser && (browser.platform || (browser.constructor && browser.constructor.name))) || 'this';");
  lines.push("  throw new Error(verb + ' is not supported on the ' + platform + ' driver (it has no browser.screen; see ikt-tools/runtime/screen-text)');");
  lines.push('}');
  lines.push('');
}

// `store.method(...)` is the store validator — the runner's ctx.store — in
// suites, steps and scenarios. A unit has no ctx, so there `store` stays an
// ordinary name (generateUnit turns this off).
let storeScope = false;

function emitStoreHelper(lines) {
  lines.push('function _iktStore(ctx) {');
  lines.push('  if (ctx && ctx.store) return ctx.store;');
  lines.push("  throw new Error('store.*: this run has no store validator — the runner puts one on ctx.store');");
  lines.push('}');
  lines.push('');
}

// The WebSocket client: the runner's ctx.ws, else IKT's own (runtime/ws.js,
// re-exported by the test framework).
function emitWsHelper(lines) {
  lines.push('function _iktWs(ctx) {');
  lines.push('  if (ctx && ctx.ws) return ctx.ws;');
  lines.push("  const fw = require('../helpers/test-framework');");
  lines.push('  if (fw.ws) return fw.ws;');
  lines.push("  throw new Error('ws.*: no WebSocket client — the runner puts one on ctx.ws, or the test framework re-exports ikt-tools/runtime/node');");
  lines.push('}');
  lines.push('');
}

/**
 * THE rule for every sub-expression: an async child is awaited where it stands,
 * parenthesised — `(await mongoValidator.x())`. Every composite emitter (object
 * and array literals, spreads, call arguments and receivers, `new`, member and
 * index reads, operators, `??`, the conditional) and every statement head (`if`,
 * `while`, `for`) renders its children through this, so no shape is special.
 *
 * Before it was one rule per shape, and the shapes nobody had hit yet were
 * emitted raw: `{ token: mongo.getToken(e) }` sent a Promise as the token, and a
 * builtin argument emitted as a bare `await x` broke as soon as the builtin put it
 * in receiver position — `find(client.x(), "id", v)` became
 * `await ctx.client.x().find(…)`, where the await binds to the whole chain.
 * The parentheses are what make the await bind to the call alone.
 *
 * `emitter` is the calling context's own emitter (emitExprInAs in an `as` block).
 */
function emitOperand(expr, emitter) {
  const emit = emitter || emitExpr;
  return isAsyncExpr(expr) ? `(await ${emit(expr)})` : emit(expr);
}

/** An expression's children that are emitted through emitOperand (see awaitsHere). */
function awaitedChildren(node) {
  switch (node.type) {
    case 'Assignment': return [node.value];
    case 'ExprStatement': return [node.expression];
    case 'ForEach': return [node.iterable];
    case 'If':
    case 'While': return [node.condition];
    case 'MemberAccess': return [node.object];
    case 'IndexAccess': return [node.object, node.index];
    case 'Call': {
      const promiseStatic = node.object && node.object.type === 'Identifier' && node.object.name === 'Promise';
      return [isPromiseChain(node) ? null : node.object, ...(node.args || []).filter(a => !(promiseStatic && isPromiseMap(a)))];
    }
    case 'NewExpression': return node.args || [];
    case 'ObjectLiteral': return (node.properties || []).map(p => p.value);
    case 'ArrayLiteral': return node.elements || [];
    case 'Spread': return [node.argument];
    case 'Coalesce':
    case 'Comparison': return [node.left, node.right];
    case 'BinaryOp': return node.op === 'delete' ? [] : [node.left, node.right];
    case 'Conditional': return [node.test, node.consequent, node.alternate];
    default: return [];
  }
}

/**
 * Array methods that call their callback synchronously and use what it returns.
 * Handed a callback that yields a promise (an arrow whose body awaits or IS an
 * async call, an async local arrow or helper), they compute with Promises:
 * `.filter` keeps everything (a Promise is truthy), `.find` the first element,
 * `.forEach` fires and forgets. `.map` alone has an obvious meaning — the array
 * of results — and is emitted `Promise.all(xs.map(…))` (awaited like any async
 * call, so the callbacks run concurrently); the others are compile errors.
 */
const SYNC_ARRAY_CALLBACK_METHODS = new Set([
  'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every',
  'forEach', 'reduce', 'reduceRight', 'flatMap', 'sort', 'toSorted',
]);

function yieldsPromise(fnExpr) {
  if (!fnExpr) return false;
  if (fnExpr.type === 'ArrowFunction') return isPromiseArrow(fnExpr);
  if (fnExpr.type === 'Identifier') return asyncLocalArrows.has(fnExpr.name) || isAsyncUserCallable(fnExpr.name);
  return false;
}

/** `xs.map(cb)` whose callback yields a promise — emitted and awaited as Promise.all. */
function isPromiseMap(expr) {
  return !!(expr && expr.type === 'Call' && expr.object && expr.method === 'map'
    && !isAsyncNamespaceCall(expr) && (expr.args || []).length > 0 && yieldsPromise(expr.args[0]));
}

/** Refuse an async callback handed to a synchronous array method (see the set above). */
function refuseAsyncArrayCallback(expr) {
  if (!expr.object || !SYNC_ARRAY_CALLBACK_METHODS.has(expr.method) || isAsyncNamespaceCall(expr)) return;
  if (!(expr.args || []).some(yieldsPromise)) return;
  throw new Error(`IKT: .${expr.method}() calls its callback synchronously, but this callback yields a Promise ` +
    `(it makes an async call), so .${expr.method}( would compute with unresolved Promises. ` +
    `Use .map(…) first (awaited as Promise.all) and ${expr.method} the results, or a for loop.`);
}

/** Promise maps emitted without their Promise.all: direct arguments of Promise.* (see emitCall). */
const bareMaps = new WeakSet();

/** A method call on one of the async namespaces (client, mongo, ctx, browser, …). */
function isAsyncNamespaceCall(expr, uiMode) {
  uiMode = uiMode || uiDriverScope;
  if (!expr || expr.type !== 'Call' || !expr.object) return false;
  const objStr = exprRootName(expr.object);
  if (objStr === 'client' || objStr === 'ctx' || objStr === 'mongo') return true;
  if ((objStr === 'store' || objStr === 'ws') && storeScope) return true;
  // UI scenario objects — browser, remote and http calls are async
  if (uiMode && (objStr === 'browser' || objStr === 'remote' || objStr === 'http')) return true;
  // screen.* / device.* (runtime/screen-text) are async too
  if (uiMode && expr.object.type === 'Identifier' && (objStr === 'screen' || objStr === 'device')) return true;
  return false;
}

function isAsyncExpr(expr, uiMode) {
  if (!expr) return false;
  uiMode = uiMode || uiDriverScope;
  // Client calls and mongo calls are async
  if (expr.type === 'Call') {
    if (isAsyncNamespaceCall(expr, uiMode)) return true;
    // A method of an async call's result is awaited too: the receiver is awaited
    // in place, and the method may itself be async — a fluent client
    // (`client.anon.withToken(k).get("/me")` → `await (await …withToken(k)).get(…)`).
    // Awaiting a sync result is a no-op. Also client.x().then(f): the chain is
    // the promise (see isPromiseChain).
    if (expr.object && receiverIsAsync(expr.object, uiMode)) return true;
    // xs.map(cb) whose callback yields a promise → Promise.all(xs.map(cb)).
    if (isPromiseMap(expr)) return true;
    // sleep() is async (returns a Promise)
    if (!expr.object && expr.method === 'sleep' && !isUserCallable('sleep')) return true;
    // waitUntil() polls and returns a Promise of the value
    if (!expr.object && expr.method === 'waitUntil' && !isUserCallable('waitUntil')) return true;
    // A unit `fn` helper whose body awaits is emitted async (emitUnitHelpers).
    if (!expr.object && isAsyncUserCallable(expr.method)) return true;
    // A local arrow whose call yields a promise (asyncLocalArrows).
    if (!expr.object && asyncLocalArrows.has(expr.method)) return true;
    return false;
  }
  // Coalesce where either side is async
  if (expr.type === 'Coalesce') {
    return isAsyncExpr(expr.left, uiMode) || isAsyncExpr(expr.right, uiMode);
  }
  if (expr.type === 'Conditional') {
    return isAsyncExpr(expr.test, uiMode) || isAsyncExpr(expr.consequent, uiMode) || isAsyncExpr(expr.alternate, uiMode);
  }
  return false;
}

/** Is `expr` an async call, or a member / index read off one (`client.a().items`)? */
function receiverIsAsync(expr, uiMode) {
  if (!expr) return false;
  if (expr.type === 'MemberAccess' || expr.type === 'IndexAccess') return receiverIsAsync(expr.object, uiMode);
  return expr.type === 'Call' && isAsyncExpr(expr, uiMode);
}

function exprRootName(expr) {
  if (expr.type === 'Identifier') return expr.name;
  if (expr.type === 'MemberAccess') return exprRootName(expr.object);
  return '';
}

// --- Step / Scenario generation ---

function stepNameToFunc(name) {
  return 'step_' + name.replace(/[^a-zA-Z0-9]+/g, '_').replace(/_+$/, '').toLowerCase();
}

function generateSteps(ast, options = {}) {
  const stepDefs = ast.stepDefs || [];
  if (stepDefs.length === 0) return '';
  storeScope = true;

  const lines = [];
  lines.push('/**');
  lines.push(' * IKT Step Definitions');
  lines.push(' * Auto-generated by IKT compiler — do not edit manually.');
  lines.push(' */');
  lines.push('');

  // Trace preamble — always compiled in, only activates when IKT_TRACE=1
  lines.push('const _iktTrace = {');
  lines.push("  enabled: process.env.IKT_TRACE === '1',");
  lines.push('  depth: 0,');
  lines.push("  log(msg) { if (this.enabled) console.log('  '.repeat(this.depth) + '[IKT TRACE] ' + msg); },");
  lines.push("  enter(name) { this.log('\\u2192 ' + name); this.depth++; },");
  lines.push("  exit(name) { this.depth--; this.log('\\u2190 ' + name); },");
  lines.push('};');
  lines.push('');

  // The mongo validator only when a step uses it: an unconditional require
  // made every steps module fail to load in a project without one.
  const body = [];
  for (const step of stepDefs) {
    emitStepDef(step, body, 0);
    body.push('');
  }
  if (body.some((l) => /\bmongoValidator\./.test(l))) {
    lines.push("const mongoValidator = require('../helpers/mongo-validator');");
    lines.push('');
  }
  lines.push(...body);

  // Export all steps as a map
  lines.push('const steps = {');
  for (const step of stepDefs) {
    const funcName = stepNameToFunc(step.name);
    lines.push(`${indent(1)}'${escapeString(step.name, 'node')}': ${funcName},`);
  }
  lines.push('};');
  lines.push('');
  lines.push('module.exports = { steps };');
  lines.push('');
  if (usesStore(stepDefs)) emitStoreHelper(lines);
  if (usesWs(stepDefs)) emitWsHelper(lines);

  return lines.join('\n');
}

function emitStepDef(step, lines, depth) {
  const funcName = stepNameToFunc(step.name);
  const userParams = step.params.length > 0 ? ', ' + step.params.join(', ') : '';
  lines.push(`${indent(depth)}async function ${funcName}(ctx, state, assert${userParams}) {`);
  withScope(step.params, () => emitStatements(step.body, lines, depth + 1));
  lines.push(`${indent(depth)}}`);
}

function generateScenario(ast, options = {}) {
  asyncLocalArrows = new Set();
  const scenarios = ast.scenarios || [];
  if (scenarios.length === 0) return '';

  // UI scenario mode — @ui tagged scenarios use a different emitter
  if (options.mode === 'ui' || isUIScenarioFile(scenarios)) {
    storeScope = false;   // not wired into the UI emitter
    return emitUIScenarioFile(ast, options);
  }

  storeScope = true;
  const lines = [];
  const usedFeatures = analyzeFeaturesMulti(scenarios);
  const hasAsBlocks = scenarios.some(s => s.clauses.some(c => c.type === 'AsBlock'));
  const hasStubs = scenarios.some(s => s.stubDecls && s.stubDecls.length > 0);

  lines.push('/**');
  lines.push(' * IKT Scenario Tests');
  lines.push(' * Auto-generated by IKT compiler — do not edit manually.');
  lines.push(' */');
  lines.push('');

  // Trace preamble — always compiled in, only activates when IKT_TRACE=1
  lines.push('const _iktTrace = {');
  lines.push("  enabled: process.env.IKT_TRACE === '1',");
  lines.push('  depth: 0,');
  lines.push("  log(msg) { if (this.enabled) console.log('  '.repeat(this.depth) + '[IKT TRACE] ' + msg); },");
  lines.push("  enter(name) { this.log('\\u2192 ' + name); this.depth++; },");
  lines.push("  exit(name) { this.depth--; this.log('\\u2190 ' + name); },");
  lines.push('};');
  lines.push('');

  // Imports
  const anyScenarioOverrides = (ast.scenarios || []).some((sc) => sc.configOverrides || sc.flagOverrides);
  lines.push(anyScenarioOverrides
    ? "const { suite, test, before, after, assert, applyOverrides, restoreOverrides } = require('../helpers/test-framework');"
    : "const { suite, test, before, after, assert } = require('../helpers/test-framework');");
  if (usedFeatures.mongo) {
    lines.push("const mongoValidator = require('../helpers/mongo-validator');");
  }
  if (hasAsBlocks) {
    lines.push("const { setupMultiUserContext, teardownMultiUserContext } = require('../helpers/test-account');");
  }
  if (hasStubs) {
    lines.push("const { createStub } = require('../helpers/stub-manager');");
  }
  lines.push('');

  // Step imports — merge all step modules provided
  if (options.stepModules && options.stepModules.length > 0) {
    for (const mod of options.stepModules) {
      lines.push(`const { steps: ${mod.varName} } = require('${mod.path}');`);
    }
    lines.push('');
    // Merge all steps into one object
    lines.push(`const steps = Object.assign({}, ${options.stepModules.map(m => m.varName).join(', ')});`);
    lines.push('');
  } else {
    lines.push('const steps = {};');
    lines.push('');
  }

  // Inline step definitions from this file (if any)
  const inlineSteps = ast.stepDefs || [];
  if (inlineSteps.length > 0) {
    for (const step of inlineSteps) {
      emitStepDef(step, lines, 0);
      lines.push('');
    }
    // Merge inline steps
    for (const step of inlineSteps) {
      const funcName = stepNameToFunc(step.name);
      lines.push(`steps['${escapeString(step.name, 'node')}'] = ${funcName};`);
    }
    lines.push('');
  }

  // Persona seed functions
  emitPersonaFunctions(ast, lines);

  // ACTIONS/VERSIONS — the union of every scenario's `[action-id]` list in this
  // file. Empty when none are declared, which is the historic shape.
  const scenarioActionIds = [];
  for (const sc of scenarios) {
    for (const id of (sc.actionIds || [])) if (!scenarioActionIds.includes(id)) scenarioActionIds.push(id);
  }
  const versionOf = (id) => {
    const found = (options.actions || []).find((a) => a.id === id);
    return (found && found.version) || '1.0.0';
  };
  lines.push(`const ACTIONS = [${scenarioActionIds.map((id) => `'${id}'`).join(', ')}];`);
  lines.push(`const VERSIONS = { ${scenarioActionIds.map((id) => `'${id}': '${versionOf(id)}'`).join(', ')} };`);
  lines.push('');

  // Each scenario becomes a suite with a single sequential test
  for (const scenario of scenarios) {
    emitScenario(scenario, lines, 0, ast);
    lines.push('');
  }
  if (usesStore(scenarios)) emitStoreHelper(lines);
  if (usesWs(scenarios)) emitWsHelper(lines);

  return lines.join('\n');
}

function emitScenario(scenario, lines, depth, ast) {
  const scenarioName = escapeString(scenario.name, 'node');
  const hasAsBlocks = scenario.clauses.some(c => c.type === 'AsBlock');

  // Tags comment. The runtime doesn't read tag values anywhere, so we only
  // emit a comment record — emitting a `const TAGS = [...]` here collides
  // when a single file contains multiple tagged scenarios (e.g.
  // widget-capture-flow.ikt has two `@widget-launch` scenarios).
  if (scenario.tags && scenario.tags.length > 0) {
    lines.push(`${indent(depth)}// Tags: ${scenario.tags.map(t => '@' + t).join(' ')}`);
  }

  // Data-driven: expand each row into a separate suite
  if (scenario.dataRows && scenario.dataRows.length > 0) {
    for (const row of scenario.dataRows) {
      const rowLabel = row.map(e => e.type === 'StringLiteral' ? e.value : emitExpr(e)).join(', ');
      const testName = escapeString(`${scenario.name} [${rowLabel}]`, 'node');

      lines.push(`${indent(depth)}suite('${testName}', ACTIONS, VERSIONS, async (ctx, { test, assert, before, after }) => {`);
      lines.push('');

      if (scenarioNeedsState(scenario, ast)) {
        lines.push(`${indent(depth + 1)}const state = {};`);
        lines.push('');
      }

      // Emit background as before hook
      if (ast && ast.background) {
        lines.push(`${indent(depth + 1)}before(async (ctx) => {`);
        emitStatements(ast.background.body, lines, depth + 2);
        lines.push(`${indent(depth + 1)}});`);
        lines.push('');
      }

      const dataLocals = collectScenarioLocals(scenario, ast);
      lines.push(`${indent(depth + 1)}test('${testName}', [${(scenario.actionIds || []).map((id) => `'${id}'`).join(', ')}], async (ctx, assert) => {`);
      lines.push(`${indent(depth + 2)}_iktTrace.enter('scenario "${testName}"');`);

      // Inject data param declarations at top
      for (let i = 0; i < scenario.dataParams.length; i++) {
        lines.push(`${indent(depth + 2)}const ${scenario.dataParams[i]} = ${emitExpr(row[i])};`);
      }
      if (dataLocals.length > 0) {
        lines.push(`${indent(depth + 2)}let ${dataLocals.join(', ')};`);
      }

      // The pre-declared locals are visible to a callback's body (scopeStack).
      withScope([...scenario.dataParams, ...dataLocals], () => {
        for (const clause of scenario.clauses) {
          emitScenarioClauseOrAsBlock(clause, lines, depth + 2, true, ast);
        }
      });

      lines.push(`${indent(depth + 2)}_iktTrace.exit('scenario "${testName}"');`);
      lines.push(`${indent(depth + 1)}});`);
      lines.push('');

      if (scenario.after) {
        emitAfterHook(scenario.after, lines, depth + 1);
        lines.push('');
      }

      lines.push(`${indent(depth)}});`);
      lines.push('');
    }
    return;
  }

  lines.push(`${indent(depth)}suite('${scenarioName}', ACTIONS, VERSIONS, async (ctx, { test, assert, before, after }) => {`);
  lines.push('');

  // State — also needed when persona clauses write to state, or when run scenario is used
  const hasRunScenario = scenario.clauses.some(c => c.type === 'RunScenario');
  const hasPersonaClauses = scenario.clauses.some(c =>
    c.personaName || (c.type === 'AsBlock' && c.clauses && c.clauses.some(ac => ac.personaName))
  );
  if (hasPersonaClauses || hasRunScenario || scenarioNeedsState(scenario, ast)) {
    lines.push(`${indent(depth + 1)}const state = {};`);
    lines.push('');
  }

  // Stub declarations
  if (scenario.stubDecls && scenario.stubDecls.length > 0) {
    for (const stub of scenario.stubDecls) {
      lines.push(`${indent(depth + 1)}const ${stub.varName} = createStub('${escapeString(stub.stubType, 'node')}');`);
    }
    lines.push('');
  }

  // Background as before hook
  if (ast && ast.background) {
    lines.push(`${indent(depth + 1)}before(async (ctx) => {`);
    emitStatements(ast.background.body, lines, depth + 2);
    lines.push(`${indent(depth + 1)}});`);
    lines.push('');
  }

  // Multi-user setup
  if (hasAsBlocks) {
    const labels = [];
    for (const c of scenario.clauses) {
      if (c.type === 'AsBlock' && !labels.includes(c.label)) {
        labels.push(c.label);
      }
    }
    lines.push(`${indent(depth + 1)}before(async (ctx) => {`);
    lines.push(`${indent(depth + 2)}ctx.users = await setupMultiUserContext(ctx, [${labels.map(l => `'${escapeString(l, 'node')}'`).join(', ')}]);`);
    lines.push(`${indent(depth + 1)}});`);
    lines.push('');
  }

  // `with config { … }` / `with flags { … }` — apply. Registered before the
  // scenario's own body and paired with the restore emitted at the bottom.
  emitOverrideApply(scenario, lines, depth + 1);

  // Collect all local variable names across all clauses to emit `let` declarations
  const scenarioLocals = collectScenarioLocals(scenario, ast);
  lines.push(`${indent(depth + 1)}test('${scenarioName}', [${(scenario.actionIds || []).map((id) => `'${id}'`).join(', ')}], async (ctx, assert) => {`);
  lines.push(`${indent(depth + 2)}_iktTrace.enter('scenario "${scenarioName}"');`);

  if (scenarioLocals.length > 0) {
    lines.push(`${indent(depth + 2)}let ${scenarioLocals.join(', ')};`);
  }

  // The pre-declared locals are visible to a callback's body (scopeStack).
  withScope(scenarioLocals, () => {
    for (const clause of scenario.clauses) {
      emitScenarioClauseOrAsBlock(clause, lines, depth + 2, true, ast);
    }
  });

  lines.push(`${indent(depth + 2)}_iktTrace.exit('scenario "${scenarioName}"');`);
  lines.push(`${indent(depth + 1)}});`);
  lines.push('');

  // After hook
  if (scenario.after) {
    emitAfterHook(scenario.after, lines, depth + 1);
    lines.push('');
  }

  // Multi-user teardown
  if (hasAsBlocks) {
    lines.push(`${indent(depth + 1)}after(async (ctx) => {`);
    lines.push(`${indent(depth + 2)}await teardownMultiUserContext(ctx);`);
    lines.push(`${indent(depth + 1)}});`);
    lines.push('');
  }

  // `with config` / `with flags` — restore, registered LAST so it runs last.
  emitOverrideRestore(scenario, lines, depth + 1);

  lines.push(`${indent(depth)}});`);
}

/**
 * Emit the `with config`/`with flags` APPLY hook for a suite or scenario.
 * Shared so the two paths cannot drift on the ordering guarantee: apply is
 * registered FIRST (before the body's own before hooks), restore LAST.
 */
function emitOverrideApply(node, lines, depth) {
  if (!node.configOverrides && !node.flagOverrides) return;
  lines.push(`${indent(depth)}// Suite-level environment overrides — applied here, restored in the after hook`);
  lines.push(`${indent(depth)}// at the bottom. Compiler-owned: the restore cannot be forgotten or skipped.`);
  lines.push(`${indent(depth)}const _iktOverrideSpec = {`);
  if (node.configOverrides) lines.push(`${indent(depth + 1)}config: ${emitExpr(node.configOverrides)},`);
  if (node.flagOverrides) lines.push(`${indent(depth + 1)}flags: ${emitExpr(node.flagOverrides)},`);
  lines.push(`${indent(depth)}};`);
  lines.push(`${indent(depth)}let _iktOverrideToken = null;`);
  lines.push(`${indent(depth)}before(async (ctx) => {`);
  lines.push(`${indent(depth + 1)}_iktOverrideToken = await applyOverrides(ctx, _iktOverrideSpec);`);
  lines.push(`${indent(depth)}});`);
  lines.push('');
}

function emitOverrideRestore(node, lines, depth) {
  if (!node.configOverrides && !node.flagOverrides) return;
  lines.push(`${indent(depth)}after(async (ctx) => {`);
  lines.push(`${indent(depth + 1)}await restoreOverrides(ctx, _iktOverrideToken);`);
  lines.push(`${indent(depth)}});`);
  lines.push('');
}

function collectScenarioLocals(scenario, ast) {
  const locals = new Set();

  function collectFromStmts(stmts) {
    for (const stmt of stmts) {
      if (stmt.type === 'Assignment' && !isStateAccess(stmt.target) && stmt.target.type === 'Identifier') {
        locals.add(stmt.target.name);
      }
      if (stmt.type === 'If') {
        collectFromStmts(stmt.body);
        if (stmt.elseBody) collectFromStmts(stmt.elseBody);
      }
      if (stmt.type === 'Try') collectFromStmts(stmt.body);
      if (stmt.type === 'ForEach' || stmt.type === 'While') collectFromStmts(stmt.body);
    }
  }

  function collectFromClauses(clauses) {
    for (const clause of clauses) {
      if (clause.type === 'RunScenario') {
        // Recurse into the inlined scenario's clauses
        const importedScenarios = (ast && ast._importedScenarios) || {};
        const localScenarios = (ast && ast.scenarios) || [];
        const target = importedScenarios[clause.scenarioName] || localScenarios.find(s => s.name === clause.scenarioName);
        if (target) collectFromClauses(target.clauses);
      } else if (clause.type === 'AsBlock') {
        // As blocks use their own _ctx scope — still collect vars from inline bodies
        for (const ac of clause.clauses) {
          if (ac.body) collectFromStmts(ac.body);
        }
      } else if (clause.body) {
        collectFromStmts(clause.body);
      }
    }
  }

  collectFromClauses(scenario.clauses);

  return [...locals];
}

function emitScenarioClauseOrAsBlock(clause, lines, depth, inScenario, ast) {
  if (clause.type === 'RunScenario') {
    emitRunScenario(clause, lines, depth, ast);
  } else if (clause.type === 'AsBlock') {
    emitAsBlock(clause, lines, depth);
  } else {
    emitScenarioClause(clause, lines, depth, inScenario);
  }
}

function emitRunScenario(clause, lines, depth, ast) {
  const scenarioName = clause.scenarioName;
  // Look up in imported scenarios first, then local scenarios
  const importedScenarios = (ast && ast._importedScenarios) || {};
  const localScenarios = (ast && ast.scenarios) || [];
  const target = importedScenarios[scenarioName] || localScenarios.find(s => s.name === scenarioName);

  if (!target) {
    lines.push(`${indent(depth)}// ERROR: scenario "${escapeString(scenarioName, 'node')}" not found`);
    return;
  }

  lines.push(`${indent(depth)}// run scenario "${escapeString(scenarioName, 'node')}"`);
  lines.push(`${indent(depth)}_iktTrace.enter('run scenario "${escapeString(scenarioName, 'node')}"');`);
  // Inline the target scenario's clauses (but not its after hook — cleanup stays with the host)
  for (const c of target.clauses) {
    emitScenarioClauseOrAsBlock(c, lines, depth, true, ast);
  }
  lines.push(`${indent(depth)}_iktTrace.exit('run scenario "${escapeString(scenarioName, 'node')}"');`);
}

function emitAsBlock(asBlock, lines, depth) {
  const label = escapeString(asBlock.label, 'node');

  // Collect locals from all inline clause bodies in this as block
  const asLocals = new Set();
  for (const clause of asBlock.clauses) {
    if (clause.body) {
      for (const stmt of clause.body) {
        if (stmt.type === 'Assignment' && !isStateAccess(stmt.target) && stmt.target.type === 'Identifier') {
          asLocals.add(stmt.target.name);
        }
      }
    }
  }

  lines.push(`${indent(depth)}// as "${label}"`);
  lines.push(`${indent(depth)}{`);
  lines.push(`${indent(depth + 1)}const _ctx = ctx.users['${label}'];`);
  if (asLocals.size > 0) {
    lines.push(`${indent(depth + 1)}let ${[...asLocals].join(', ')};`);
  }

  for (const clause of asBlock.clauses) {
    emitScenarioClauseInAs(clause, lines, depth + 1);
  }

  lines.push(`${indent(depth)}}`);
}

function emitScenarioClauseInAs(clause, lines, depth) {
  const kindLabel = clause.kind.charAt(0).toUpperCase() + clause.kind.slice(1);

  if (clause.personaName) {
    const funcName = personaNameToFunc(clause.personaName);
    lines.push(`${indent(depth)}// ${kindLabel}: persona "${clause.personaName}"`);
    lines.push(`${indent(depth)}await ${funcName}(_ctx, state);`);
    return;
  }

  if (clause.stepName) {
    const args = clause.args.map(a => emitOperand(a, emitExprInAs)).join(', ');
    const argsStr = args ? ', ' + args : '';
    lines.push(`${indent(depth)}// ${kindLabel}: ${clause.stepName}`);
    lines.push(`${indent(depth)}await steps['${escapeString(clause.stepName, 'node')}'](_ctx, state, assert${argsStr});`);
  } else if (clause.body) {
    lines.push(`${indent(depth)}// ${kindLabel}`);
    emitStatementsInAs(clause.body, lines, depth);
  }
}

function emitStatementsInAs(stmts, lines, depth) {
  for (const stmt of stmts) {
    emitStatementInAs(stmt, lines, depth);
  }
}

function emitStatementInAs(stmt, lines, depth) {
  switch (stmt.type) {
    case 'Assignment': {
      const target = emitExprInAs(stmt.target);
      const value = emitExprInAs(stmt.value);
      const isAsync = isAsyncExpr(stmt.value);
      // All locals are pre-declared with let in the as block scope
      lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
      break;
    }
    case 'ExprStatement': {
      const expr = emitExprInAs(stmt.expression);
      const isAsync = isAsyncExpr(stmt.expression);
      lines.push(`${indent(depth)}${isAsync ? 'await ' : ''}${expr};`);
      break;
    }
    case 'If':
      emitIfInAs(stmt, lines, depth);
      break;
    case 'Try':
      lines.push(`${indent(depth)}try {`);
      emitStatementsInAs(stmt.body, lines, depth + 1);
      if (stmt.catchBody) {
        const catchParam = stmt.catchVar ? `(${stmt.catchVar}) ` : '';
        lines.push(`${indent(depth)}} catch ${catchParam}{`);
        emitStatementsInAs(stmt.catchBody, lines, depth + 1);
      } else {
        lines.push(`${indent(depth)}} catch (_e) {`);
        lines.push(`${indent(depth + 1)}if (_iktTrace.enabled) _iktTrace.log('catch: ' + _e.message);`);
      }
      lines.push(`${indent(depth)}}`);
      break;
    case 'AssertThrows':
      emitAssertThrows(stmt, lines, depth, emitStatementsInAs);
      break;
    case 'ForEach':
      lines.push(`${indent(depth)}for (const ${stmt.varName} of ${forEachIterable(stmt, emitExprInAs(stmt.iterable))}) {`);
      emitStatementsInAs(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    case 'While':
      lines.push(`${indent(depth)}while (${emitOperand(stmt.condition, emitExprInAs)}) {`);
      emitStatementsInAs(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    case 'Comment':
      lines.push(`${indent(depth)}${formatComment(stmt.text, 'node')}`);
      break;
    default:
      throw new Error(`IKT: an 'as' block cannot contain a '${stmt.type}' statement (no emitter for it)`);
  }
}

function emitIfInAs(stmt, lines, depth) {
  const cond = emitOperand(stmt.condition, emitExprInAs);
  lines.push(`${indent(depth)}if (${cond}) {`);
  emitStatementsInAs(stmt.body, lines, depth + 1);
  if (stmt.elseBody) {
    if (stmt.elseBody.length === 1 && stmt.elseBody[0].type === 'If') {
      lines.push(`${indent(depth)}} else`);
      emitIfInAs(stmt.elseBody[0], lines, depth);
    } else {
      lines.push(`${indent(depth)}} else {`);
      emitStatementsInAs(stmt.elseBody, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
    }
  } else {
    lines.push(`${indent(depth)}}`);
  }
}

function emitExprInAs(expr) {
  return withClientCtx('_ctx', () => emitExprInAsInner(expr));
}

function emitExprInAsInner(expr) {
  // Rewrites 'client' → '_ctx.client' instead of 'ctx.client'
  if (!expr) return 'undefined';

  switch (expr.type) {
    case 'Call': {
      // Builtins and Promise.* — delegate, but keep rendering ARGUMENTS with this
      // emitter so a nested client call still binds to the as-block's client.
      if (!expr.object || (expr.object.type === 'Identifier' && expr.object.name === 'Promise')) {
        return emitCall(expr, emitExprInAs);
      }
      refuseAsyncArrayCallback(expr);
      const args = expr.args.map(a => emitOperand(a, emitExprInAs)).join(', ');
      const objStr = isPromiseChain(expr) ? emitExprInAs(expr.object) : emitOperand(expr.object, emitExprInAs);
      if (objStr.startsWith('client.') || objStr === 'client') {
        return `_ctx.${objStr}.${expr.method}(${args})`;
      }
      if (objStr.startsWith('_ctx.') || objStr.startsWith('ctx.')) {
        return `${objStr}.${expr.method}(${args})`;
      }
      if (objStr === 'assert') return `assert.${expr.method}(${args})`;
      if (objStr === 'mongo') return `mongoValidator.${expr.method}(${args})`;
      if (objStr === 'store' && storeScope) return `_iktStore(ctx).${expr.method}(${args})`;
      if (objStr === 'ws' && storeScope) return `_iktWs(ctx).${expr.method}(${args})`;
      return promiseMap(expr, `${objStr}${dotOf(expr)}${expr.method}(${args})`);
    }
    // As in emitExpr: a property read off an async call (client/mongo/...) must
    // await the call first, or it reads the pending Promise and yields
    // undefined — `state.id = client.shares.sharesCreate({...}).id` inside an
    // as-block left state.id undefined and every later call hit /undefined.
    case 'MemberAccess':
      if (isAsyncExpr(expr.object)) {
        return `(await ${emitExprInAs(expr.object)})${dotOf(expr)}${expr.property}`;
      }
      return `${rewriteClientRef(emitExprInAs(expr.object), '_ctx')}${dotOf(expr)}${expr.property}`;
    case 'IndexAccess':
      if (isAsyncExpr(expr.object)) {
        return `(await ${emitExprInAs(expr.object)})[${emitOperand(expr.index, emitExprInAs)}]`;
      }
      return `${rewriteClientRef(emitExprInAs(expr.object), '_ctx')}[${emitOperand(expr.index, emitExprInAs)}]`;
    case 'NewExpression':
      return `new ${expr.callee}(${expr.args.map(a => emitOperand(a, emitExprInAs)).join(', ')})`;
    default:
      return emitExpr(expr);
  }
}

function emitScenarioClause(clause, lines, depth, inScenario) {
  const kindLabel = clause.kind.charAt(0).toUpperCase() + clause.kind.slice(1);

  if (clause.personaName) {
    const funcName = personaNameToFunc(clause.personaName);
    lines.push(`${indent(depth)}// ${kindLabel}: persona "${clause.personaName}"`);
    lines.push(`${indent(depth)}_iktTrace.enter('persona "${escapeString(clause.personaName, 'node')}"');`);
    lines.push(`${indent(depth)}await ${funcName}(ctx, state);`);
    lines.push(`${indent(depth)}_iktTrace.exit('persona "${escapeString(clause.personaName, 'node')}"');`);
    return;
  }

  if (clause.stepName) {
    // Step reference — call the step function
    const args = clause.args.map(a => emitOperand(a)).join(', ');
    const argsStr = args ? ', ' + args : '';
    lines.push(`${indent(depth)}// ${kindLabel}: ${clause.stepName}`);
    lines.push(`${indent(depth)}_iktTrace.log('step "${escapeString(clause.stepName, 'node')}"');`);
    lines.push(`${indent(depth)}await steps['${escapeString(clause.stepName, 'node')}'](ctx, state, assert${argsStr});`);
  } else if (clause.body) {
    // Inline body
    lines.push(`${indent(depth)}// ${kindLabel}`);
    lines.push(`${indent(depth)}_iktTrace.log('${kindLabel.toLowerCase()}: inline body');`);
    if (inScenario) {
      emitStatementsScenario(clause.body, lines, depth);
    } else {
      emitStatements(clause.body, lines, depth);
    }
  }
}

// Like emitStatements but uses bare assignment (no const) for locals — they're pre-declared with let.
// Must handle If/Try recursively so nested assignments also use bare assignment.
function emitStatementsScenario(stmts, lines, depth) {
  for (const stmt of stmts) {
    emitStatementScenario(stmt, lines, depth);
  }
}

function emitStatementScenario(stmt, lines, depth) {
  switch (stmt.type) {
    case 'Assignment': {
      const target = emitExpr(stmt.target);
      const value = emitExpr(stmt.value);
      const isAsync = isAsyncExpr(stmt.value);
      // Bare assignment — variable pre-declared with let (or state access)
      lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
      break;
    }
    case 'If': {
      const cond = emitOperand(stmt.condition);
      lines.push(`${indent(depth)}if (${cond}) {`);
      emitStatementsScenario(stmt.body, lines, depth + 1);
      if (stmt.elseBody) {
        if (stmt.elseBody.length === 1 && stmt.elseBody[0].type === 'If') {
          lines.push(`${indent(depth)}} else`);
          emitStatementScenario(stmt.elseBody[0], lines, depth);
        } else {
          lines.push(`${indent(depth)}} else {`);
          emitStatementsScenario(stmt.elseBody, lines, depth + 1);
          lines.push(`${indent(depth)}}`);
        }
      } else {
        lines.push(`${indent(depth)}}`);
      }
      break;
    }
    case 'Try':
      lines.push(`${indent(depth)}try {`);
      emitStatementsScenario(stmt.body, lines, depth + 1);
      if (stmt.catchBody) {
        const catchParam = stmt.catchVar ? `(${stmt.catchVar}) ` : '';
        lines.push(`${indent(depth)}} catch ${catchParam}{`);
        emitStatementsScenario(stmt.catchBody, lines, depth + 1);
      } else {
        lines.push(`${indent(depth)}} catch (_e) {`);
        lines.push(`${indent(depth + 1)}if (_iktTrace.enabled) _iktTrace.log('catch: ' + _e.message);`);
      }
      lines.push(`${indent(depth)}}`);
      break;
    case 'AssertThrows':
      emitAssertThrows(stmt, lines, depth, emitStatementsScenario);
      break;
    case 'ForEach':
      lines.push(`${indent(depth)}for (const ${stmt.varName} of ${forEachIterable(stmt, emitExpr(stmt.iterable))}) {`);
      emitStatementsScenario(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    case 'While':
      lines.push(`${indent(depth)}while (${emitOperand(stmt.condition)}) {`);
      emitStatementsScenario(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    default:
      // ExprStatement, Comment, etc. — delegate to standard emitter
      emitStatement(stmt, lines, depth);
      break;
  }
}

function analyzeFeaturesMulti(scenarios) {
  const features = { mongo: false };

  function walkExpr(expr) {
    if (!expr) return;
    if (expr.type === 'Call' && expr.object && expr.object.type === 'Identifier' && expr.object.name === 'mongo') {
      features.mongo = true;
    }
    if (expr.type === 'Call') { if (expr.object) walkExpr(expr.object); expr.args.forEach(walkExpr); }
    if (expr.type === 'MemberAccess') walkExpr(expr.object);
    if (expr.type === 'IndexAccess') { walkExpr(expr.object); walkExpr(expr.index); }
    if (expr.type === 'NewExpression') expr.args.forEach(walkExpr);
    if (expr.type === 'Coalesce') { walkExpr(expr.left); walkExpr(expr.right); }
    if (expr.type === 'Conditional') { walkExpr(expr.test); walkExpr(expr.consequent); walkExpr(expr.alternate); }
    if (expr.type === 'Comparison') { walkExpr(expr.left); walkExpr(expr.right); }
    if (expr.type === 'BinaryOp') { walkExpr(expr.left); if (expr.right) walkExpr(expr.right); }
    if (expr.type === 'ObjectLiteral') expr.properties.forEach(p => walkExpr(p.value));
    if (expr.type === 'ArrayLiteral') expr.elements.forEach(walkExpr);
    if (expr.type === 'Spread') walkExpr(expr.argument);
  }

  function walkStmts(stmts) {
    for (const stmt of stmts) {
      if (stmt.type === 'Assignment') { walkExpr(stmt.target); walkExpr(stmt.value); }
      if (stmt.type === 'ExprStatement') walkExpr(stmt.expression);
      if (stmt.type === 'If') { walkExpr(stmt.condition); walkStmts(stmt.body); if (stmt.elseBody) walkStmts(stmt.elseBody); }
      if (stmt.type === 'Try') walkStmts(stmt.body);
      if (stmt.type === 'ForEach') { walkExpr(stmt.iterable); walkStmts(stmt.body); }
    }
  }

  for (const s of scenarios) {
    for (const c of s.clauses) {
      if (c.body) walkStmts(c.body);
      // Walk AsBlock clauses too
      if (c.type === 'AsBlock' && c.clauses) {
        for (const ac of c.clauses) {
          if (ac.body) walkStmts(ac.body);
        }
      }
    }
    if (s.after) walkStmts(s.after.body);
  }

  return features;
}

// --- Persona code generation ---

function personaNameToFunc(name) {
  return '_seedPersona_' + name.replace(/[^a-zA-Z0-9]+/g, '_').replace(/_+$/, '').toLowerCase();
}

/**
 * Convert a ref name like "main-board" to a camelCase state key like "personaMainBoard".
 */
function refToStateKey(ref) {
  const camel = ref.replace(/-([a-zA-Z])/g, (_, c) => c.toUpperCase());
  return 'persona' + camel.charAt(0).toUpperCase() + camel.slice(1);
}

// Persona items are made by the host's `ctx.persona.create(fields)` when it
// has one — fields { type, title, description, tags, parentId, position,
// fields: the item's `with { … }` } or, for a link, { type: 'link', title,
// parentId, linkedItemId } — returning the new item's id (or an object
// carrying it);
// `ctx.persona.root()` gives the top-level parent (default null). Without a
// host they are made through client.items (itemsGetRoot / itemsCreate), as
// personas always were.
function emitPersonaHelpers(lines) {
  lines.push('async function _iktPersonaRoot(ctx) {');
  lines.push('  const host = ctx.persona;');
  lines.push('  if (host && host.create) return host.root ? await host.root() : null;');
  lines.push('  const root = await ctx.client.items.itemsGetRoot();');
  lines.push('  return root.id;');
  lines.push('}');
  lines.push('');
  lines.push('async function _iktPersonaCreate(ctx, fields) {');
  lines.push('  const host = ctx.persona;');
  lines.push('  let res;');
  lines.push('  if (host && host.create) {');
  lines.push('    res = await host.create(fields);');
  lines.push('  } else {');
  lines.push('    const { tags, fields: extra, ...core } = fields;');
  lines.push('    const item = { ...(extra || {}), ...core };');
  lines.push("    if (tags && tags.length) item.description = tags.map(t => '@' + t).join(' ');");
  lines.push('    if (!item.description) delete item.description;');
  lines.push('    res = await ctx.client.items.itemsCreate(item);');
  lines.push('  }');
  lines.push("  return res && typeof res === 'object' ? (res.id || (res.item && res.item.id)) : res;");
  lines.push('}');
  lines.push('');
}

// The helpers and one seed function per persona, at module level.
function emitPersonaFunctions(ast, lines) {
  const personaDecls = ast.personaDecls || [];
  if (personaDecls.length === 0) return;
  emitPersonaHelpers(lines);
  for (const persona of personaDecls) {
    emitPersonaSeedFunction(persona, lines, 0);
    lines.push('');
  }
}

function emitPersonaSeedFunction(persona, lines, depth) {
  const funcName = personaNameToFunc(persona.name);
  lines.push(`${indent(depth)}/**`);
  lines.push(`${indent(depth)} * Seed persona: ${persona.name}`);
  lines.push(`${indent(depth)} * Auto-generated from persona declaration.`);
  lines.push(`${indent(depth)} */`);
  lines.push(`${indent(depth)}async function ${funcName}(ctx, state) {`);
  lines.push(`${indent(depth + 1)}const _rootId = await _iktPersonaRoot(ctx);`);
  lines.push(`${indent(depth + 1)}const _refs = {};`);
  lines.push('');

  // Emit item creation for each top-level item
  let counter = { n: 0 };
  for (let i = 0; i < persona.items.length; i++) {
    emitPersonaItemCreate(persona.items[i], '_rootId', i, lines, depth + 1, counter);
    lines.push('');
  }

  // Emit link creation
  for (const link of persona.links) {
    lines.push(`${indent(depth + 1)}// link "${escapeString(link.title, 'node')}" from ${link.fromRef} to ${link.toRef}`);
    lines.push(`${indent(depth + 1)}await _iktPersonaCreate(ctx, {`);
    lines.push(`${indent(depth + 2)}title: '${escapeString(link.title, 'node')}',`);
    lines.push(`${indent(depth + 2)}type: 'link',`);
    lines.push(`${indent(depth + 2)}parentId: _refs['${escapeString(link.fromRef, 'node')}'],`);
    lines.push(`${indent(depth + 2)}linkedItemId: _refs['${escapeString(link.toRef, 'node')}'],`);
    lines.push(`${indent(depth + 1)}});`);
    lines.push('');
  }

  // Expose each ref as state.persona<RefName> for easy access in IKT
  const allRefs = collectRefs(persona.items);
  for (const ref of allRefs) {
    const stateKey = refToStateKey(ref);
    lines.push(`${indent(depth + 1)}state.${stateKey} = _refs['${escapeString(ref, 'node')}'];`);
  }

  lines.push(`${indent(depth)}}`);
}

/**
 * Collect all ref names from a persona item tree.
 */
function collectRefs(items) {
  const refs = [];
  function walk(itemList) {
    for (const item of itemList) {
      if (item.ref) refs.push(item.ref);
      if (item.children) walk(item.children);
    }
  }
  walk(items);
  return refs;
}

function emitPersonaItemCreate(item, parentExpr, position, lines, depth, counter) {
  const varName = `_p${counter.n++}`;

  lines.push(`${indent(depth)}// ${item.itemType} "${escapeString(item.title, 'node')}"`);
  lines.push(`${indent(depth)}const ${varName}Id = await _iktPersonaCreate(ctx, {`);
  lines.push(`${indent(depth + 1)}title: '${escapeString(item.title, 'node')}',`);
  lines.push(`${indent(depth + 1)}type: '${item.itemType}',`);
  lines.push(`${indent(depth + 1)}parentId: ${parentExpr},`);
  lines.push(`${indent(depth + 1)}position: ${position},`);
  if (item.description) {
    lines.push(`${indent(depth + 1)}description: '${escapeString(item.description, 'node')}',`);
  }
  if (item.tags.length > 0) {
    lines.push(`${indent(depth + 1)}tags: [${item.tags.map(t => `'${escapeString(t, 'node')}'`).join(', ')}],`);
  }
  if (item.fields) {
    lines.push(`${indent(depth + 1)}fields: ${emitExpr(item.fields)},`);
  }
  lines.push(`${indent(depth)}});`);

  if (item.ref) {
    lines.push(`${indent(depth)}_refs['${escapeString(item.ref, 'node')}'] = ${varName}Id;`);
  }

  // Recurse into children
  for (let i = 0; i < item.children.length; i++) {
    emitPersonaItemCreate(item.children[i], `${varName}Id`, i, lines, depth, counter);
  }
}

// --- Functional test scenario generation ---

/**
 * Detect if all scenarios in an AST are tagged @ui.
 */
function isUIScenarioFile(scenarios) {
  return scenarios.length > 0 && scenarios.every(s => s.tags && s.tags.includes('ui'));
}

// Platform tags a UI scenario may carry, in canonical priority order. The order
// matters: the FIRST matching tag is the primary platform (preserves the historic
// `@ios` precedence over `@desktop` byte-for-byte for existing files).
const PLATFORM_TAGS = ['ios', 'android', 'desktop'];

/**
 * Platform tags of a scenario, in canonical order. Empty array = plain web @ui.
 */
function scenarioPlatforms(scenario) {
  if (!scenario || !scenario.tags) return [];
  return PLATFORM_TAGS.filter((t) => scenario.tags.includes(t));
}

/**
 * Platform tags of the first UI scenario in an AST (the one the functional-test
 * runner executes). Returns [] for non-UI files or files with no platform tags.
 * Used by compileScenario to decide which per-platform variants to emit.
 */
function getUIScenarioPlatforms(ast) {
  const scenarios = (ast && ast.scenarios) || [];
  if (!isUIScenarioFile(scenarios)) return [];
  return scenarioPlatforms(scenarios[0]);
}

/**
 * Emit a functional test scenario file — produces `module.exports = { name, type, [platform], async run({ browser, remote, output, config }) { ... } }`.
 * Functional test scenarios use browser/remote/output directly (no ctx.client wrapper).
 */
function emitUIScenarioFile(ast, options = {}) {
  const scenarios = ast.scenarios || [];
  if (scenarios.length === 0) return '';

  const lines = [];
  lines.push('/**');
  lines.push(' * IKT Functional Test Scenario');
  lines.push(' * Auto-generated by IKT compiler — do not edit manually.');
  lines.push(' */');
  lines.push('');

  // Trace preamble — always compiled in, only activates when IKT_TRACE=1
  lines.push('const _iktTrace = {');
  lines.push("  enabled: process.env.IKT_TRACE === '1',");
  lines.push('  depth: 0,');
  lines.push("  log(msg) { if (this.enabled) console.log('  '.repeat(this.depth) + '[IKT TRACE] ' + msg); },");
  lines.push("  enter(name) { this.log('\\u2192 ' + name); this.depth++; },");
  lines.push("  exit(name) { this.depth--; this.log('\\u2190 ' + name); },");
  lines.push('};');
  lines.push('');

  // Detect assert usage in any scenario and add require if needed
  const code = JSON.stringify(ast);
  if (code.includes('"assert"') || code.includes('"assert.')) {
    for (const line of assertPreambleLines({ shape: usesShapeAssert(ast) })) lines.push(line);
    lines.push('');
  }

  // Emit profile declarations as a PROFILES constant
  const profileDecls = ast.profileDecls || [];
  if (profileDecls.length > 0) {
    lines.push('const PROFILES = {');
    for (const p of profileDecls) {
      lines.push(`${indent(1)}'${escapeString(p.name, 'node')}': { driver: '${escapeString(p.driver, 'node')}', viewport: { width: ${p.viewport.width}, height: ${p.viewport.height} } },`);
    }
    lines.push('};');
    lines.push('');
  }

  // The functional-test runner loads ONE scenario per file (module.exports is a
  // single object), so only the first @ui/@ios/@desktop scenario is compiled.
  //
  // ⚠️ THIS THROWS, it does not warn. It warned until 2026-09-02 and still exited
  // 0, so the compile "succeeded" while discarding a test the author had written:
  // the file generates, the runner reports every scenario it knows about as
  // passing, and the missing one is visible only as a count nobody is checking.
  // A consumer hit exactly that — two scenarios authored, one silently never run,
  // noticed only because the run said "2 scenarios" where three were expected.
  // A warning on stdout also loses to any filtered invocation: the report there
  // was grepped for "error", which "WARNING" does not contain.
  //
  // Dropping a written test is a build failure, so it fails the build. The fix is
  // one line of authoring — put each UI scenario in its own .ikt file — and no
  // consumer had a multi-scenario UI file when this changed, so nothing broke.
  // `_variantPass` legitimately re-emits one scenario per platform and is exempt.
  if (scenarios.length > 1 && !options._variantPass) {
    const dropped = scenarios.slice(1).map((s) => `"${s.name}"`).join(', ');
    const err = new Error(
      `a UI/@ios/@android/@desktop .ikt file declares ${scenarios.length} scenarios, but the ` +
      `functional-test runner loads ONE per file (module.exports is a single object).\n` +
      `  Would compile: "${scenarios[0].name}"\n` +
      `  Would DROP (never runs): ${dropped}\n` +
      `  → Move each scenario into its own .ikt file.`
    );
    err.iktCode = 'MULTI_SCENARIO_UI_FILE';
    throw err;
  }
  const scenario = scenarios[0];
  uiDriverScope = true;
  uiNativeUsed = false;
  try {
    emitUIScenario(scenario, lines, 0, profileDecls, options.platform || null);
  } finally {
    uiDriverScope = false;
  }
  if (uiNativeUsed) {
    lines.push('');
    emitScreenHelper(lines);
  }

  return lines.join('\n');
}

function emitUIScenario(scenario, lines, depth, profileDecls = [], targetPlatform = null) {
  const name = escapeString(scenario.name, 'node');
  const platforms = scenarioPlatforms(scenario);
  // Platform-tagged scenarios drive a native app via remote-control + screenshots
  // (type 'integration'); web scenarios run in-browser via Playwright (type 'ui').
  // A scenario tagged with several platforms (e.g. @ios @android) compiles once
  // per platform; `targetPlatform` selects which variant this emission is for
  // (default: the first tag in canonical order — the "primary" variant).
  const isIntegration = platforms.length > 0;
  const platform = targetPlatform || (platforms.length > 0 ? platforms[0] : null);

  lines.push(`${indent(depth)}module.exports = {`);
  lines.push(`${indent(depth + 1)}name: '${name}',`);
  lines.push(`${indent(depth + 1)}type: '${isIntegration ? 'integration' : 'ui'}',`);
  if (platform) {
    lines.push(`${indent(depth + 1)}platform: '${platform}',`);
  }
  if (profileDecls.length > 0) {
    lines.push(`${indent(depth + 1)}profiles: PROFILES,`);
  }
  lines.push('');
  // `treeUtil` = shared read-subtree helpers (functional-tests/lib/tree-utils.js):
  // treeUtil.findByTitle / treeUtil.countByTitle / treeUtil.titles — use
  // instead of hand-rolled child-search loops. (Named treeUtil, not tree,
  // because scenarios commonly declare a LOCAL `tree` for the probe result.)
  lines.push(`${indent(depth + 1)}async run({ browser, remote, http, output, config, treeUtil }) {`);

  // Collect local variable names for let declarations
  const locals = collectScenarioLocals(scenario);
  if (locals.length > 0) {
    lines.push(`${indent(depth + 2)}let ${locals.join(', ')};`);
    lines.push('');
  }

  // Separate after block from main clauses
  const mainClauses = scenario.clauses;
  const afterBlock = scenario.after;

  // If there's an after block, wrap the main body in try/finally.
  // The pre-declared locals are visible to a callback's body (scopeStack).
  withScope(locals, () => {
    if (afterBlock) {
      lines.push(`${indent(depth + 2)}try {`);
      for (const clause of mainClauses) {
        emitUIClause(clause, lines, depth + 3);
      }
      lines.push(`${indent(depth + 2)}} finally {`);
      emitUIStatements(afterBlock.body, lines, depth + 3);
      lines.push(`${indent(depth + 2)}}`);
    } else {
      for (const clause of mainClauses) {
        emitUIClause(clause, lines, depth + 2);
      }
    }
  });

  lines.push(`${indent(depth + 1)}},`);
  lines.push(`${indent(depth)}};`);
  lines.push('');
}

function emitUIClause(clause, lines, depth) {
  const kindLabel = clause.kind.charAt(0).toUpperCase() + clause.kind.slice(1);

  if (clause.body) {
    lines.push(`${indent(depth)}// ${kindLabel}`);
    emitUIStatements(clause.body, lines, depth);
    lines.push('');
  }
}

function emitUIStatements(stmts, lines, depth) {
  for (const stmt of stmts) {
    emitUIStatement(stmt, lines, depth);
  }
}

function emitUIStatement(stmt, lines, depth) {
  switch (stmt.type) {
    case 'UseProfile': {
      const profileExpr = emitExpr(stmt.profileExpr);
      lines.push(`${indent(depth)}await browser.applyProfile(PROFILES[${profileExpr}]);`);
      break;
    }
    case 'Assignment': {
      noteLocalArrow(stmt);
      const target = emitExpr(stmt.target);
      const value = emitExpr(stmt.value);
      const isAsync = isAsyncExpr(stmt.value, true);
      // All locals are pre-declared with let — bare assignment
      lines.push(`${indent(depth)}${target} = ${isAsync ? 'await ' : ''}${value};`);
      break;
    }
    case 'ExprStatement': {
      const expr = emitExpr(stmt.expression);
      const isAsync = isAsyncExpr(stmt.expression, true);
      lines.push(`${indent(depth)}${isAsync ? 'await ' : ''}${expr};`);
      break;
    }
    case 'If': {
      // A bare async call as the condition (`if screen.findText("Keep Both")`,
      // `if browser.isOffline()`) is awaited: un-awaited, its Promise was always truthy.
      const cond = emitOperand(stmt.condition);
      lines.push(`${indent(depth)}if (${cond}) {`);
      emitUIStatements(stmt.body, lines, depth + 1);
      if (stmt.elseBody) {
        lines.push(`${indent(depth)}} else {`);
        emitUIStatements(stmt.elseBody, lines, depth + 1);
        lines.push(`${indent(depth)}}`);
      } else {
        lines.push(`${indent(depth)}}`);
      }
      break;
    }
    case 'Try':
      lines.push(`${indent(depth)}try {`);
      emitUIStatements(stmt.body, lines, depth + 1);
      if (stmt.catchBody) {
        const catchParam = stmt.catchVar ? `(${stmt.catchVar}) ` : '';
        lines.push(`${indent(depth)}} catch ${catchParam}{`);
        emitUIStatements(stmt.catchBody, lines, depth + 1);
      } else {
        lines.push(`${indent(depth)}} catch (_e) {`);
        lines.push(`${indent(depth + 1)}if (_iktTrace.enabled) _iktTrace.log('catch: ' + _e.message);`);
      }
      lines.push(`${indent(depth)}}`);
      break;
    case 'AssertThrows':
      emitAssertThrows(stmt, lines, depth, emitUIStatements);
      break;
    case 'ForEach':
      lines.push(`${indent(depth)}for (const ${stmt.varName} of ${forEachIterable(stmt, emitExpr(stmt.iterable))}) {`);
      emitUIStatements(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    // An async call in the condition is awaited in place (a poll: `while (read().x == 0)`).
    case 'While':
      lines.push(`${indent(depth)}while (${emitOperand(stmt.condition)}) {`);
      emitUIStatements(stmt.body, lines, depth + 1);
      lines.push(`${indent(depth)}}`);
      break;
    case 'Comment':
      lines.push(`${indent(depth)}${formatComment(stmt.text, 'node')}`);
      break;
    // A statement this emitter has no case for used to vanish from the generated
    // scenario without a word (a `while` poll did, and the test then asserted on a
    // stale read). Refuse it instead.
    default:
      throw new Error(`IKT: a UI scenario cannot contain a '${stmt.type}' statement (no emitter for it)`);
  }
}

// --- Unit test generation (IKT `unit` → jest) ---
//
// A `unit "name" { require ...; test "..." { ... } }` compiles to a jest test
// module: the requires become CommonJS requires at the top, each unit → a
// `describe`, each `test` → an async `test(...)`. Statement/expression emission
// (assignments, calls, assert.*, if/try/each) reuses the same emitters as suites
// and scenarios, so the DSL surface is identical — only the wrapper differs.
// Every binding a unit file introduces at module scope, mapped to the module it
// came from. A name bound to two different modules cannot be emitted as CommonJS
// consts — report it instead of emitting code that will not parse.
function collectRequireConflicts(units, rewrite) {
  const owner = new Map();   // binding name → module path it was first bound to
  const conflicts = [];
  const note = (name, modPath) => {
    if (!name) return;
    const prev = owner.get(name);
    if (prev === undefined) { owner.set(name, modPath); return; }
    if (prev !== modPath) {
      conflicts.push(`'${name}' is imported from both '${prev}' and '${modPath}'`);
    }
  };
  for (const unit of units) {
    for (const mock of (unit.mocks || [])) note(mock.binding, rewrite(mock.path));
    for (const req of (unit.requires || [])) {
      const p = rewrite(req.path);
      if (req.names) req.names.forEach(n => note(n, p));
      else note(req.binding, p);
    }
  }
  return conflicts;
}

// Set while a unit file is generated: 'jest' | 'shared' (see emitCall's patch/skip).
let unitRuntime = null;

const UNIT_HOOKS = [
  ['beforeAll', 'beforeAll'], ['beforeEach', 'beforeEach'],
  ['afterEach', 'afterEach'], ['afterAll', 'afterAll'],
];

function unitHooksOf(unit) {
  return unit.hooks || { beforeAll: [], beforeEach: [], afterEach: [], afterAll: [] };
}

function unitHasHooks(unit) {
  const h = unitHooksOf(unit);
  return UNIT_HOOKS.some(([k]) => h[k].length > 0);
}

/** A unit's builtin calls to `name` that the unit does not shadow itself. */
function unitCallsBuiltin(unit, name) {
  const own = new Set((unit.helpers || []).map(h => h.name));
  for (const req of (unit.requires || [])) (req.names || [req.binding]).forEach(n => own.add(n));
  for (const m of (unit.mocks || [])) if (m.binding) own.add(m.binding);
  if (own.has(name)) return false;
  let found = false;
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'Call' && !node.object && node.method === name) { found = true; return; }
    for (const k of Object.keys(node)) walk(node[k]);
  };
  walk(unit);
  return found;
}

/** `state` for a unit with hooks (or a `state` member): what a hook hands the tests. */
function unitNeedsState(unit) {
  return unitHasHooks(unit) || (unit.stateVars || []).length > 0;
}

function emitHookBody(block, lines, depth) {
  const body = (block && block.body) || [];
  const emitCtx = { tryLocals: collectTryLocals(body), reassigned: collectReassigned(body), declared: new Set(), awaitBareCalls: true };
  emitStatements(body, lines, depth, emitCtx);
}

function generateUnit(ast, options = {}) {
  unitRuntime = options.runtime === 'shared' ? 'shared' : 'jest';
  try { return generateUnitFile(ast, options); } finally { unitRuntime = null; }
}

function generateUnitFile(ast, options = {}) {
  asyncLocalArrows = new Set();
  const units = ast.units || [];
  if (units.length === 0) return '';
  storeScope = false;   // a unit has no ctx: `store` there is an ordinary name

  // runtime 'shared': instead of a jest module, emit suites registered on the
  // shared IKT node runtime (suite/test/assert from ikt-tools/runtime/node)
  // — for unit tiers that run WITHOUT jest (e.g. testing real TypeScript
  // modules via Node's native type stripping, where jest's CJS loader can't
  // follow). Pairs with importStyle 'esm': requires become dynamic import()s
  // inside the suite callback, so .ts ESM modules load natively.
  if (options.runtime === 'shared') return generateUnitShared(units, options);

  const lines = [];
  lines.push('/**');
  lines.push(` * IKT Unit Tests — ${units.map(u => u.name).join(', ')}`);
  lines.push(' * Auto-generated by the IKT compiler (unit → jest) — do not edit manually.');
  lines.push(` * ${options.editHint || 'Edit the .ikt source and recompile.'}`);
  lines.push(' */');
  lines.push('');
  for (const line of assertPreambleLines({ shape: usesShapeAssert(units) })) lines.push(line);

  // The `from` path is authored relative to the .ikt SOURCE file (the natural
  // mental model). The generated test lands in a different directory, so the
  // orchestrator passes `options.rewriteRequirePath` to translate each path to be
  // relative to the OUTPUT location. Absent (e.g. a bare compileUnit for a sanity
  // check), paths are emitted verbatim.
  const rewrite = typeof options.rewriteRequirePath === 'function'
    ? options.rewriteRequirePath
    : (p) => p;

  // `mock` declarations FIRST. jest.mock() is normally hoisted above requires by
  // babel-jest, but the generated tree is plain CommonJS that may run with no
  // transform at all — so emit the jest.mock() calls ahead of every require and
  // the ordering is correct either way, hoisting or not.
  const mockedSeen = new Set();
  let anyMocks = false;
  for (const unit of units) {
    for (const mock of (unit.mocks || [])) {
      const resolvedPath = rewrite(mock.path);
      if (mockedSeen.has(resolvedPath)) continue;
      mockedSeen.add(resolvedPath);
      anyMocks = true;
      const modPath = `'${escapeString(resolvedPath, 'node')}'`;
      if (!mock.members.length) {
        lines.push(`jest.mock(${modPath});`);
        continue;
      }
      lines.push(`jest.mock(${modPath}, () => ({`);
      for (const m of mock.members) {
        const val = m.mode === 'resolves'
          ? `jest.fn().mockResolvedValue(${emitExpr(m.value)})`
          : m.mode === 'returns'
            ? `jest.fn().mockReturnValue(${emitExpr(m.value)})`
            : 'jest.fn()';
        lines.push(`${indent(1)}${m.name}: ${val},`);
      }
      lines.push('}));');
    }
  }
  if (anyMocks) lines.push('');

  // Collect + dedupe requires across every unit in the file. A `mock` with a
  // binding also requires its module — after jest.mock, so the binding IS the
  // double and the test can program/inspect it.
  //
  // Requires are hoisted to ONE module scope, so two units importing the same
  // NAME from different paths would emit two `const { x } = …` declarations and
  // produce invalid JS. Caught here with a clear message; previously it reached
  // the test runner as an opaque "Identifier 'x' has already been declared".
  const conflicts = collectRequireConflicts(units, rewrite);
  if (conflicts.length) {
    throw new Error(
      'Conflicting unit imports in one file — '
      + conflicts.join('; ')
      + ". Give one of them a different name (use the whole-module form, e.g. `require m from \"path\"`, then call `m.name()`), or split the units into separate files.",
    );
  }

  // Dedupe by individual BINDING NAME, not by the whole require statement.
  // Two units in one file commonly import overlapping-but-unequal name sets
  // from the same module — `{ a }` in one and `{ a, b }` in the next. Keying on
  // the name list made those two distinct requires, so both were emitted and
  // `a` was declared twice: invalid JS, surfacing as an opaque
  // "Identifier 'a' has already been declared" from the runner.
  //
  // Names are unambiguous by this point: collectRequireConflicts above has
  // already rejected the same name bound to two different modules, so a name
  // already declared refers to the same binding and can simply be skipped.
  const declared = new Set();
  for (const unit of units) {
    for (const mock of (unit.mocks || [])) {
      if (!mock.binding || declared.has(mock.binding)) continue;
      declared.add(mock.binding);
      const resolvedPath = rewrite(mock.path);
      lines.push(`const ${mock.binding} = require('${escapeString(resolvedPath, 'node')}');`);
    }
    for (const req of (unit.requires || [])) {
      const resolvedPath = rewrite(req.path);
      const modPath = `'${escapeString(resolvedPath, 'node')}'`;
      if (req.names) {
        const fresh = req.names.filter(n => !declared.has(n));
        if (fresh.length === 0) continue;
        fresh.forEach(n => declared.add(n));
        lines.push(`const { ${fresh.join(', ')} } = require(${modPath});`);
      } else {
        if (declared.has(req.binding)) continue;
        declared.add(req.binding);
        lines.push(`const ${req.binding} = require(${modPath});`);
      }
    }
  }
  lines.push(...unitOutputPrelude(units, declared));
  lines.push('');

  // Mocks accumulate calls across tests; reset between them so each test's
  // call-count/called-with assertions describe only its own behaviour.
  if (anyMocks) {
    lines.push('beforeEach(() => { jest.clearAllMocks(); });');
    lines.push('');
  }

  for (const unit of units) {
    // `declared` = every require/mock binding in the file (one module scope).
    withUserCallables(unitCallables(declared, unit), unit, () => {
      lines.push(`describe(${JSON.stringify(unit.name)}, () => {`);
      if (unitNeedsState(unit)) lines.push(`${indent(1)}const state = {};`);
      emitUnitHelpers(unit, lines, 1);
      // jest's own hooks: afterEach/afterAll run however the test ended.
      const hooks = unitHooksOf(unit);
      for (const [key, jestName] of UNIT_HOOKS) {
        for (const block of hooks[key]) {
          lines.push(`${indent(1)}${jestName}(async () => {`);
          emitHookBody(block, lines, 2);
          lines.push(`${indent(1)}});`);
        }
      }
      for (const t of (unit.tests || [])) {
        // jest's test() has nowhere to carry a test's ids: they go in a comment,
        // for a reader (ikt coverage reads the .ikt source, not this file).
        if ((t.actionIds || []).length) lines.push(`${indent(1)}// covers: ${t.actionIds.join(', ')}`);
        lines.push(`${indent(1)}test(${JSON.stringify(t.name)}, async () => {`);
        const tryLocals = collectTryLocals(t.body);
        const reassigned = collectReassigned(t.body);
        // Unit bodies: await every bare call (see emitAssignment) — the
        // functions under test may be async and await-on-sync is a no-op.
        const emitCtx = { tryLocals, reassigned, declared: new Set(), awaitBareCalls: true };
        emitStatements(t.body, lines, 2, emitCtx);
        lines.push(`${indent(1)}});`);
      }
      lines.push(closeSuite(unit.tags));
      lines.push('');
    });
  }

  return lines.join('\n');
}

// Unit suites → shared-runtime registration modules (no jest). Each unit becomes
// a suite() on ikt-tools/runtime/node; requires become dynamic import()s
// inside the suite callback when options.importStyle === 'esm' (Node's native
// TS type stripping works there), plain require()s otherwise. The host runner
// requires this module (suites self-register) and calls fw.run(ctx).
/**
 * `output.addLog(...)` in a unit test, as in a scenario, where the harness provides
 * `output`. A unit has no harness: it writes to the runner's console. Emitted only when
 * a unit names `output` and requires nothing by that name, so other units' generated
 * code is unchanged.
 */
function unitOutputPrelude(units, declared) {
  if (declared.has('output')) return [];
  const names = JSON.stringify(units);
  if (!names.includes('{"type":"Identifier","name":"output"}')) return [];
  return ['// output.addLog in a unit: there is no harness log, so the console is it.', 'const output = { addLog: (...parts) => console.log(...parts) };'];
}

function generateUnitShared(units, options = {}) {
  const rewrite = typeof options.rewriteRequirePath === 'function'
    ? options.rewriteRequirePath
    : (p) => p;
  const esm = options.importStyle === 'esm';

  const lines = [];
  lines.push('/**');
  lines.push(` * IKT Unit Tests — ${units.map(u => u.name).join(', ')}`);
  lines.push(' * Auto-generated by the IKT compiler (unit → shared runtime) — do not edit manually.');
  lines.push(` * ${options.editHint || 'Edit the .ikt source and recompile.'}`);
  lines.push(' */');
  // Each unit with hooks, or calling patch(), runs its tests in scopes the
  // runtime opens and closes (unitScope / runEach); skip() is the runtime's.
  const scoped = (u) => unitHasHooks(u) || unitCallsBuiltin(u, 'patch');
  const runtimeNames = ['suite'];
  if (units.some(u => unitCallsBuiltin(u, 'patch'))) runtimeNames.push('patch: _iktPatch');
  if (units.some(u => unitCallsBuiltin(u, 'skip'))) runtimeNames.push('skip: _iktSkip');
  if (units.some(scoped)) runtimeNames.push('unitScope: _iktUnitScope', 'runEach: _iktRunEach');
  lines.push(`const { ${runtimeNames.join(', ')} } = require('ikt-tools/runtime/node');`);
  if (esm) {
    lines.push("const { pathToFileURL } = require('url');");
    lines.push("const path = require('path');");
    lines.push('const _mod = (p) => import(pathToFileURL(path.resolve(__dirname, p)).href);');
  }
  lines.push('');

  for (const unit of units) {
      if (unit.tags && unit.tags.length > 0) {
        lines.push(`// Tags: ${unit.tags.map(t => '@' + t).join(' ')}`);
      }
    lines.push(`suite(${JSON.stringify(unit.name)}, [], {}, async (ctx, { test, before, after, assert }) => {`);
    for (const req of (unit.requires || [])) {
      const rewritten = rewrite(req.path);
      const modPath = `'${escapeString(rewritten, 'node')}'`;
      const binding = req.names ? `{ ${req.names.join(', ')} }` : req.binding;
      /**
       * `importStyle: 'esm'` exists for ONE reason: Node strips types from `.ts`
       * only through an import, not a require. A `.json` has no types to strip,
       * and importing one needs an `with { type: 'json' }` attribute the ESM
       * loader refuses to do without — so a shared table imported this way fails
       * at REGISTRATION with "needs an import attribute", taking the whole suite
       * with it and reporting nothing about the code under test.
       *
       * These generated modules are CommonJS regardless (they `require` the
       * runtime), so a JSON dependency simply takes the require path. It also
       * lands as the parsed object rather than a namespace whose data hides
       * under `.default`, which is what the .ikt author wrote and expects.
       *
       * This matters more than it looks: pinning a mobile constant against the
       * shared table it must agree with is the highest-value shape in this tier,
       * and every one of those suites names a .json.
       */
      const isJson = /\.json$/i.test(rewritten);
      const useRequire = !esm || isJson;
      lines.push(`${indent(1)}const ${binding} = ${useRequire ? `require(${modPath})` : `await _mod(${modPath})`};`);
    }
    const required = new Set((unit.requires || []).flatMap(req => req.names || [req.binding]));
    for (const line of unitOutputPrelude([unit], required)) lines.push(`${indent(1)}${line}`);
    // Requires are scoped to this suite's callback here, so only this unit's
    // own declarations shadow builtins.
    withUserCallables(unitCallables([], unit), unit, () => {
      if (unitNeedsState(unit)) lines.push(`${indent(1)}const state = {};`);
      emitUnitHelpers(unit, lines, 1);
      const isScoped = scoped(unit);
      const hooks = unitHooksOf(unit);
      if (isScoped) {
        // The unit's scope opens in its FIRST before hook and closes in its
        // LAST after hook, which the runtime runs whatever failed before it.
        lines.push(`${indent(1)}const _iktScope = _iktUnitScope();`);
        lines.push(`${indent(1)}before(async () => { _iktScope.open(); });`);
        for (const block of hooks.beforeAll) {
          lines.push(`${indent(1)}before(async () => {`);
          emitHookBody(block, lines, 2);
          lines.push(`${indent(1)}});`);
        }
        lines.push(`${indent(1)}const _iktEach = { before: [], after: [] };`);
        for (const [key, list] of [['beforeEach', 'before'], ['afterEach', 'after']]) {
          for (const block of hooks[key]) {
            lines.push(`${indent(1)}_iktEach.${list}.push(async () => {`);
            emitHookBody(block, lines, 2);
            lines.push(`${indent(1)}});`);
          }
        }
      }
      for (const t of (unit.tests || [])) {
        lines.push(`${indent(1)}test(${JSON.stringify(t.name)}, [${(t.actionIds || []).map((id) => `'${id}'`).join(', ')}], async (ctx, assert) => {`);
        const tryLocals = collectTryLocals(t.body);
        const reassigned = collectReassigned(t.body);
        // Unit bodies: await every bare call (see emitAssignment) — the
        // functions under test may be async and await-on-sync is a no-op.
        const emitCtx = { tryLocals, reassigned, declared: new Set(), awaitBareCalls: true };
        if (isScoped) {
          lines.push(`${indent(2)}await _iktRunEach(_iktEach, async () => {`);
          emitStatements(t.body, lines, 3, emitCtx);
          lines.push(`${indent(2)}});`);
        } else {
          emitStatements(t.body, lines, 2, emitCtx);
        }
        lines.push(`${indent(1)}});`);
      }
      if (isScoped) {
        for (const block of hooks.afterAll) {
          lines.push(`${indent(1)}after(async () => {`);
          emitHookBody(block, lines, 2);
          lines.push(`${indent(1)}});`);
        }
        lines.push(`${indent(1)}after(async () => { await _iktScope.close(); });`);
      }
    });
    lines.push(closeSuite(unit.tags));
    lines.push('');
  }

  return lines.join('\n');
}

module.exports = { generate, generateSteps, generateScenario, generateUnit, stepNameToFunc, getUIScenarioPlatforms };
