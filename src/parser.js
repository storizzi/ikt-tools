'use strict';

const { T, KEYWORDS } = require('./tokenizer');
const AST = require('./types');

// Property names after a dot, and object-literal keys, may legitimately be
// reserved keywords — entities have fields named 'profile', 'state', 'type',
// 'for', etc. A keyword token's `type` equals the keyword string (see
// tokenizer), so membership in KEYWORDS identifies a keyword-typed token.
function isKeywordType(type) {
  return KEYWORDS.has(type) || type === T.AND_KW;
}

class ParseError extends Error {
  constructor(message, token) {
    super(message);
    this.token = token;
    this.line = token ? token.line : 0;
    this.column = token ? token.column : 0;
  }
}

function parse(tokens) {
  let pos = 0;
  const errors = [];

  // --- Helpers ---

  function current() {
    return tokens[pos] || { type: T.EOF, value: '', line: 0, column: 0 };
  }

  function peek() {
    return current().type;
  }

  function peekValue() {
    return current().value;
  }

  // Whether the last dot consumed was `?.` — read when its member or call node is built.
  let optionalDot = false;
  function advance() {
    const tok = current();
    if (tok && tok.type === T.DOT) optionalDot = !!tok.optional;
    pos++;
    return tok;
  }

  function expect(type, message) {
    if (peek() !== type) {
      const tok = current();
      error(message || `Expected '${type}' but got '${tok.type}' (${tok.value})`, tok);
      return tok;
    }
    return advance();
  }

  function match(type) {
    if (peek() === type) {
      return advance();
    }
    return null;
  }

  // Accept an identifier OR any reserved keyword as a property name (e.g.
  // `obj.profile`, `obj.type`, or `{ profile: ... }`). Falls back to the
  // standard IDENT error when the token is neither.
  function consumePropertyName(message) {
    if (peek() === T.IDENT || isKeywordType(peek())) {
      return advance().value;
    }
    return expect(T.IDENT, message).value;
  }

  function error(msg, token) {
    const tok = token || current();
    errors.push(new ParseError(`${msg} at line ${tok.line}, column ${tok.column}`, tok));
  }

  function skipNewlines() {
    while (peek() === T.NEWLINE || peek() === T.COMMENT) {
      if (peek() === T.COMMENT) {
        advance(); // skip standalone comments between constructs
      } else {
        advance();
      }
    }
  }

  function synchronize() {
    while (peek() !== T.EOF) {
      if (peek() === T.RBRACE) { advance(); return; }
      if (peek() === 'suite' || peek() === 'unit' || peek() === 'require' || peek() === 'test' || peek() === 'before' || peek() === 'after' ||
          peek() === 'step' || peek() === 'scenario' || peek() === 'given' || peek() === 'when' || peek() === 'then' ||
          peek() === T.AND_KW || peek() === 'expect' || peek() === 'should' || peek() === 'background' ||
          peek() === 'as' || peek() === 'stub' || peek() === 'each' || peek() === 'for' || peek() === 'persona' || peek() === 'profile' || peek() === 'use' ||
          peek() === 'import' || peek() === 'run' ||
          peek() === 'testplan' || peek() === 'area' || peek() === 'testcase' || peek() === 'cohort' ||
          peek() === 'provision' || peek() === 'deploy' || peek() === 'teardown') return;
      advance();
    }
  }

  // --- Top-level ---

  // --- Tag parsing ---

  function parseTags() {
    const tags = [];
    while (peek() === T.TAG) {
      tags.push(advance().value);
      skipNewlines();
    }
    return tags;
  }

  function parseDocument() {
    const suites = [];
    const stepDefs = [];
    const scenarios = [];
    const personaDecls = [];
    const profileDecls = [];
    const imports = [];
    const testPlans = [];
    const units = [];      // jest-kind unit suites (kind 'node')
    const unitSuites = []; // native-kind unit suites (kind 'native' → XCTest/JUnit)
    let background = null;
    skipNewlines();
    let lastPos = -1;
    while (peek() !== T.EOF) {
      // Stall detection: synchronize() returns without consuming when it lands
      // on a stop-keyword the top-level dispatch can't handle (e.g. a stray
      // `test`/`then`/`as` left at document scope by an earlier syntax error).
      // Without this, the loop would spin forever pushing parse errors → OOM.
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;
      try {
        // Collect tags before any construct
        const tags = parseTags();

        if (peek() === 'import') {
          imports.push(parseImportDecl());
        } else if (peek() === 'suite') {
          const s = parseSuite();
          if (tags.length > 0) s.tags = tags;
          suites.push(s);
        } else if (peek() === 'step') {
          const s = parseStepDef();
          if (tags.length > 0) s.tags = tags;
          stepDefs.push(s);
        } else if (peek() === 'scenario') {
          const s = parseScenario();
          if (tags.length > 0) s.tags = [...tags, ...s.tags];
          scenarios.push(s);
        } else if (peek() === 'testplan') {
          const tp = parseTestPlan();
          if (tags.length > 0) tp.tags = tags;
          testPlans.push(tp);
        } else if (peek() === 'unit') {
          const u = parseUnit();
          if (tags.length > 0) u.tags = tags;
          (u.kind === 'native' ? unitSuites : units).push(u);
        } else if (peek() === 'persona') {
          personaDecls.push(parsePersona());
        } else if (peek() === 'profile') {
          profileDecls.push(parseProfile());
        } else if (peek() === 'background') {
          background = parseBackground();
        } else if (peek() === T.COMMENT) {
          advance();
        } else if (peek() === T.TAG) {
          // Stray tag with nothing after it
          advance();
        } else {
          error(`Unexpected token '${peekValue()}', expected 'import', 'suite', 'unit', 'step', 'scenario', 'testplan', 'persona', 'profile', or 'background'`);
          synchronize();
        }
      } catch (e) {
        if (e instanceof ParseError) {
          errors.push(e);
          synchronize();
        } else {
          throw e;
        }
      }
      skipNewlines();
    }
    return { type: 'Document', suites, stepDefs, scenarios, personaDecls, profileDecls, imports, testPlans, units, unitSuites, background, errors };
  }

  // --- Import Declaration ---

  function parseImportDecl() {
    expect('import');
    // import persona "name" from "file"
    // import scenario "name" from "file"
    let importType;
    if (peek() === 'persona') {
      advance();
      importType = 'persona';
    } else if (peek() === 'scenario') {
      advance();
      importType = 'scenario';
    } else {
      error("Expected 'persona' or 'scenario' after 'import'");
      importType = 'unknown';
    }
    const name = expect(T.STRING, `Expected name string after 'import ${importType}'`).value;
    expect('from', "Expected 'from' after import name");
    const sourceFile = expect(T.STRING, 'Expected source file string after "from"').value;
    return AST.ImportDecl(importType, name, sourceFile);
  }

  // --- Background ---

  function parseBackground() {
    expect('background');
    const body = parseBlock();
    return AST.Background(body);
  }

  // --- Profile ---

  function parseProfile() {
    expect('profile');
    const name = expect(T.STRING, 'Expected profile name string').value;
    expect(T.LBRACE, "Expected '{' after profile name");
    skipNewlines();

    let driver = 'web';
    let viewport = { width: 1280, height: 720 };

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === T.COMMENT) {
        advance();
        continue;
      }

      if (peek() !== T.IDENT) {
        error(`Expected property name inside profile block, got '${peekValue()}'`);
        synchronize();
        continue;
      }

      const prop = advance().value;
      expect(T.COLON, `Expected ':' after profile property '${prop}'`);

      if (prop === 'driver') {
        driver = expect(T.STRING, 'Expected driver string ("web", "ios", "android", "desktop", or "mobile")').value;
      } else if (prop === 'viewport') {
        const w = expect(T.NUMBER, 'Expected viewport width').value;
        expect(T.COMMA, "Expected ',' between viewport width and height");
        const h = expect(T.NUMBER, 'Expected viewport height').value;
        viewport = { width: Number(w), height: Number(h) };
      } else {
        error(`Unknown profile property '${prop}', expected 'driver' or 'viewport'`);
        // Skip to end of line
        while (peek() !== T.NEWLINE && peek() !== T.RBRACE && peek() !== T.EOF) advance();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close profile");

    return AST.ProfileDecl(name, driver, viewport);
  }

  // --- Suite ---

  /**
   * `with config { KEY: value }` / `with flags { "flag-id": "status" }`.
   *
   * Accepted BOTH in the suite header (before the opening brace, as the sweep
   * proposed) and as a member of the suite body, because a realistic override
   * block is several lines long and a header that runs to five lines before the
   * brace is worse to read than a member. Both produce the same AST.
   *
   * Returns { kind: 'config'|'flags', object } or null if the next token is not `with`.
   */
  function parseWithOverride() {
    if (peek() !== 'with') return null;
    const save = pos;
    advance(); // 'with'
    const kindTok = peek();
    const kind = (kindTok === T.IDENT || isKeywordType(kindTok)) ? peekValue() : null;
    if (kind !== 'config' && kind !== 'flags') {
      pos = save;
      return null;
    }
    advance(); // 'config' | 'flags'
    if (peek() !== T.LBRACE) {
      error(`Expected '{' after 'with ${kind}'`);
      pos = save;
      return null;
    }
    return { kind, object: parseObjectLiteral() };
  }

  function parseSuite() {
    expect('suite');
    const name = expect(T.IDENT, 'Expected suite name').value;

    let configOverrides = null;
    let flagOverrides = null;
    const applyOverride = (o) => {
      if (!o) return;
      if (o.kind === 'config') {
        if (configOverrides) error(`Suite "${name}" declares 'with config' twice`);
        configOverrides = o.object;
      } else {
        if (flagOverrides) error(`Suite "${name}" declares 'with flags' twice`);
        flagOverrides = o.object;
      }
    };
    // Header form: suite x with config { … } with flags { … } { … }
    for (;;) {
      const o = parseWithOverride();
      if (!o) break;
      applyOverride(o);
      skipNewlines();
    }

    expect(T.LBRACE, "Expected '{' after suite name");
    skipNewlines();

    const stateVars = [];
    const tests = [];
    let before = null;
    let after = null;

    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      // Stall detection: if position hasn't advanced, force-skip to prevent infinite loop
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;

      if (peek() === 'state') {
        const decl = parseStateDecl();
        stateVars.push(...decl.vars);
      } else if (peek() === 'test') {
        tests.push(parseTest());
      } else if (peek() === 'before') {
        before = parseHook('before');
      } else if (peek() === 'after') {
        after = parseHook('after');
      } else if (peek() === 'with') {
        const o = parseWithOverride();
        if (o) applyOverride(o);
        else { error(`Unexpected 'with' inside suite — expected 'with config { … }' or 'with flags { … }'`); synchronize(); }
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' inside suite`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close suite");

    return AST.Suite(name, { stateVars, tests, before, after, configOverrides, flagOverrides });
  }

  // --- Unit test suite ---
  //
  // ONE `unit` keyword, TWO kinds, discriminated by content:
  //
  //   kind 'node' (jest — in-process JS functions):
  //     unit "name" {
  //       require { fnA, fnB } from "../module"   # or:  require mod from "../module"
  //       test "does a thing" { <statements + assert.*> }
  //     }
  //
  //   kind 'native' (XCTest / JUnit — pure Swift/Kotlin functions):
  //     unit "TypeName" {
  //       swift "Type"              # optional per-language type mapping
  //       kotlin "pkg.Type"         # (both default to the unit name)
  //       test "does a thing" { expect Double fn(level: 6) == 0.5556 eps 1e-6 }
  //     }
  //
  // A `require` member ⇒ node; a `swift`/`kotlin` member ⇒ native. A bare unit
  // (tests only) is sniffed from the first test body: the native form is exactly
  // `expect <Int|Long|Double|Float|Bool|String> fn(...)`, which is not valid
  // statement-block syntax, so the lookahead is unambiguous.

  const UNIT_TYPES = new Set(['Int', 'Long', 'Double', 'Float', 'Bool', 'String']);

  function unitTestLooksNative() {
    // Called with peek() === 'test'; sniffs WITHOUT consuming.
    let i = pos + 1;                                   // skip 'test'
    if ((tokens[i] || {}).type === T.STRING) i++;      // test name
    if ((tokens[i] || {}).type === T.LBRACKET) {       // optional [ids]
      while (tokens[i] && tokens[i].type !== T.RBRACKET && tokens[i].type !== T.EOF) i++;
      i++;
    }
    if ((tokens[i] || {}).type !== T.LBRACE) return false;
    i++;
    while (tokens[i] && (tokens[i].type === T.NEWLINE || tokens[i].type === T.COMMENT)) i++;
    if (!tokens[i] || tokens[i].type !== 'expect') return false;
    const t1 = tokens[i + 1];
    return !!t1 && t1.type === T.IDENT && UNIT_TYPES.has(t1.value);
  }

  function parseUnit() {
    expect('unit');
    const name = expect(T.STRING, 'Expected unit name string').value;
    expect(T.LBRACE, "Expected '{' after unit name");
    skipNewlines();

    let kind = null;        // 'node' (jest) | 'native' (XCTest/JUnit)
    let swiftType = null;
    let kotlinType = null;
    const requires = [];
    const mocks = [];
    const helpers = [];
    const tests = [];
    const hooks = { beforeAll: [], beforeEach: [], afterEach: [], afterAll: [] };
    const stateVars = [];

    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;

      if (peek() === T.COMMENT) {
        advance();
      } else if (peek() === 'require') {
        kind = kind || 'node';
        requires.push(parseUnitRequire());
      } else if (peek() === T.IDENT && peekValue() === 'mock') {
        kind = kind || 'node';
        mocks.push(parseUnitMock());
      } else if (peek() === 'before' || peek() === 'after') {
        kind = kind || 'node';
        const hook = parseUnitHook();
        if (hook) hooks[hook.key].push(hook.body);
      } else if (peek() === 'state') {
        kind = kind || 'node';
        stateVars.push(...parseStateDecl().vars);
      } else if (peek() === T.IDENT && peekValue() === 'fn') {
        // Shared setup for the unit's tests. Matched contextually (not as a
        // reserved word) so existing suites using `fn` as a variable or
        // property name keep working.
        kind = kind || 'node';
        const helper = parseUnitHelper();
        if (helper) helpers.push(helper);
      } else if (peek() === T.IDENT && peekValue() === 'swift') {
        advance();
        swiftType = expect(T.STRING, 'Expected Swift type string after "swift"').value;
        kind = kind || 'native';
      } else if (peek() === T.IDENT && peekValue() === 'kotlin') {
        advance();
        kotlinType = expect(T.STRING, 'Expected Kotlin type string after "kotlin"').value;
        kind = kind || 'native';
      } else if (peek() === 'test') {
        if (!kind) kind = unitTestLooksNative() ? 'native' : 'node';
        tests.push(kind === 'native' ? parseNativeUnitTest() : parseUnitTest());
      } else {
        error(`Unexpected '${peekValue()}' inside unit (expected 'require', 'mock', 'fn', 'state', 'before', 'after', 'swift', 'kotlin', or 'test')`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close unit");
    // Native units compile to XCTest/JUnit from a restricted `expect` form that
    // has no place to put a helper — fail with the reason rather than dropping
    // the helper silently and reporting a confusing undefined-function error.
    if ((kind || 'node') === 'native' && helpers.length > 0) {
      error("`fn` helpers are only supported in node (jest) units, not swift/kotlin ones");
    }
    const hookCount = Object.values(hooks).reduce((n, list) => n + list.length, 0);
    if ((kind || 'node') === 'native' && (hookCount > 0 || stateVars.length > 0)) {
      error('`before`/`after` hooks and `state` are only supported in statement-block units, not swift/kotlin ones');
    }
    return AST.UnitSuite(name, { kind: kind || 'node', requires, mocks, helpers, tests, swiftType, kotlinType, hooks, stateVars });
  }

  // before each { … } | after each { … }   — around every test of the unit
  // before all { … }  | after all { … }    — once for the unit
  //
  // A bare `before { … }` is refused in a unit. In an API `suite` it means
  // "once for the suite"; reading it as "every test" here (jest's beforeEach)
  // or as "once" (mocha's before) would each surprise half the authors, and
  // the difference decides whether a test sees a fresh fixture. So the unit
  // form says which it means. The body is still parsed, so the error is the
  // only one reported.
  function parseUnitHook() {
    const tok = advance();             // 'before' | 'after'
    const which = tok.type;
    let scope = null;
    if (peek() === 'each') { advance(); scope = 'Each'; }
    else if (peek() === T.IDENT && peekValue() === 'all') { advance(); scope = 'All'; }
    else {
      error(`In a unit, say '${which} each { … }' (around every test) or '${which} all { … }' (once for the unit) — a bare '${which}' is ambiguous here`, tok);
    }
    const body = parseBlock();
    return scope ? { key: which + scope, body: AST.Block(body) } : null;
  }

  // mock Binding from "path" { member, member resolves <expr>, member returns <expr> }
  // mock "path" { ... }               (no binding — replace the module, don't hold it)
  function parseUnitMock() {
    advance(); // 'mock' (a soft keyword — plain IDENT, so `mock` stays usable as a name elsewhere)
    let binding = null;
    let modPath;
    if (peek() === T.STRING) {
      modPath = expect(T.STRING, 'Expected module path string after mock').value;
    } else {
      binding = expect(T.IDENT, "Expected a binding name or module path string after 'mock'").value;
      expect('from', "Expected 'from' after mock binding");
      modPath = expect(T.STRING, 'Expected module path string after from').value;
    }

    const members = [];
    expect(T.LBRACE, "Expected '{' after mock module path");
    skipNewlines();
    let lastMemberPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;
      if (pos === lastMemberPos) { advance(); continue; }
      lastMemberPos = pos;
      if (peek() === T.COMMENT) { advance(); skipNewlines(); continue; }

      const memberName = expect(T.IDENT, 'Expected mock member name').value;
      let mode = 'bare';
      let value = null;
      if (peek() === T.IDENT && (peekValue() === 'resolves' || peekValue() === 'returns')) {
        mode = peekValue() === 'resolves' ? 'resolves' : 'returns';
        advance();
        value = parseExpression();
      }
      members.push({ name: memberName, mode, value });
      match(T.COMMA);
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close mock");
    return AST.UnitMock(binding, modPath, members);
  }

  function parseUnitRequire() {
    expect('require');
    let names = null;
    let binding = null;
    if (peek() === T.LBRACE) {
      // require { a, b } from "path"
      advance();
      skipNewlines();
      names = [];
      if (peek() !== T.RBRACE) {
        names.push(expect(T.IDENT, 'Expected imported name').value);
        while (match(T.COMMA)) {
          skipNewlines();
          if (peek() === T.RBRACE) break;
          names.push(expect(T.IDENT, 'Expected imported name').value);
        }
      }
      skipNewlines();
      expect(T.RBRACE, "Expected '}' after require names");
    } else {
      // require mod from "path"
      binding = expect(T.IDENT, "Expected a name or '{' after 'require'").value;
    }
    expect('from', "Expected 'from' after require binding");
    const modPath = expect(T.STRING, 'Expected module path string after from').value;
    return AST.UnitRequire(names, binding, modPath);
  }

  // Keywords that are ordinary names in expression position (see the
  // identifier branch of parsePrimary) — so they may name a helper or a helper
  // parameter too. Every other reserved word is refused.
  const CONTEXTUAL_NAME_KEYWORDS = new Set(['state', 'before', 'after']);

  // A helper or parameter name: an identifier or a contextual keyword. Returns
  // null (after reporting) when the token is neither, WITHOUT consuming it —
  // callers must bail out rather than loop.
  function parseHelperName(what) {
    if (peek() === T.IDENT || CONTEXTUAL_NAME_KEYWORDS.has(peek())) return advance().value;
    const tok = current();
    if (isKeywordType(peek())) {
      error(`Invalid ${what} '${tok.value}': it is a reserved word in IKT — rename it`, tok);
    } else {
      error(`Expected ${what} but got '${tok.value}' (${tok.type})`, tok);
    }
    return null;
  }

  // fn name(a, b) { ... }  — a helper shared by the unit's tests.
  //
  // Any malformed header abandons the helper and skips to its closing brace.
  // The parameter loop used to run `while (peek() !== ')')` around an expect()
  // that does not consume on failure, so `fn state()` (a keyword token, not an
  // IDENT) spun there forever, pushing an error per turn until the process ran
  // out of memory — taking every other file in a batch compile down with it.
  function parseUnitHelper() {
    advance(); // 'fn'
    const name = parseHelperName('helper name after "fn"');
    if (name === null || !match(T.LPAREN)) {
      if (name !== null) error("Expected '(' after helper name");
      skipMalformedHelper();
      return null;
    }
    const params = [];
    skipNewlines();
    while (peek() !== T.RPAREN) {
      const param = parseHelperName('helper parameter name');
      if (param === null) { skipMalformedHelper(); return null; }
      params.push(param);
      skipNewlines();
      if (match(T.COMMA)) { skipNewlines(); continue; }
      if (peek() !== T.RPAREN) {
        error(`Expected ',' or ')' in parameters of helper '${name}'`);
        skipMalformedHelper();
        return null;
      }
    }
    advance(); // ')'
    const body = parseBlock();
    return AST.UnitHelper(name, params, body);
  }

  // Recover from a malformed helper header: skip to the end of its body (the
  // brace that balances the first '{' met), or stop at the end of the unit.
  function skipMalformedHelper() {
    while (peek() !== T.LBRACE && peek() !== T.RBRACE && peek() !== T.EOF) advance();
    if (peek() !== T.LBRACE) return;
    let depth = 0;
    while (peek() !== T.EOF) {
      const type = advance().type;
      if (type === T.LBRACE) depth++;
      else if (type === T.RBRACE && --depth === 0) return;
    }
  }

  function parseUnitTest() {
    expect('test');
    const name = expect(T.STRING, 'Expected test name string').value;
    const actionIds = parseOptionalIdList();
    const body = parseBlock();
    return AST.UnitTest(name, { body, actionIds });
  }

  // `[id, id]` after a unit test's name: what the test covers (features, actions —
  // whatever catalog `ikt coverage` is given). Optional in a unit, unlike a suite
  // test, because unit tests usually cover code rather than a catalogued action.
  function parseOptionalIdList() {
    const ids = [];
    if (peek() !== T.LBRACKET) return ids;
    advance(); // '['
    skipNewlines();
    if (peek() !== T.RBRACKET) {
      ids.push(parseActionId());
      while (match(T.COMMA)) {
        skipNewlines();
        if (peek() === T.RBRACKET) break;
        ids.push(parseActionId());
        skipNewlines();
      }
    }
    skipNewlines();
    expect(T.RBRACKET, "Expected ']' after the test's ids");
    return ids;
  }

  // --- Native unit tests (restricted `expect Type fn(args) op literal` form → XCTest / JUnit) ---

  function parseNativeUnitTest() {
    expect('test');
    const name = expect(T.STRING, 'Expected test name string').value;
    const actionIds = parseOptionalIdList();
    expect(T.LBRACE, "Expected '{' after unit test name");
    skipNewlines();

    const expectations = [];
    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;

      if (peek() === T.COMMENT) { advance(); continue; }
      if (peek() === 'expect') {
        expectations.push(parseUnitExpect());
      } else {
        error(`Unexpected '${peekValue()}' inside unit test (expected 'expect')`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close unit test");
    return AST.UnitTest(name, { expectations, actionIds });
  }

  function parseUnitLiteral() {
    if (peek() === T.NUMBER) {
      const tok = advance();
      return { kind: 'number', text: tok.value, float: !!tok.float };
    }
    if (peek() === T.STRING) return { kind: 'string', text: advance().value, float: false };
    if (peek() === 'true') { advance(); return { kind: 'bool', text: 'true', float: false }; }
    if (peek() === 'false') { advance(); return { kind: 'bool', text: 'false', float: false }; }
    error(`Expected a literal (number/string/true/false), got '${peekValue()}'`);
    return { kind: 'number', text: '0', float: false };
  }

  function parseUnitArg() {
    // Optional Swift-style argument label: `label:` (kept for Swift, dropped to positional for Kotlin).
    // A label may be a reserved keyword (e.g. Swift's `from:`/`for:`), so accept keyword-typed tokens too.
    let label = null;
    if ((peek() === T.IDENT || isKeywordType(peek())) && (tokens[pos + 1] || {}).type === T.COLON) {
      label = advance().value; // label
      advance();               // ':'
      skipNewlines();
    }
    return { label, lit: parseUnitLiteral() };
  }

  function parseUnitExpect() {
    expect('expect');
    // Required value-type annotation — drives per-language literal typing (Kotlin needs Float `f` / Double `.0`).
    let valueType = null;
    if (peek() === T.IDENT && UNIT_TYPES.has(peekValue())) {
      valueType = advance().value;
    } else {
      error(`Expected a value type (Int/Long/Double/Float/Bool/String) after 'expect', got '${peekValue()}'`);
    }

    // Call: method( [label:] literal, ... )
    const method = expect(T.IDENT, "Expected function name in 'expect'").value;
    expect(T.LPAREN, `Expected '(' after '${method}'`);
    const args = [];
    skipNewlines();
    if (peek() !== T.RPAREN) {
      args.push(parseUnitArg());
      while (match(T.COMMA)) {
        skipNewlines();
        if (peek() === T.RPAREN) break;
        args.push(parseUnitArg());
      }
    }
    skipNewlines();
    expect(T.RPAREN, "Expected ')' after arguments");

    // Optional comparison: OP literal [eps literal]. Omitted → truthy Bool assertion.
    let op = null, expected = null, eps = null;
    const compOps = { [T.EQ]: '==', [T.NEQ]: '!=', [T.GT]: '>', [T.LT]: '<', [T.GTE]: '>=', [T.LTE]: '<=' };
    if (compOps[peek()] !== undefined) {
      op = compOps[peek()];
      advance();
      expected = parseUnitLiteral();
      if (peek() === T.IDENT && peekValue() === 'eps') {
        advance();
        eps = parseUnitLiteral();
      }
    }
    return AST.UnitExpect({ valueType, method, args, op, expected, eps });
  }

  // --- State declaration ---

  function parseStateDecl() {
    expect('state');
    const vars = [];
    vars.push(expect(T.IDENT, 'Expected state variable name').value);
    while (match(T.COMMA)) {
      skipNewlines();
      vars.push(expect(T.IDENT, 'Expected state variable name').value);
    }
    return AST.StateDecl(vars);
  }

  // --- Test ---

  function parseTest() {
    expect('test');
    const name = expect(T.STRING, 'Expected test name string').value;

    // Parse action IDs: [action-id, ...]
    // Action IDs use hyphens so we parse them specially
    const actionIds = [];
    expect(T.LBRACKET, "Expected '[' for action IDs");
    if (peek() !== T.RBRACKET) {
      actionIds.push(parseActionId());
      while (match(T.COMMA)) {
        skipNewlines();
        actionIds.push(parseActionId());
      }
    }
    expect(T.RBRACKET, "Expected ']' after action IDs");

    const body = parseBlock();
    return AST.Test(name, actionIds, body);
  }

  function parseActionId() {
    // Action IDs like "items-get-root" — tokenizer produces these as single ident tokens
    // Also accept quoted strings: ["items-get-root"]
    if (peek() === T.STRING) {
      return advance().value;
    }
    // Inside the brackets an id can only be an id, so a reserved word is one too
    // (a feature called `scenario` or `test`), not a syntax error.
    if (isKeywordType(peek())) return advance().value;
    return expect(T.IDENT, 'Expected action ID').value;
  }

  // --- Hooks ---

  function parseHook(keyword) {
    expect(keyword);
    const body = parseBlock();
    return AST.Block(body);
  }

  // --- Block ---

  function parseBlock() {
    expect(T.LBRACE, "Expected '{'");
    skipNewlines();
    const body = [];
    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      // Stall guard: a statement that fails to consume any token would loop
      // forever here. Force progress so it surfaces as a parse error instead.
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;
      body.push(parseStatement());
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}'");
    return body;
  }

  // --- Statements ---

  function parseStatement() {
    skipNewlines();

    if (peek() === T.COMMENT) {
      const tok = advance();
      return AST.Comment(tok.value);
    }

    if (peek() === 'if') {
      return parseIf();
    }

    // `seed persona "name"` — seeds a persona from any block. `seed` is
    // contextual: only a `seed` followed by `persona` is this statement.
    if (peek() === T.IDENT && peekValue() === 'seed' && (tokens[pos + 1] || {}).type === 'persona') {
      advance(); // 'seed'
      advance(); // 'persona'
      return AST.PersonaSeed(expect(T.STRING, 'Expected persona name string after "seed persona"').value);
    }

    // `return [expr]` — used by unit `fn` helpers. Matched contextually so
    // `return` stays usable as an identifier/property elsewhere; only a
    // statement-position `return` NOT followed by `=`/`.`/`(` is treated as one.
    // `(` is the one exception that is still a return: `return () => …` (an arrow)
    // and `return (a + b)` written with a space — `return(x)` stays a call.
    if (peek() === T.IDENT && peekValue() === 'return') {
      const word = tokens[pos];
      const next = tokens[pos + 1] || {};
      const nxt = next.type;
      const spaced = next.line !== word.line || next.column > word.column + word.value.length;
      let returnsGroup = false;
      if (nxt === T.LPAREN) { pos++; returnsGroup = arrowAhead() || spaced; pos--; }
      if (nxt !== T.ASSIGN && nxt !== T.DOT && (nxt !== T.LPAREN || returnsGroup)) {
        advance(); // 'return'
        if (peek() === T.NEWLINE || peek() === T.RBRACE || peek() === T.EOF) {
          return AST.Return(null);
        }
        return AST.Return(parseExpression());
      }
    }

    // `throw <expr>` — matched contextually, exactly like `return` above, so
    // `throw` stays usable as an identifier/property name (a plain
    // `foo.throw(...)` or `throw = 1` still parses as an expression).
    if (peek() === T.IDENT && peekValue() === 'throw') {
      const nxt = (tokens[pos + 1] || {}).type;
      if (nxt !== T.ASSIGN && nxt !== T.DOT && nxt !== T.LPAREN) {
        advance(); // 'throw'
        if (peek() === T.NEWLINE || peek() === T.RBRACE || peek() === T.EOF) {
          error('Expected an expression after `throw`');
          return AST.ExprStatement(AST.Identifier('throw'));
        }
        return AST.Throw(parseExpression());
      }
    }

    if (peek() === 'try') {
      return parseTry();
    }

    // assert.throws ["message"] { body } [catch (err) { inspect }]
    // Only the BLOCK form is special-cased — a plain `assert.throwsSomething(...)`
    // call still parses as an ordinary expression statement.
    if (peek() === T.IDENT && peekValue() === 'assert' &&
        (tokens[pos + 1] || {}).type === T.DOT &&
        (tokens[pos + 2] || {}).type === T.IDENT && tokens[pos + 2].value === 'throws' &&
        ((tokens[pos + 3] || {}).type === T.STRING || (tokens[pos + 3] || {}).type === T.LBRACE)) {
      return parseAssertThrows();
    }

    if (peek() === 'each' || peek() === 'for') {
      return parseEach();
    }

    // `while (<cond>) { ... }`. Recognised CONTEXTUALLY, not as a reserved
    // keyword — same reasoning as `new` above: promoting it to a keyword would
    // break any existing suite using `while` as a variable or property name.
    // The shape "while (" is unambiguous.
    if (peek() === T.IDENT && peekValue() === 'while'
        && (tokens[pos + 1] || {}).type === T.LPAREN) {
      return parseWhile();
    }

    // use profile <expr>
    if (peek() === 'use') {
      advance(); // consume 'use'
      if (peek() === 'profile') {
        advance(); // consume 'profile'
        const profileExpr = parseExpression();
        return AST.UseProfile(profileExpr);
      }
      // Unknown 'use' form — error but recover
      error("Expected 'profile' after 'use'");
      return AST.ExprStatement(AST.Identifier('use'));
    }

    // `expect [no] sock { shape } [within ms]` — waits for a WebSocket message
    // (see parseWsExpect). `expect` is a keyword, so this cannot shadow a name.
    if (peek() === 'expect') {
      return AST.ExprStatement(parseWsExpect());
    }

    // Assignment or expression statement
    // We try to parse an expression, then check for `=`
    const expr = parseExpression();

    if (match(T.ASSIGN)) {
      // This is an assignment: target = value
      //
      // `await` is a reserved word in both node (inside the async function a
      // test becomes) and python, so a variable of that name cannot be emitted
      // for either. It compiled here and then failed the output check with
      // "this is a compiler bug" — the compiler accusing itself of the author's
      // typo. A PROPERTY called await is fine and is left alone.
      if (expr && expr.type === 'Identifier' && expr.name === 'await') {
        error('`await` cannot be used as a variable name — it is a reserved word in the '
          + 'languages IKT emits. Rename it (and note that IKT awaits calls where they stand, '
          + 'so an `await` is never needed)');
      }
      const value = peek() === 'expect' ? parseWsExpect() : parseExpression();
      return AST.Assignment(expr, value);
    }

    return AST.ExprStatement(expr);
  }

  // --- If ---

  // `if cond { … }`, and — as in JavaScript — `if (cond) statement` with a
  // single unbraced statement (`if (x) return y`, `if (x) foo()`), either way
  // with an optional `else` (block, statement or `else if`).
  //
  // The condition is an ordinary expression, so `if (a) && b { … }` still
  // works. The one shape that needs care is a parenthesised condition followed
  // by '[': in JavaScript the parentheses belong to the `if`, so
  // `if (x) [a, b].forEach(f)` runs a statement, where reading the condition as
  // an expression would have indexed `(x)[a, b]`.
  function parseIf() {
    expect('if');
    let condition;
    const close = peek() === T.LPAREN ? matchingParen(pos) : -1;
    if (close > 0 && (tokens[close + 1] || {}).type === T.LBRACKET) {
      advance(); // '('
      skipNewlines();
      condition = parseExpression();
      skipNewlines();
      expect(T.RPAREN, "Expected ')' after if condition");
    } else {
      condition = parseExpression();
    }
    const braced = peek() === T.LBRACE;
    const body = parseIfBody();
    let elseBody = null;
    // Look past newlines for an `else`. After a braced body they are skipped
    // as they always were; after a braceless one they are left in place when
    // no `else` follows, since there they end the statement for the caller.
    if (braced) skipNewlines();
    let at = pos;
    while (tokens[at] && (tokens[at].type === T.NEWLINE || tokens[at].type === T.COMMENT)) at++;
    if ((tokens[at] || {}).type === 'else') {
      pos = at;
      advance();
      if (peek() === 'if') {
        elseBody = [parseIf()];
      } else {
        elseBody = parseIfBody();
      }
    }
    return AST.If(condition, body, elseBody);
  }

  // A `{ … }` block, or one statement on the same line as the `if`/`else`.
  function parseIfBody() {
    if (peek() === T.LBRACE) return parseBlock();
    if (peek() === T.NEWLINE || peek() === T.EOF || peek() === T.RBRACE || peek() === T.COMMENT) {
      error("Expected '{' or a statement after the if condition");
      return [];
    }
    return [parseStatement()];
  }

  // Index of the ')' that closes the '(' at `start`, or -1.
  function matchingParen(start) {
    let depth = 0;
    for (let i = start; i < tokens.length; i++) {
      const type = tokens[i].type;
      if (type === T.LPAREN) depth++;
      else if (type === T.RPAREN && --depth === 0) return i;
      else if (type === T.EOF) return -1;
    }
    return -1;
  }

  // --- Try ---

  function parseTry() {
    expect('try');
    const body = parseBlock();
    let catchVar = null;
    let catchBody = null;
    skipNewlines();
    if (peek() === 'catch') {
      advance(); // consume 'catch'
      // Optional (varName)
      if (peek() === T.LPAREN) {
        advance(); // consume '('
        catchVar = expect(T.IDENT, 'Expected variable name after catch (').value;
        expect(T.RPAREN, "Expected ')' after catch variable");
      }
      catchBody = parseBlock();
    }
    return AST.Try(body, catchVar, catchBody);
  }

  // --- expect (WebSocket) ---
  //
  //   msg = expect sock { type: "snapshot" } within 5000
  //   expect no state.sock { type: "error" } within 500
  //
  // Sugar for `ws.expect(sock, shape, ms)` / `ws.expectNone(…)`, so it is a
  // Call on `ws` and every generator compiles it as it compiles `ws.*` (the
  // runner's client: awaited in node). The socket is a name or a dotted path;
  // the shape an object literal (matched partially) or a string. `within` is
  // optional (the runtime's default, 5000ms).
  function parseWsExpect() {
    expect('expect');
    let method = 'expect';
    // A name may be a keyword (`state.sock`), as it may anywhere in a path.
    const isName = (t) => t && (t.type === T.IDENT || isKeywordType(t.type));
    const name = (what) => {
      if (isName(tokens[pos])) return advance().value;
      error(what);
      return '_';
    };
    if (peek() === T.IDENT && peekValue() === 'no' && isName(tokens[pos + 1])) {
      advance();
      method = 'expectNone';
    }
    let sock = AST.Identifier(name("Expected a socket name after 'expect'"));
    while (peek() === T.DOT) {
      advance();
      sock = AST.MemberAccess(sock, name("Expected a property name after '.'"));
    }
    let shape;
    if (peek() === T.LBRACE) shape = parseObjectLiteral();
    else if (peek() === T.STRING) shape = AST.StringLiteral(advance().value);
    else {
      error(`Expected a message shape ('{ … }' or a string) after 'expect ${method === 'expectNone' ? 'no ' : ''}<socket>'`);
      shape = AST.NullLiteral();
    }
    const args = [sock, shape];
    if (peek() === T.IDENT && peekValue() === 'within') {
      advance();
      args.push(parseExpression());
    }
    return AST.Call(AST.Identifier('ws'), method, args);
  }

  // --- assert.throws ---

  function parseAssertThrows() {
    advance(); // 'assert'
    advance(); // '.'
    advance(); // 'throws'
    let message = null;
    if (peek() === T.STRING) {
      const label = advance();
      message = label.value;
      // The label is a LITERAL, not an expression. `assert.throws "bad: " + x {`
      // used to hit the generic "Expected '{'" and then cascade — five errors,
      // none of which said that concatenation is the thing that is not allowed.
      // The block's own assertions can name the case; the label cannot.
      if (peek() !== T.LBRACE) {
        error('An assert.throws label must be a single literal string — it cannot be built with `+`. '
          + 'Put the varying part in an assertion inside the block, which does take an expression', label);
        while (peek() !== T.LBRACE && peek() !== T.NEWLINE && peek() !== T.EOF) advance();
      }
    }
    const body = parseBlock();
    let catchVar = null;
    let catchBody = null;
    skipNewlines();
    if (peek() === 'catch') {
      advance();
      if (peek() === T.LPAREN) {
        advance();
        catchVar = expect(T.IDENT, 'Expected variable name after catch (').value;
        expect(T.RPAREN, "Expected ')' after catch variable");
      }
      catchBody = parseBlock();
    }
    return AST.AssertThrows(message, body, catchVar, catchBody);
  }

  // --- Each ---

  function parseWhile() {
    advance(); // consume 'while'
    expect(T.LPAREN, "Expected '(' after while");
    const condition = parseExpression();
    expect(T.RPAREN, "Expected ')' after while condition");
    const body = parseBlock();
    return AST.While(condition, body);
  }

  function parseEach() {
    // Accept both 'each' and 'for' as the loop keyword
    advance(); // consume 'each' or 'for'
    const varName = expect(T.IDENT, 'Expected variable name after each/for').value;
    // 'in' is consumed contextually — not a keyword
    if (peek() !== T.IDENT || peekValue() !== 'in') {
      error("Expected 'in' after each variable name");
    } else {
      advance(); // consume 'in'
    }
    const iterable = parseExpression();
    const body = parseBlock();
    return AST.ForEach(varName, iterable, body);
  }

  // --- Expressions ---

  function parseExpression() {
    return parseConditional();
  }

  // `a ? b : c`, nesting to the right like JavaScript: `a ? b : c ? d : e`.
  function parseConditional() {
    const test = parseOr();
    if (peek() !== T.QUESTION) return test;
    advance();
    const consequent = parseConditional();
    expect(T.COLON, "Expected ':' in a conditional (a ? b : c)");
    return AST.Conditional(test, consequent, parseConditional());
  }

  function parseOr() {
    let left = parseAnd();
    while (peek() === T.OR) {
      advance();
      const right = parseAnd();
      left = AST.BinaryOp('||', left, right);
    }
    return left;
  }

  function parseAnd() {
    let left = parseCoalesce();
    while (peek() === T.AND) {
      advance();
      const right = parseCoalesce();
      left = AST.BinaryOp('&&', left, right);
    }
    return left;
  }

  function parseCoalesce() {
    let left = parseBitOr();
    while (peek() === T.COALESCE) {
      advance();
      const right = parseBitOr();
      left = AST.Coalesce(left, right);
    }
    return left;
  }

  // Bitwise `|`, `^`, `&` sit between the logical operators and comparison,
  // and shifts between comparison and `+`/`-`, as in JavaScript. They had no
  // tokens at all: the lexer skipped the character and the expression after
  // it became a separate statement, so `b ^ 1` emitted `b; 1;`.
  function parseBitOr() {
    let left = parseBitXor();
    while (peek() === T.BITOR) { advance(); left = AST.BinaryOp('|', left, parseBitXor()); }
    return left;
  }

  function parseBitXor() {
    let left = parseBitAnd();
    while (peek() === T.CARET) { advance(); left = AST.BinaryOp('^', left, parseBitAnd()); }
    return left;
  }

  function parseBitAnd() {
    let left = parseComparison();
    while (peek() === T.BITAND) { advance(); left = AST.BinaryOp('&', left, parseComparison()); }
    return left;
  }

  function parseShift() {
    let left = parseAdditive();
    while (peek() === T.SHL || peek() === T.SHR || peek() === T.USHR) {
      const op = advance().value;
      left = AST.BinaryOp(op, left, parseAdditive());
    }
    return left;
  }

  function parseComparison() {
    let left = parseShift();
    const compOps = [T.EQ, T.NEQ, T.GT, T.LT, T.GTE, T.LTE];
    if (compOps.includes(peek())) {
      const op = advance().value;
      const right = parseShift();
      left = AST.Comparison(op, left, right);
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    while (peek() === T.PLUS || peek() === T.MINUS) {
      const op = peek() === T.PLUS ? '+' : '-';
      advance();
      const right = parseMultiplicative();
      left = AST.BinaryOp(op, left, right);
    }
    return left;
  }

  /**
   * `*`, `/` and `%`, binding tighter than `+`/`-`.
   *
   * These had no precedence level at all, and no tokens behind them, so an
   * expression simply ENDED at the operator: `new Date(Date.now() - days *
   * 86400000)` parsed as far as `days` and then reported "Expected ')' after
   * constructor arguments" pointing at the `*`. The diagnostic named the
   * bracket rather than the missing operator, which is why the gap read as a
   * bug in whatever was being written rather than a hole in the language.
   */
  function parseMultiplicative() {
    let left = parsePostfix();
    while (peek() === T.STAR || peek() === T.SLASH || peek() === T.PERCENT) {
      const op = advance().value;
      const right = parsePostfix();
      left = AST.BinaryOp(op, left, right);
    }
    return left;
  }

  /**
   * Postfix chain: any mix of `[index]`, `.prop` and `.method(...)` after a
   * primary, in any order and to any depth.
   *
   * This used to loop on `[` only, with an inner loop for dots that could
   * follow an index — so `arr[0].id` worked while `f(x).length` did not. The
   * result was that a perfectly ordinary expression failed to parse depending
   * on what came before the dot, and test authors quietly rewrote around it
   * (assigning to a temporary just to read `.length`). Chaining is chaining;
   * the shape of what precedes the dot should not matter.
   */
  function parsePostfix() {
    let expr = parsePrimary();
    for (;;) {
      if (peek() === T.LBRACKET) {
        advance(); // consume [
        const index = parseExpression();
        expect(T.RBRACKET, "Expected ']' after index");
        expr = AST.IndexAccess(expr, index);
        continue;
      }
      if (peek() === T.DOT) {
        advance(); // consume .
        const prop = consumePropertyName('Expected property name after dot');
        if (peek() === T.LPAREN) {
          advance();
          const args = parseArgList();
          expect(T.RPAREN, "Expected ')' after arguments");
          expr = AST.Call(expr, prop, args, optionalDot);
        } else {
          expr = AST.MemberAccess(expr, prop, optionalDot);
        }
        continue;
      }
      break;
    }
    return expr;
  }

  /**
   * Is an arrow function starting here?
   *
   * Two shapes, and the parenthesised one needs real lookahead: `(a, b) => x`
   * is indistinguishable from a grouped expression until the matching `)` is
   * found and the next token inspected. Scanning for it is cheap — parameter
   * lists are short — and the alternative is committing to a grouping parse and
   * having to unwind.
   */
  function arrowAhead() {
    if (peek() === T.IDENT && (tokens[pos + 1] || {}).type === T.ARROW) return true;
    if (peek() !== T.LPAREN) return false;

    let depth = 0;
    for (let i = pos; i < tokens.length; i++) {
      const type = tokens[i].type;
      if (type === T.LPAREN) depth++;
      else if (type === T.RPAREN) {
        depth--;
        if (depth === 0) return (tokens[i + 1] || {}).type === T.ARROW;
      } else if (type === T.EOF) return false;
    }
    return false;
  }

  function parseArrowFunction() {
    const params = [];
    if (peek() === T.LPAREN) {
      advance();
      skipNewlines();
      while (peek() !== T.RPAREN && peek() !== T.EOF) {
        if (peek() !== T.IDENT) { error('Expected parameter name in arrow function'); break; }
        params.push(advance().value);
        skipNewlines();
        if (!match(T.COMMA)) break;
        skipNewlines();
      }
      expect(T.RPAREN, "Expected ')' after arrow function parameters");
    } else {
      params.push(advance().value);
    }
    expect(T.ARROW, "Expected '=>' in arrow function");
    skipNewlines();

    // A block body reads as statements; anything else is a single expression
    // whose value is returned. An object literal therefore has to be written
    // `x => ({ ... })`, exactly as in JavaScript, and for the same reason.
    if (peek() === T.LBRACE) {
      return AST.ArrowFunction(params, parseBlock(), false);
    }
    return AST.ArrowFunction(params, parseExpression(), true);
  }

  function parsePrimary() {
    skipNewlines();

    if (arrowAhead()) {
      return parseArrowFunction();
    }

    // Bitwise not
    if (peek() === T.TILDE) {
      advance();
      return AST.BinaryOp('~', parsePrimary(), null);
    }

    // A character the language has no meaning for: say so, where it stands.
    if (peek() === T.UNKNOWN) {
      error(`Unexpected character '${peekValue()}' — IKT has no meaning for it`);
    }

    // Unary not
    if (peek() === T.BANG) {
      advance();
      const operand = parsePrimary();
      return AST.BinaryOp('!', operand, null);
    }

    // `await <expr>` — REFUSED, with the reason.
    //
    // IKT awaits asynchronous calls where they stand, so `await` is never
    // written in a suite. It was not a keyword, so `out = await m.go(1)` parsed
    // as "assign the variable `await`" followed by a dangling `m.go(1)`, and
    // emitted `const out = await;` — which is not valid JavaScript. The output
    // check then reported "IKT generated node code that does not parse … this
    // is a compiler bug", blaming the compiler for the one thing the author
    // could fix. Four suites in two repos lost time to that message.
    //
    // Recognised contextually, like `delete` and `typeof` below: only `await`
    // followed by the start of an expression. A variable or property called
    // `await`, or a call to a function of that name, still parses.
    if (peek() === T.IDENT && peekValue() === 'await'
        && [T.IDENT, T.STRING, T.NUMBER, T.LBRACKET, T.LBRACE].includes((tokens[pos + 1] || {}).type)) {
      const at = advance(); // 'await'
      error('`await` is not written in IKT — an asynchronous call is awaited where it stands. '
        + 'Remove the `await` and keep the call', at);
      return parsePostfix();
    }

    // `delete obj.prop` / `delete obj[key]`.
    //
    // Recognised the way `new` is — contextually, on the unambiguous shape
    // "delete <ident>" — rather than by reserving the word, which would break
    // any existing suite using `delete` as a variable or property name.
    if (peek() === T.IDENT && peekValue() === 'delete'
        && (tokens[pos + 1] || {}).type === T.IDENT) {
      advance();
      const operand = parsePostfix();
      return AST.BinaryOp('delete', operand, null);
    }

    // `typeof x`, `typeof x.y`, `typeof(x)`, binding like JavaScript's:
    // `typeof x.y == "string"` is `(typeof x.y) == "string"`. Unrecognised,
    // `typeof x` compiled to `typeof;` (x dropped) and `typeof(x)` to a call of
    // a function named typeof. (A name `typeof` was never valid JavaScript.)
    if (peek() === T.IDENT && peekValue() === 'typeof') {
      const at = advance();
      if (![T.IDENT, T.LPAREN, T.STRING, T.NUMBER, T.LBRACKET, T.LBRACE].includes(peek())
          && !['true', 'false', 'null'].includes(peek())) {
        error('typeof needs a value after it, as in typeof x == "string"', at);
      }
      const operand = parsePostfix();
      return AST.BinaryOp('typeof', operand, null);
    }

    // Object literal
    if (peek() === T.LBRACE) {
      return parseObjectLiteral();
    }

    // Array literal (only when not in action-id context)
    if (peek() === T.LBRACKET) {
      return parseArrayLiteral();
    }

    // Parenthesized expression. Newlines inside parentheses carry no meaning,
    // so a grouped value may be laid out over several lines — notably an arrow
    // returning an object literal: `x => (\n { a: x }\n)`.
    if (peek() === T.LPAREN) {
      advance();
      skipNewlines();
      const expr = parseExpression();
      skipNewlines();
      expect(T.RPAREN, "Expected ')'");
      return expr;
    }

    // String literal
    if (peek() === T.STRING) {
      return AST.StringLiteral(advance().value);
    }

    // Number literal
    if (peek() === T.NUMBER) {
      return AST.NumberLiteral(Number(advance().value));
    }

    // Boolean literals
    if (peek() === 'true') {
      advance();
      return AST.BooleanLiteral(true);
    }
    if (peek() === 'false') {
      advance();
      return AST.BooleanLiteral(false);
    }

    // Null literal
    if (peek() === 'null') {
      advance();
      return AST.NullLiteral();
    }

    // Regex literal `/pattern/flags` — the tokenizer has already told it apart
    // from division (see regexAllowed in tokenizer.js).
    if (peek() === T.REGEX) {
      const tok = advance();
      return AST.RegexLiteral(tok.pattern, tok.flags);
    }

    // `new Ctor(...)` / `new a.b.Ctor(...)`.
    //
    // 'new' is deliberately NOT a reserved keyword — adding it to KEYWORDS
    // would break any existing suite using `new` as a variable or property
    // name. Recognise it only in the unambiguous shape "new <IDENT>", so a
    // bare identifier called `new` still parses as it always did.
    if (peek() === T.IDENT && peekValue() === 'new'
        && (tokens[pos + 1] || {}).type === T.IDENT) {
      advance(); // consume 'new'
      let callee = advance().value;
      while (peek() === T.DOT) {
        advance();
        callee += '.' + consumePropertyName('Expected property name after dot');
      }
      let args = [];
      if (peek() === T.LPAREN) {
        advance();
        args = parseArgList();
        expect(T.RPAREN, "Expected ')' after constructor arguments");
      }
      let expr = AST.NewExpression(callee, args);
      // Allow chaining straight off the instance: new Model({...}).validateSync()
      while (peek() === T.DOT) {
        advance();
        const prop = consumePropertyName('Expected property name after dot');
        if (peek() === T.LPAREN) {
          advance();
          const callArgs = parseArgList();
          expect(T.RPAREN, "Expected ')' after arguments");
          expr = AST.Call(expr, prop, callArgs, optionalDot);
        } else {
          expr = AST.MemberAccess(expr, prop, optionalDot);
        }
      }
      return expr;
    }

    // Identifier — may be start of call chain or member access
    if (peek() === T.IDENT) {
      return parseIdentOrCall();
    }

    // Keywords that can appear as identifiers in EXPRESSION context.
    //
    // 'state' is both a declaration keyword and a variable reference. 'before'
    // and 'after' are suite-level lifecycle hooks — and only that: inside a test
    // body they can only be ordinary names. Reserving them everywhere meant a
    // test could not have a variable called `before`, which is the natural name
    // for half the readings a test takes ("before" vs "after" a change), so
    // authors renamed their variables to suit the parser. The suite-level
    // dispatch still matches the hook form first, so `before { ... }` is
    // unaffected.
    if (peek() === 'state' || peek() === 'before' || peek() === 'after') {
      // Treat as identifier when followed by dot (state.xxx) or other expression context
      const tok = advance();
      let expr = AST.Identifier(tok.value);
      // `state()` / `before(x)` — a call to a unit helper of that name.
      if (peek() === T.LPAREN) {
        advance();
        const args = parseArgList();
        expect(T.RPAREN, "Expected ')'");
        expr = AST.Call(null, tok.value, args);
      }
      // Continue with member access / call chain
      while (peek() === T.DOT) {
        advance();
        const prop = consumePropertyName('Expected property name after dot');
        if (peek() === T.LPAREN) {
          advance();
          const args = parseArgList();
          expect(T.RPAREN, "Expected ')'");
          expr = AST.Call(expr, prop, args, optionalDot);
        } else {
          expr = AST.MemberAccess(expr, prop, optionalDot);
        }
      }
      return expr;
    }

    // Fallback
    const tok = current();
    error(`Unexpected token '${tok.value}' (${tok.type})`);
    advance();
    return AST.Identifier('__error__');
  }

  function parseIdentOrCall() {
    let expr = AST.Identifier(advance().value);

    // Chain of dots: member access and method calls
    while (peek() === T.DOT) {
      advance(); // consume dot
      const prop = consumePropertyName('Expected property name after dot');

      // Check if this is a method call: ident.prop(...)
      if (peek() === T.LPAREN) {
        advance(); // consume (
        const args = parseArgList();
        expect(T.RPAREN, "Expected ')' after arguments");
        expr = AST.Call(expr, prop, args, optionalDot);
      } else {
        expr = AST.MemberAccess(expr, prop, optionalDot);
      }
    }

    // Standalone function call: ident(...)
    if (expr.type === 'Identifier' && peek() === T.LPAREN) {
      advance();
      const args = parseArgList();
      expect(T.RPAREN, "Expected ')'");
      expr = AST.Call(null, expr.name, args);
    }

    return expr;
  }

  function parseArgList() {
    const args = [];
    skipNewlines();
    if (peek() === T.RPAREN) return args;

    args.push(parseElement());
    while (match(T.COMMA)) {
      skipNewlines();
      if (peek() === T.RPAREN) break; // trailing comma
      args.push(parseElement());
    }
    skipNewlines();
    return args;
  }

  /** An array element or call argument: an expression, or `...expression` spread into place. */
  function parseElement() {
    if (match(T.SPREAD)) return AST.Spread(parseExpression());
    return parseExpression();
  }

  function parseObjectLiteral() {
    expect(T.LBRACE);
    skipNewlines();
    const properties = [];

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      // Key can be a string, an identifier, or a reserved keyword
      // (e.g. { profile: ... }, { type: ... }).
      // `...other`: its properties spread in here.
      if (match(T.SPREAD)) {
        properties.push({ key: null, value: AST.Spread(parseExpression()) });
        skipNewlines();
        if (!match(T.COMMA)) break;
        skipNewlines();
        continue;
      }
      let key;
      const keyTok = current();
      if (peek() === T.STRING) {
        key = advance().value;
      } else if (peek() === T.IDENT || isKeywordType(peek())) {
        key = advance().value;
      } else {
        error('Expected property name');
        break;
      }

      // Shorthand `{ fetchImage }` is `{ fetchImage: fetchImage }` — only for a
      // plain name (a string or reserved word cannot be a variable).
      if (keyTok.type === T.IDENT && peek() !== T.COLON &&
          (peek() === T.COMMA || peek() === T.RBRACE || peek() === T.NEWLINE || peek() === T.COMMENT)) {
        properties.push({ key, value: AST.Identifier(key) });
        skipNewlines();
        if (!match(T.COMMA)) break;
        skipNewlines();
        continue;
      }

      expect(T.COLON, "Expected ':' after property name");
      skipNewlines();
      const value = parseExpression();
      properties.push({ key, value });

      skipNewlines();
      if (!match(T.COMMA)) break;
      skipNewlines();
    }

    expect(T.RBRACE, "Expected '}' to close object");
    return AST.ObjectLiteral(properties);
  }

  function parseArrayLiteral() {
    expect(T.LBRACKET);
    skipNewlines();
    const elements = [];

    while (peek() !== T.RBRACKET && peek() !== T.EOF) {
      elements.push(parseElement());
      skipNewlines();
      if (!match(T.COMMA)) break;
      skipNewlines();
    }

    expect(T.RBRACKET, "Expected ']' to close array");
    return AST.ArrayLiteral(elements);
  }

  // --- Persona Declaration ---

  // An item type or ref is any word, keyword or not: `area`, `test` and `for`
  // are ordinary names inside a persona. Recovery from anything else must
  // advance, or the block's loop sees the same token for ever (a keyword ref
  // used to hang the parser).
  function personaWord() {
    return peek() === T.IDENT || isKeywordType(peek());
  }

  function personaRecover() {
    const at = pos;
    synchronize();
    if (pos === at && peek() !== T.EOF) advance();
  }

  function parsePersona() {
    expect('persona');
    const name = expect(T.STRING, 'Expected persona name string').value;
    expect(T.LBRACE, "Expected '{' after persona name");
    skipNewlines();

    const items = [];
    const links = [];

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === T.COMMENT) {
        advance();
        continue;
      }

      // An item type (board, list, card, … — the vocabulary is the
      // compile's personaTypes, checked after parsing) or `link`.
      if (!personaWord()) {
        error(`Expected an item type or 'link' inside persona block, got '${peekValue()}'`);
        personaRecover();
        continue;
      }

      if (peekValue() === 'link') {
        links.push(parsePersonaLink());
      } else {
        items.push(parsePersonaItem());
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close persona");

    return AST.PersonaDecl(name, items, links);
  }

  function parsePersonaItem() {
    const itemType = advance().value; // board, list, or card
    const title = expect(T.STRING, `Expected title string after '${itemType}'`).value;

    // Optional description in parentheses: ("description text")
    let description = '';
    if (peek() === T.LPAREN) {
      advance();
      description = expect(T.STRING, 'Expected description string').value;
      expect(T.RPAREN, "Expected ')' after description");
    }

    // Optional ref alias: as refname
    let ref = null;
    if (peek() === 'as') {
      advance();
      if (personaWord()) ref = advance().value;
      else error('Expected ref name after "as"');
    }

    // Optional tags: @tag1 @tag2
    const tags = [];
    while (peek() === T.TAG) {
      tags.push(advance().value);
    }

    // Optional fields: with { status: "Open", … } — passed to the create call
    let fields = null;
    if (peek() === 'with' && (tokens[pos + 1] || {}).type === T.LBRACE) {
      advance(); // 'with'
      fields = parseExpression();
    }

    // Optional children block: { ... }
    const children = [];
    skipNewlines();
    if (peek() === T.LBRACE) {
      advance();
      skipNewlines();
      while (peek() !== T.RBRACE && peek() !== T.EOF) {
        skipNewlines();
        if (peek() === T.RBRACE) break;
        if (peek() === T.COMMENT) { advance(); continue; }
        if (personaWord()) {
          children.push(parsePersonaItem());
        } else {
          error(`Expected item type inside persona block, got '${peekValue()}'`);
          personaRecover();
        }
        skipNewlines();
      }
      expect(T.RBRACE, "Expected '}' to close item children");
    }

    return AST.PersonaItem(itemType, title, { description, ref, tags, fields, children });
  }

  function parsePersonaLink() {
    advance(); // consume 'link'
    const title = expect(T.STRING, "Expected title string after 'link'").value;

    // from refname — 'from' may be a keyword token or an ident
    if (peek() !== 'from' && !(peek() === T.IDENT && peekValue() === 'from')) {
      error("Expected 'from' after link title");
    } else {
      advance();
    }
    const fromRef = personaWord() ? advance().value : (error('Expected ref name after "from"'), '');

    // to refname
    if (peek() !== T.IDENT || peekValue() !== 'to') {
      error("Expected 'to' after from ref");
    } else {
      advance();
    }
    const toRef = personaWord() ? advance().value : (error('Expected ref name after "to"'), '');

    return AST.PersonaLink(title, fromRef, toRef);
  }

  // --- Step Definition ---

  function parseStepDef() {
    expect('step');
    const name = expect(T.STRING, 'Expected step name string').value;

    // Optional parameter list
    const params = [];
    if (match(T.LPAREN)) {
      if (peek() !== T.RPAREN) {
        params.push(expect(T.IDENT, 'Expected parameter name').value);
        while (match(T.COMMA)) {
          skipNewlines();
          params.push(expect(T.IDENT, 'Expected parameter name').value);
        }
      }
      expect(T.RPAREN, "Expected ')' after parameters");
    }

    const body = parseBlock();
    return AST.StepDef(name, params, body);
  }

  // --- Scenario ---

  function parseScenario() {
    expect('scenario');
    const name = expect(T.STRING, 'Expected scenario name string').value;

    // `with config { … }` / `with flags { … }` may appear before OR after the
    // data-driven `with (…)` clause; both loops feed the same accumulator.
    let scenarioConfigOverrides = null;
    let scenarioFlagOverrides = null;
    const applyScenarioOverride = (o) => {
      if (!o) return;
      if (o.kind === 'config') {
        if (scenarioConfigOverrides) error(`Scenario "${name}" declares 'with config' twice`);
        scenarioConfigOverrides = o.object;
      } else {
        if (scenarioFlagOverrides) error(`Scenario "${name}" declares 'with flags' twice`);
        scenarioFlagOverrides = o.object;
      }
    };
    const parseScenarioOverrides = () => {
      for (;;) {
        const o = parseWithOverride();
        if (!o) break;
        applyScenarioOverride(o);
        skipNewlines();
      }
    };
    parseScenarioOverrides();

    // Optional action IDs: scenario "name" [action-id, ...]
    //
    // Unambiguous against the data-row list below even though both use `[`: a
    // data row always opens with `(`, and an action id never does. The ids come
    // FIRST so `scenario "x" [a, b] with (p) [(1)]` reads left to right.
    const actionIds = [];
    if (peek() === T.LBRACKET && (tokens[pos + 1] || {}).type !== T.LPAREN) {
      advance(); // '['
      skipNewlines();
      if (peek() !== T.RBRACKET) {
        actionIds.push(parseActionId());
        while (match(T.COMMA)) {
          skipNewlines();
          if (peek() === T.RBRACKET) break;
          actionIds.push(parseActionId());
          skipNewlines();
        }
      }
      skipNewlines();
      expect(T.RBRACKET, "Expected ']' after scenario action IDs");
      skipNewlines();
    }

    // Optional data-driven: scenario "name" with (param, ...) [(val, ...), ...]
    //
    // The `(` lookahead matters: `with config { … }` / `with flags { … }` share
    // the keyword and are parsed below. Without it the data branch consumed the
    // `with` and then demanded a '(' it was never going to get.
    let dataParams = [];
    let dataRows = [];
    if (peek() === 'with' && (tokens[pos + 1] || {}).type === T.LPAREN) {
      advance(); // consume 'with'
      expect(T.LPAREN, "Expected '(' after 'with'");
      if (peek() !== T.RPAREN) {
        dataParams.push(expect(T.IDENT, 'Expected parameter name').value);
        while (match(T.COMMA)) {
          skipNewlines();
          dataParams.push(expect(T.IDENT, 'Expected parameter name').value);
        }
      }
      expect(T.RPAREN, "Expected ')' after data parameters");
      skipNewlines();

      // Parse rows: [(expr, ...), ...]
      expect(T.LBRACKET, "Expected '[' for data rows");
      skipNewlines();
      while (peek() !== T.RBRACKET && peek() !== T.EOF) {
        expect(T.LPAREN, "Expected '(' to start data row");
        skipNewlines();
        const row = [];
        if (peek() !== T.RPAREN) {
          row.push(parseExpression());
          while (match(T.COMMA)) {
            skipNewlines();
            if (peek() === T.RPAREN) break;
            row.push(parseExpression());
          }
        }
        skipNewlines();
        expect(T.RPAREN, "Expected ')' to close data row");
        dataRows.push(row);
        skipNewlines();
        match(T.COMMA);
        skipNewlines();
      }
      expect(T.RBRACKET, "Expected ']' to close data rows");
      skipNewlines();
    }

    // A cross-cutting scenario needs environment variation at least as much as a
    // suite does (a rate limit, a feature flag), and the compiler owns the
    // restore either way.
    parseScenarioOverrides();

    expect(T.LBRACE, "Expected '{' after scenario name");
    skipNewlines();

    const stateVars = [];
    const clauses = [];
    const stubDecls = [];
    let after = null;
    let lastKind = null;

    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      // Stall detection: if position hasn't advanced, force-skip to prevent infinite loop
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;

      // Collect tags on clauses (attach to next scenario clause — not used yet but parsed)
      const tags = parseTags();

      if (peek() === 'state') {
        const decl = parseStateDecl();
        stateVars.push(...decl.vars);
      } else if (peek() === 'given' || peek() === 'when' || peek() === 'then') {
        const clause = parseScenarioClause();
        lastKind = clause.kind;
        clauses.push(clause);
      } else if (peek() === 'expect' || peek() === 'should') {
        // Aliases for 'then'
        advance();
        const clause = parseScenarioClauseWithKind('then');
        lastKind = 'then';
        clauses.push(clause);
      } else if (peek() === T.AND_KW) {
        // 'and' reuses lastKind
        advance();
        if (!lastKind) {
          error("'and' must follow a given, when, or then clause");
          lastKind = 'then'; // fallback
        }
        const clause = parseScenarioClauseWithKind(lastKind);
        clauses.push(clause);
      } else if (peek() === 'run') {
        advance(); // consume 'run'
        if (peek() === 'scenario') {
          advance(); // consume 'scenario'
          const scenarioName = expect(T.STRING, 'Expected scenario name string after "run scenario"').value;
          clauses.push(AST.RunScenario(scenarioName));
        } else {
          error("Expected 'scenario' after 'run'");
        }
      } else if (peek() === 'as') {
        clauses.push(parseAsBlock());
      } else if (peek() === 'stub') {
        stubDecls.push(parseStubDecl());
      } else if (peek() === 'background') {
        // Background block inside a scenario — treat as a 'given' clause with setup body
        const bg = parseBackground();
        clauses.unshift(AST.ScenarioClause('given', { description: 'background', body: bg.body }));
      } else if (peek() === 'after') {
        after = parseHook('after');
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' inside scenario`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close scenario");

    return AST.Scenario(name, { clauses, after, stateVars, actionIds, dataParams, dataRows, stubDecls, configOverrides: scenarioConfigOverrides, flagOverrides: scenarioFlagOverrides });
  }

  function parseScenarioClause() {
    const kind = advance().value; // 'given', 'when', or 'then'
    return parseScenarioClauseWithKind(kind);
  }

  function parseScenarioClauseWithKind(kind) {
    // Persona seed: given persona "name"
    if (peek() === 'persona') {
      advance(); // consume 'persona'
      const personaName = expect(T.STRING, 'Expected persona name string after "persona"').value;
      return AST.ScenarioClause(kind, { personaName });
    }

    // Step reference: given "step name" (arg1, arg2)
    if (peek() === T.STRING) {
      const stepName = advance().value;
      const args = [];
      if (match(T.LPAREN)) {
        skipNewlines();
        if (peek() !== T.RPAREN) {
          args.push(parseExpression());
          while (match(T.COMMA)) {
            skipNewlines();
            if (peek() === T.RPAREN) break;
            args.push(parseExpression());
          }
        }
        skipNewlines();
        expect(T.RPAREN, "Expected ')' after step arguments");
      }
      return AST.ScenarioClause(kind, { stepName, args });
    }

    // Inline body: given { ... }
    if (peek() === T.LBRACE) {
      const body = parseBlock();
      return AST.ScenarioClause(kind, { body });
    }

    error(`Expected step name string or '{' after '${kind}'`);
    return AST.ScenarioClause(kind, {});
  }

  // --- As block (cross-user) ---

  function parseAsBlock() {
    expect('as');
    const label = expect(T.STRING, 'Expected user label string after "as"').value;
    expect(T.LBRACE, "Expected '{' after as label");
    skipNewlines();

    const asClauses = [];
    let lastKind = null;

    let lastPos = -1;
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      // Stall detection
      const curPos = pos;
      if (curPos === lastPos) { advance(); continue; }
      lastPos = curPos;

      if (peek() === 'given' || peek() === 'when' || peek() === 'then') {
        const clause = parseScenarioClause();
        lastKind = clause.kind;
        asClauses.push(clause);
      } else if (peek() === 'expect' || peek() === 'should') {
        advance();
        const clause = parseScenarioClauseWithKind('then');
        lastKind = 'then';
        asClauses.push(clause);
      } else if (peek() === T.AND_KW) {
        advance();
        if (!lastKind) {
          error("'and' must follow a given, when, or then clause");
          lastKind = 'then';
        }
        const clause = parseScenarioClauseWithKind(lastKind);
        asClauses.push(clause);
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' inside as block`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close as block");

    return AST.AsBlock(label, asClauses);
  }

  // --- Stub declaration ---

  function parseStubDecl() {
    expect('stub');
    const stubType = expect(T.STRING, 'Expected stub type string').value;
    expect('as', "Expected 'as' after stub type");
    const varName = expect(T.IDENT, 'Expected variable name after "as"').value;
    return AST.StubDecl(stubType, varName);
  }

  // --- Test Plan ---

  function parseTestPlan() {
    expect('testplan');
    const name = expect(T.STRING, "Expected test plan name string after 'testplan'").value;
    expect(T.LBRACE, "Expected '{' after testplan name");
    skipNewlines();

    const areas = [];
    const cohorts = [];
    let deploy = null;
    let teardown = null;

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === 'area') {
        areas.push(parseAreaDecl());
      } else if (peek() === 'cohort') {
        cohorts.push(parseCohortDecl());
      } else if (peek() === 'deploy') {
        deploy = parseDeployBlock();
      } else if (peek() === 'teardown') {
        teardown = parseTeardownBlock();
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' in testplan, expected 'area', 'cohort', 'deploy', or 'teardown'`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close testplan");

    return AST.TestPlanDecl(name, { areas, cohorts, deploy, teardown });
  }

  function parseAreaDecl() {
    expect('area');
    const name = expect(T.STRING, "Expected area name string").value;
    expect(T.LBRACE, "Expected '{' after area name");
    skipNewlines();

    const testCases = [];
    let description = '';

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === 'testcase') {
        testCases.push(parseTestCaseDecl());
      } else if (peek() === T.IDENT && peekValue() === 'description') {
        advance();
        expect(T.COLON, "Expected ':' after 'description'");
        description = expect(T.STRING, 'Expected description string').value;
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' in area, expected 'testcase' or 'description'`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close area");

    return AST.AreaDecl(name, { description, testCases });
  }

  function parseTestCaseDecl() {
    expect('testcase');
    const title = expect(T.STRING, "Expected test case title string").value;
    expect(T.LBRACE, "Expected '{' after testcase title");
    skipNewlines();

    let priority = 'medium';
    let steps = [];
    let expected = '';
    let scenario = null;
    const tags = [];

    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === T.IDENT || peek() === 'scenario') {
        const key = advance().value;
        expect(T.COLON, `Expected ':' after '${key}'`);

        if (key === 'priority') {
          priority = expect(T.STRING, 'Expected priority string').value;
        } else if (key === 'steps') {
          steps = parseArrayOfStrings();
        } else if (key === 'expected') {
          expected = expect(T.STRING, 'Expected expected result string').value;
        } else if (key === 'scenario') {
          scenario = expect(T.STRING, 'Expected scenario ref string').value;
        } else if (key === 'tags') {
          const tagValues = parseArrayOfStrings();
          tags.push(...tagValues);
        }
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' in testcase`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close testcase");

    return AST.TestCaseDecl(title, { priority, steps, expected, scenario, tags });
  }

  function parseArrayOfStrings() {
    expect(T.LBRACKET, "Expected '['");
    const items = [];
    skipNewlines();
    while (peek() !== T.RBRACKET && peek() !== T.EOF) {
      if (peek() === T.STRING) {
        items.push(advance().value);
      } else {
        error(`Expected string in array, got '${peekValue()}'`);
        advance();
      }
      if (peek() === T.COMMA) advance();
      skipNewlines();
    }
    expect(T.RBRACKET, "Expected ']'");
    return items;
  }

  function parseCohortDecl() {
    expect('cohort');
    const name = expect(T.STRING, "Expected cohort name string").value;
    expect(T.LBRACE, "Expected '{' after cohort name");
    skipNewlines();

    const provisions = [];
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      if (peek() === 'provision') {
        provisions.push(parseProvisionBlock());
      } else if (peek() === T.COMMENT) {
        advance();
      } else {
        error(`Unexpected '${peekValue()}' in cohort, expected 'provision'`);
        synchronize();
      }
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}' to close cohort");

    return AST.CohortDecl(name, provisions);
  }

  function parseProvisionBlock() {
    expect('provision');
    const properties = parseObjectBody();
    return AST.ProvisionBlock(properties);
  }

  function parseDeployBlock() {
    expect('deploy');
    const properties = parseObjectBody();
    return AST.DeployBlock(properties);
  }

  function parseTeardownBlock() {
    expect('teardown');
    const properties = parseObjectBody();
    return AST.TeardownBlock(properties);
  }

  function parseObjectBody() {
    expect(T.LBRACE, "Expected '{'");
    skipNewlines();
    const properties = {};
    while (peek() !== T.RBRACE && peek() !== T.EOF) {
      skipNewlines();
      if (peek() === T.RBRACE) break;

      // Accept identifiers and keywords as property keys
      const keyToken = advance();
      const key = keyToken.value;
      expect(T.COLON, `Expected ':' after property key '${key}'`);

      // Parse value: string, number, boolean, or array
      if (peek() === T.STRING) {
        properties[key] = advance().value;
      } else if (peek() === T.NUMBER) {
        properties[key] = advance().value;
      } else if (peek() === T.TRUE) {
        advance();
        properties[key] = true;
      } else if (peek() === T.FALSE) {
        advance();
        properties[key] = false;
      } else if (peek() === T.LBRACKET) {
        properties[key] = parseArrayOfStrings();
      } else {
        error(`Expected value after '${key}:'`);
        advance();
      }

      if (peek() === T.COMMA) advance();
      skipNewlines();
    }
    expect(T.RBRACE, "Expected '}'");
    return properties;
  }

  // --- Entry point ---
  return parseDocument();
}

module.exports = { parse, ParseError };
