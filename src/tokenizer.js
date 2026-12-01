'use strict';

// Token type constants
const T = {
  // Keywords
  SUITE: 'suite',
  TEST: 'test',
  BEFORE: 'before',
  AFTER: 'after',
  STATE: 'state',
  IF: 'if',
  ELSE: 'else',
  TRY: 'try',
  STEP: 'step',
  SCENARIO: 'scenario',
  GIVEN: 'given',
  WHEN: 'when',
  THEN: 'then',
  AND_KW: 'and_kw',
  EXPECT: 'expect',
  SHOULD: 'should',
  BACKGROUND: 'background',
  WITH: 'with',
  AS: 'as',
  STUB: 'stub',
  EACH: 'each',
  FOR: 'for',
  CATCH: 'catch',
  PERSONA: 'persona',
  PROFILE: 'profile',
  USE: 'use',
  IMPORT: 'import',
  FROM: 'from',
  RUN: 'run',
  TESTPLAN: 'testplan',
  AREA: 'area',
  TESTCASE: 'testcase',
  COHORT: 'cohort',
  PROVISION: 'provision',
  DEPLOY: 'deploy',
  TEARDOWN: 'teardown',
  TAG: 'tag',
  // Literals
  IDENT: 'ident',
  STRING: 'string',
  NUMBER: 'number',
  TRUE: 'true',
  FALSE: 'false',
  NULL: 'null',
  REGEX: 'regex',
  // Delimiters
  LBRACE: '{',
  RBRACE: '}',
  LBRACKET: '[',
  RBRACKET: ']',
  LPAREN: '(',
  RPAREN: ')',
  COMMA: ',',
  COLON: ':',
  QUESTION: '?',
  DOT: '.',
  SPREAD: '...',
  // Operators
  ASSIGN: '=',
  ARROW: '=>',
  PLUS: '+',
  MINUS: '-',
  STAR: '*',
  SLASH: '/',
  PERCENT: '%',
  COALESCE: '??',
  // Comparison
  EQ: '==',
  NEQ: '!=',
  GTE: '>=',
  LTE: '<=',
  GT: '>',
  LT: '<',
  // Logical
  AND: '&&',
  OR: '||',
  BANG: '!',
  // Bitwise
  BITAND: '&',
  BITOR: '|',
  CARET: '^',
  TILDE: '~',
  SHL: '<<',
  SHR: '>>',
  USHR: '>>>',
  // A character the language has no meaning for (reported by the parser)
  UNKNOWN: 'unknown',
  // Structural
  COMMENT: 'comment',
  NEWLINE: 'newline',
  EOF: 'eof',
};

const KEYWORDS = new Set([
  'suite', 'test', 'before', 'after', 'state', 'if', 'else', 'try', 'catch', 'for',
  'true', 'false', 'null',
  'step', 'scenario', 'given', 'when', 'then',
  'expect', 'should', 'background', 'with', 'as', 'stub', 'each', 'persona',
  'profile', 'use', 'import', 'from', 'run',
  'testplan', 'area', 'testcase', 'cohort', 'provision', 'deploy', 'teardown',
  'unit', 'require',
]);

// 'and' maps to AND_KW (distinct from AND which is '&&')
// Prototype-free on purpose. A plain object literal answers to every name on
// Object.prototype, so `KEYWORD_ALIASES['toString']` returned the inherited
// FUNCTION — truthy — and the tokenizer emitted a token whose *type* was that
// function. Any test that called `.toString()`, `.valueOf()` or read
// `.constructor` failed to parse with a baffling
// "Unexpected token 'toString' (function toString() { [native code] })".
const KEYWORD_ALIASES = Object.assign(Object.create(null), { 'and': T.AND_KW });

function unescapeString(raw) {
  let result = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      switch (next) {
        case 'n': result += '\n'; i++; break;
        case 'r': result += '\r'; i++; break;
        case 't': result += '\t'; i++; break;
        case '\\': result += '\\'; i++; break;
        case '"': result += '"'; i++; break;
        case '\'': result += '\''; i++; break;
        default: result += '\\'; break;
      }
    } else {
      result += raw[i];
    }
  }
  return result;
}

function tokenize(source) {
  const tokens = [];
  let pos = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  function peek() {
    return pos < len ? source[pos] : '';
  }

  function peekAt(offset) {
    const idx = pos + offset;
    return idx < len ? source[idx] : '';
  }

  function advance() {
    const ch = source[pos++];
    if (ch === '\n') { line++; col = 1; } else { col++; }
    return ch;
  }

  // Regex literal or division? Decided the way JavaScript lexers do: by the
  // token before the '/'. After something that ENDS a value — a name, a number,
  // a string, ')' or ']' or '}', true/false/null, a keyword used as a name
  // (`state`, `before`, `after`) — it is division; anywhere else (start of a
  // statement or line, after an operator, '(' ',' '=' ':' '[' '!' '&&' '||' '?',
  // or after `return`/`typeof`/`throw`/…) it starts a regex. A line break
  // counts as "anywhere else": an expression never continues onto a line that
  // begins with '/', so `a\n/ b` never parsed as division to begin with.
  const VALUE_END = new Set([T.IDENT, T.NUMBER, T.STRING, T.RPAREN, T.RBRACKET, T.RBRACE,
    T.TRUE, T.FALSE, T.NULL, T.REGEX, T.STATE, T.BEFORE, T.AFTER]);
  const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'throw', 'delete', 'void', 'in', 'of', 'instanceof', 'case', 'new']);
  function regexAllowed() {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === T.IDENT && REGEX_AFTER_WORD.has(prev.value)) return true;
    return !VALUE_END.has(prev.type);
  }

  // Scan `/pattern/flags` starting at the '/'. The pattern runs to the first
  // unescaped '/' outside a character class (`[^/]` holds a slash), may not
  // span lines, and must not be empty (`//` is no regex). Returns null without
  // consuming anything when there is no well-formed literal here, so the '/'
  // falls back to division and the parser reports it where it stands.
  function scanRegex() {
    let i = pos + 1;
    let inClass = false;
    let pattern = '';
    for (;;) {
      if (i >= len) return null;
      const c = source[i];
      if (c === '\n' || c === '\r') return null;
      if (c === '\\') {
        if (i + 1 >= len || source[i + 1] === '\n') return null;
        pattern += c + source[i + 1];
        i += 2;
        continue;
      }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) break;
      pattern += c;
      i++;
    }
    if (pattern === '') return null;
    i++; // closing '/'
    let flags = '';
    while (i < len && /[a-z]/i.test(source[i])) flags += source[i++];
    while (pos < i) advance();
    return { pattern, flags };
  }

  function addToken(type, value, startLine, startCol) {
    tokens.push({ type, value, line: startLine, column: startCol });
  }

  while (pos < len) {
    const ch = peek();
    const startLine = line;
    const startCol = col;

    // Skip whitespace (not newlines)
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      advance();
      continue;
    }

    // Newlines
    if (ch === '\n') {
      advance();
      while (peek() === '\n' || peek() === '\r') advance();
      addToken(T.NEWLINE, '\n', startLine, startCol);
      continue;
    }

    // Comments: # to end of line
    if (ch === '#') {
      let text = '';
      advance(); // skip #
      while (pos < len && peek() !== '\n') {
        text += advance();
      }
      addToken(T.COMMENT, text.trim(), startLine, startCol);
      continue;
    }

    // Strings: "..." or '...'
    if (ch === '"' || ch === '\'') {
      const quote = advance();
      let raw = '';
      while (pos < len && peek() !== quote) {
        if (peek() === '\\' && pos + 1 < len) {
          raw += advance(); // backslash
          raw += advance(); // escaped char
        } else {
          raw += advance();
        }
      }
      if (pos < len) advance(); // closing quote
      addToken(T.STRING, unescapeString(raw), startLine, startCol);
      continue;
    }

    // Numbers: 42, 3.14, -5, and (for the unit-test grammar) 1e-6 exponents + a 0.4f float suffix.
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(peekAt(1)))) {
      let num = '';
      if (ch === '-') num += advance();
      while (pos < len && /[0-9]/.test(peek())) {
        num += advance();
      }
      if (peek() === '.' && /[0-9]/.test(peekAt(1))) {
        num += advance(); // dot
        while (pos < len && /[0-9]/.test(peek())) {
          num += advance();
        }
      }
      // Scientific notation: e / E, optional sign, digits (e.g. 1e-6, 2.5E3).
      if ((peek() === 'e' || peek() === 'E') &&
          (/[0-9]/.test(peekAt(1)) || ((peekAt(1) === '+' || peekAt(1) === '-') && /[0-9]/.test(peekAt(2))))) {
        num += advance(); // e/E
        if (peek() === '+' || peek() === '-') num += advance();
        while (pos < len && /[0-9]/.test(peek())) num += advance();
      }
      // Optional float suffix (0.4f) — marks the literal as Float (Swift infers it away, Kotlin keeps `f`).
      let isFloat = false;
      if (peek() === 'f' || peek() === 'F') { advance(); isFloat = true; }
      tokens.push({ type: T.NUMBER, value: num, line: startLine, column: startCol, float: isFloat });
      continue;
    }

    // Two-character operators (check before single-char)
    if (ch === '?' && peekAt(1) === '?') {
      advance(); advance();
      addToken(T.COALESCE, '??', startLine, startCol);
      continue;
    }
    // Must precede both '==' and bare '=': otherwise `a => b` scans as an
    // assignment followed by a stray '>', and the parse error lands on the '>'
    // with nothing to suggest an arrow function was intended.
    if (ch === '=' && peekAt(1) === '>') {
      advance(); advance();
      addToken(T.ARROW, '=>', startLine, startCol);
      continue;
    }
    if (ch === '=' && peekAt(1) === '=') {
      advance(); advance();
      addToken(T.EQ, '==', startLine, startCol);
      continue;
    }
    if (ch === '!' && peekAt(1) === '=') {
      advance(); advance();
      addToken(T.NEQ, '!=', startLine, startCol);
      continue;
    }
    if (ch === '>' && peekAt(1) === '=') {
      advance(); advance();
      addToken(T.GTE, '>=', startLine, startCol);
      continue;
    }
    if (ch === '<' && peekAt(1) === '=') {
      advance(); advance();
      addToken(T.LTE, '<=', startLine, startCol);
      continue;
    }
    if (ch === '&' && peekAt(1) === '&') {
      advance(); advance();
      addToken(T.AND, '&&', startLine, startCol);
      continue;
    }
    if (ch === '|' && peekAt(1) === '|') {
      advance(); advance();
      addToken(T.OR, '||', startLine, startCol);
      continue;
    }

    // Bitwise operators. Before these existed the lexer skipped the character,
    // so `x ^ 1` compiled (silently) as `x; 1;` and a test asserting on a
    // flipped byte compared the byte with itself. Shifts come first so `>>=`
    // style input still reads `>>` then `=`.
    if (ch === '>' && peekAt(1) === '>' && peekAt(2) === '>') { advance(); advance(); advance(); addToken(T.USHR, '>>>', startLine, startCol); continue; }
    if (ch === '>' && peekAt(1) === '>') { advance(); advance(); addToken(T.SHR, '>>', startLine, startCol); continue; }
    if (ch === '<' && peekAt(1) === '<') { advance(); advance(); addToken(T.SHL, '<<', startLine, startCol); continue; }
    if (ch === '&') { advance(); addToken(T.BITAND, '&', startLine, startCol); continue; }
    if (ch === '|') { advance(); addToken(T.BITOR, '|', startLine, startCol); continue; }
    if (ch === '^') { advance(); addToken(T.CARET, '^', startLine, startCol); continue; }
    if (ch === '~') { advance(); addToken(T.TILDE, '~', startLine, startCol); continue; }

    // Single-character tokens
    if (ch === '{') { advance(); addToken(T.LBRACE, '{', startLine, startCol); continue; }
    if (ch === '}') { advance(); addToken(T.RBRACE, '}', startLine, startCol); continue; }
    if (ch === '[') { advance(); addToken(T.LBRACKET, '[', startLine, startCol); continue; }
    if (ch === ']') { advance(); addToken(T.RBRACKET, ']', startLine, startCol); continue; }
    if (ch === '(') { advance(); addToken(T.LPAREN, '(', startLine, startCol); continue; }
    if (ch === ')') { advance(); addToken(T.RPAREN, ')', startLine, startCol); continue; }
    if (ch === ',') { advance(); addToken(T.COMMA, ',', startLine, startCol); continue; }
    if (ch === ':') { advance(); addToken(T.COLON, ':', startLine, startCol); continue; }
    // Optional chaining `a?.b` / `a?.b()`: a dot marked optional, so every member
    // chain the parser knows takes it. (`c ? .5 : 1` stays a conditional.) Before
    // the conditional operator existed an unknown '?' was dropped, so `a?.b`
    // compiled — silently — as `a.b`.
    if (ch === '?' && peekAt(1) === '.' && !/[0-9]/.test(peekAt(2) || '')) {
      advance(); advance();
      addToken(T.DOT, '?.', startLine, startCol);
      tokens[tokens.length - 1].optional = true;
      continue;
    }
    // After '??' above: a lone '?' is the conditional operator (a ? b : c).
    if (ch === '?') { advance(); addToken(T.QUESTION, '?', startLine, startCol); continue; }
    // Spread `...x` in an array, an object or a call's arguments.
    if (ch === '.' && peekAt(1) === '.' && peekAt(2) === '.') { advance(); advance(); advance(); addToken(T.SPREAD, '...', startLine, startCol); continue; }
    if (ch === '.') { advance(); addToken(T.DOT, '.', startLine, startCol); continue; }
    if (ch === '=') { advance(); addToken(T.ASSIGN, '=', startLine, startCol); continue; }
    if (ch === '+') { advance(); addToken(T.PLUS, '+', startLine, startCol); continue; }
    // Binary minus. Reached only when '-' is not a negative-number literal
    // (digit follows immediately, handled above) and not a kebab-identifier
    // continuation (handled inside the identifier scanner).
    if (ch === '-') { advance(); addToken(T.MINUS, '-', startLine, startCol); continue; }
    // Multiplicative operators. Comments are '#'-only, so a '/' is never a
    // comment; it is division or (see regexAllowed) a regex literal.
    if (ch === '*') { advance(); addToken(T.STAR, '*', startLine, startCol); continue; }
    // `/` is division after a value, and opens a regex literal anywhere else.
    if (ch === '/') {
      if (regexAllowed()) {
        const re = scanRegex();
        if (re) {
          tokens.push({ type: T.REGEX, value: `/${re.pattern}/${re.flags}`, pattern: re.pattern, flags: re.flags, line: startLine, column: startCol });
          continue;
        }
      }
      advance(); addToken(T.SLASH, '/', startLine, startCol); continue;
    }
    if (ch === '%') { advance(); addToken(T.PERCENT, '%', startLine, startCol); continue; }
    if (ch === '>') { advance(); addToken(T.GT, '>', startLine, startCol); continue; }
    if (ch === '<') { advance(); addToken(T.LT, '<', startLine, startCol); continue; }
    if (ch === '!') { advance(); addToken(T.BANG, '!', startLine, startCol); continue; }

    // Tags: @identifier
    if (ch === '@' && pos + 1 < len && /[a-zA-Z_]/.test(peekAt(1))) {
      advance(); // skip @
      let tag = '';
      while (pos < len && /[a-zA-Z0-9_-]/.test(peek())) {
        tag += advance();
      }
      addToken(T.TAG, tag, startLine, startCol);
      continue;
    }

    // Identifiers and keywords
    // Identifiers allow hyphens (for action IDs like "items-get-root")
    // but hyphen-digit is a negative number, not part of an ident.
    // `$` is a legal identifier character (as in JS). Without it the lexer fell
    // through to the "unknown character — skip" branch, so `doc.$set` silently
    // tokenized as `doc.set` and emitted WRONG code — a real hazard given how
    // much MongoDB-shaped data ($set/$inc/$lte/$type/$in) these tests assert on.
    if (/[a-zA-Z_$]/.test(ch)) {
      let ident = '';
      while (pos < len && /[a-zA-Z0-9_$]/.test(peek())) {
        ident += advance();
      }
      // Consume hyphenated segments: foo-bar-baz. A segment may START with
      // digits only when letters follow them (action ids like "auth-login-2fa",
      // "sms-2fa-verify") — a bare trailing number ("count-2") stays a
      // subtraction so numeric expressions keep working.
      const digitSegment = () => {
        if (peek() !== '-') return false;
        let i = 1;
        while (pos + i < len && /[0-9]/.test(peekAt(i))) i++;
        return i > 1 && pos + i < len && /[a-zA-Z]/.test(peekAt(i));
      };
      while (peek() === '-' && pos + 1 < len && (/[a-zA-Z]/.test(peekAt(1)) || digitSegment())) {
        ident += advance(); // consume -
        while (pos < len && /[a-zA-Z0-9_$]/.test(peek())) {
          ident += advance();
        }
      }
      if (KEYWORD_ALIASES[ident]) {
        addToken(KEYWORD_ALIASES[ident], ident, startLine, startCol);
      } else if (KEYWORDS.has(ident)) {
        addToken(ident, ident, startLine, startCol); // keyword type = its value
      } else {
        addToken(T.IDENT, ident, startLine, startCol);
      }
      continue;
    }

    // A statement-ending ';' is tolerated (JavaScript habit, meaningless here).
    if (ch === ';') { advance(); continue; }
    // Anything else the language has no meaning for. This used to be skipped
    // silently, which is how `^` vanished from expressions and produced wrong
    // but passing code; now the parser reports it where it stands.
    advance();
    addToken(T.UNKNOWN, ch, startLine, startCol);
  }

  addToken(T.EOF, '', line, col);
  return tokens;
}

module.exports = { T, tokenize, KEYWORDS };
