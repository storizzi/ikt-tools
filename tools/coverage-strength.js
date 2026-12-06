'use strict';
/**
 * ikt-tools/tools/coverage-strength — reading .ikt SOURCES for what each test
 * covers and how strongly it checks it. Used by tools/coverage (`ikt coverage`).
 *
 * WHAT IT FINDS
 * -------------
 * Every `test "…" [ids] { … }` (in a suite or a unit) and `scenario "…" [ids] { … }`
 * is a BLOCK: its file and line, its container (the suite or unit around it; a
 * scenario is its own container), its name, its ids, and an ordered list of EVENTS
 * in its body — calls to catalogued actions, assertions, and step clauses
 * (`given "…"`, `when "…"`, …), which are expanded in place from the `step "…"`
 * definitions found in any of the sources. The ids are only ever read from the
 * bracket straight after a test's or scenario's name, so an array literal
 * elsewhere is never mistaken for a tag.
 *
 * TAGGED IS NOT TESTED
 * --------------------
 * A tag says a test is ABOUT something; it does not say the test checks it.
 *
 *   test "the summary" [todos-summary] {
 *     res = client.todos.todosSummary()
 *     assert.isObject(res)              # passes for {}, for { error }, for anything
 *   }
 *
 * So each block is also judged for STRENGTH. The rules are deliberately simple, so a
 * reader can predict the verdict:
 *
 *  - A STRONG assertion can fail for a wrong value: equal / strictEqual / deepEqual
 *    (and their `not` forms), statusError, shape / shapeExact, includes /
 *    notIncludes, greaterThan / lessThan (and OrEqual), match, lengthOf;
 *    `assert.ok(expr)` / `isTrue` when expr compares something (`===`, `<`,
 *    `.includes(…)`, `!obj.field`) or calls a predicate (`ok(fits(x))`, not on
 *    `client.` / `ctx.`); `isFalse` / `notOk` of a call or a field; a call named in
 *    `strongCalls` (by default `mongo.assert*`, `store.assert*`, the waits of
 *    `browser.*` and `screen.*` for text, a role or a gone element); a WebSocket
 *    `expect sock { … }`; a native unit's `expect <Type> fn(…)`.
 *  - A WEAK assertion only proves something came back: ok(value), isObject,
 *    isArray, hasProperty, notEmpty, every / some, a comparison with null /
 *    undefined, a `typeof`, `.length >= 1` / `> 0`, `>= 0`.
 *  - An assertion inside `if state.… {` or inside a bare `try { }` (no catch) is
 *    CONDITIONAL and counts as weak: the first can be skipped, the second swallows
 *    its own failure. Calls and assertions in a scenario's `after { }` and in a bare
 *    `try { }` are cleanup and ignored.
 *
 * Two ways a block can be strong for an id:
 *
 *  - CALLS (an action catalog: each entry has a client method, by default the
 *    camelCase of its id, `todos-create` → `todosCreate`): the block calls it and
 *    the call is VERIFIED — a strong assertion follows before the next call to a
 *    different WRITE action (an entry whose `method` is not GET), so `create → get
 *    → assert.equal` verifies the create through its read-back; or a later strong
 *    assertion reads the name the call's result was assigned to. A call inside
 *    `assert.throws { } catch (e) { … }`, or a `try` whose catch pins an exact
 *    status, is a REFUSAL check: on its own it makes the verdict `refusal-only`.
 *    A block tagged with an action it never calls is weak for it ("tag only").
 *  - ASSERTIONS (anything without a client method — a feature registry's entries):
 *    the block holds at least one unconditional strong assertion.
 *
 * App-specific shapes are options, never built in: `strongCalls` (more call names
 * that are assertions), `rawCalls` (regexes, one capture group = an action id, for
 * a call that names its action in a string rather than through a client method).
 */
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Text preparation: comments stripped, string CONTENTS blanked (same length, so
// every offset maps back to the original source).
// ---------------------------------------------------------------------------

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') { quote = ch; continue; }
    if (ch === '#') return line.slice(0, i) + ' '.repeat(line.length - i);
  }
  return line;
}

function blankStrings(text) {
  let quote = null;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { out += text[i + 1] === '\n' ? ' \n' : '  '; i++; continue; }
      if (ch === quote) { quote = null; out += ch; continue; }
      out += ch === '\n' ? '\n' : ' ';
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

/** { S: source without comments, B: S with string contents blanked }. */
function prepare(source) {
  const S = source.split('\n').map(stripComment).join('\n');
  return { S, B: blankStrings(S) };
}

/** Index of the bracket matching the one at `open` in blanked text, or -1. */
function matchBracket(B, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const o = B[open];
  const c = pairs[o];
  let depth = 0;
  for (let i = open; i < B.length; i++) {
    if (B[i] === o) depth++;
    else if (B[i] === c) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

const skipWs = (B, i) => { while (i < B.length && /\s/.test(B[i])) i++; return i; };

function lineOf(text, pos) {
  let n = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

// ---------------------------------------------------------------------------
// Blocks: test / scenario / step declarations, their ids and bodies.
// ---------------------------------------------------------------------------

const ID_ITEM = /^(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z_][\w-]*)$/;

/** The ids in a bracket's inner text (from S), or null when it is not an id list. */
function idList(inner) {
  const items = inner.split(',').map((t) => t.trim()).filter(Boolean);
  if (!items.length) return [];
  if (!items.every((t) => ID_ITEM.test(t))) return null;
  return items.map((t) => t.replace(/^["']|["']$/g, ''));
}

/** `suite name {` / `unit "name" {` ranges, for naming a test's container. */
function findContainers(S, B) {
  const out = [];
  const re = /(^|\n)[ \t]*(suite|unit)[ \t]+("|[A-Za-z_])/g;
  let m;
  while ((m = re.exec(B)) !== null) {
    const nameStart = m.index + m[0].length - 1;
    let name;
    let i;
    if (B[nameStart] === '"') {
      const end = B.indexOf('"', nameStart + 1);
      if (end < 0) continue;
      name = S.slice(nameStart + 1, end);
      i = end + 1;
    } else {
      const id = /^[A-Za-z_][\w.-]*/.exec(B.slice(nameStart));
      name = id[0];
      i = nameStart + name.length;
    }
    const open = B.indexOf('{', i);
    if (open < 0) continue;
    // Only what may sit between the name and the body: whitespace, `with config { … }`.
    const between = B.slice(i, open);
    if (/[^\s]/.test(between) && !/^\s*with\b/.test(between)) continue;
    const close = matchBracket(B, open);
    if (close < 0) continue;
    out.push({ kind: m[2], name, start: open, end: close });
  }
  return out;
}

function findBlocks(S, B) {
  const blocks = [];
  const containers = findContainers(S, B);
  const declRe = /(^|\n)[ \t]*(?:@[\w-]+[ \t]+)*(test|scenario|step)[ \t]+"/g;
  let m;
  while ((m = declRe.exec(B)) !== null) {
    const kind = m[2];
    const nameStart = m.index + m[0].length;
    const nameEnd = B.indexOf('"', nameStart);
    if (nameEnd < 0) continue;
    const name = S.slice(nameStart, nameEnd);
    let i = nameEnd + 1;
    let ids = [];
    let firstBracket = true;
    let dataDriven = false;
    let bodyOpen = -1;
    for (let guard = 0; guard < 50 && i < B.length; guard++) {
      i = skipWs(B, i);
      const ch = B[i];
      if (ch === '[') {
        const close = matchBracket(B, i);
        if (close < 0) break;
        const list = firstBracket ? idList(S.slice(i + 1, close)) : null;
        if (list && !(kind === 'scenario' && B.slice(i + 1, close).trim().startsWith('('))) ids = list;
        firstBracket = false;
        i = close + 1;
      } else if (ch === '(') {
        const close = matchBracket(B, i);
        if (close < 0) break;
        i = close + 1;
      } else if (B.startsWith('with', i) && /\s/.test(B[i + 4] || '')) {
        let j = skipWs(B, i + 4);
        if (B.startsWith('config', j) || B.startsWith('flags', j)) {
          j = skipWs(B, j + (B.startsWith('config', j) ? 6 : 5));
          if (B[j] !== '{') break;
          const close = matchBracket(B, j);
          if (close < 0) break;
          i = close + 1;
        } else {
          if (B[j] === '(') dataDriven = true;
          i = j;
          firstBracket = false;   // after `with (…)` the bracket is the data rows
        }
      } else if (ch === '{') {
        bodyOpen = i;
        break;
      } else {
        break;
      }
    }
    if (bodyOpen < 0) continue;
    const bodyClose = matchBracket(B, bodyOpen);
    if (bodyClose < 0) continue;
    const declPos = m.index + m[1].length;
    let container = null;
    if (kind === 'scenario') container = name;
    else {
      const around = containers.filter((c) => declPos > c.start && declPos < c.end).pop();
      container = around ? around.name : null;
    }
    const unit = kind === 'test' && containers.some((c) => c.kind === 'unit' && declPos > c.start && declPos < c.end);
    blocks.push({ kind, name, ids, container, unit, dataDriven, start: bodyOpen + 1, end: bodyClose, declPos });
    declRe.lastIndex = bodyClose;
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Regions inside a body that change how calls and assertions count.
// ---------------------------------------------------------------------------

/**
 * A status pinned exactly: statusError(e, 404), equal(e.status, 404), e.status === 404,
 * [409, 422].includes(e.status), or captured for a later exact assertion
 * (`refused = e.status` … `assert.equal(refused, 403)`).
 */
const EXACT_STATUS = /statusError\s*\([^,()]+,\s*\d{3}|\.status\s*(?:,|===|==)\s*\d{3}|\d{3}\s*(?:===|==)\s*[\w.]+\.status|\.status\s*,\s*\[|\]\s*\.includes\s*\(\s*[\w.]+\.status|\w+\s*=\s*\w+\.status\b/;
const CODE_PINNED = /\.code\b|\bcode\s*,\s*["']/;

function findRegions(B, start, end) {
  const regions = [];
  const body = B.slice(start, end);
  const kw = /\b(after|before|try|if|assert\.throws)\b/g;
  let m;
  while ((m = kw.exec(body)) !== null) {
    const abs = start + m.index;
    const word = m[1];
    if (abs > 0 && /[.\w]/.test(B[abs - 1])) continue;   // member access: `res.after(`
    let i = abs + word.length;
    if (word === 'assert.throws') {
      const open = B.indexOf('{', i);
      if (open < 0 || open > end) continue;
      const close = matchBracket(B, open);
      if (close < 0) continue;
      const j = skipWs(B, close + 1);
      let catchBody = '';
      if (B.startsWith('catch', j)) {
        const cOpen = B.indexOf('{', j);
        const cClose = cOpen >= 0 ? matchBracket(B, cOpen) : -1;
        if (cClose > 0) catchBody = B.slice(cOpen, cClose + 1);
      }
      regions.push({ type: 'refusal', start: open, end: close, exact: EXACT_STATUS.test(catchBody), code: CODE_PINNED.test(catchBody) });
      continue;
    }
    if (word === 'if') {
      const open = B.indexOf('{', i);
      if (open < 0 || open > end) continue;
      const cond = B.slice(i, open);
      if (cond.includes('\n')) continue;
      if (/\bstate\.\w+/.test(cond)) {
        const close = matchBracket(B, open);
        if (close > 0) regions.push({ type: 'guard', start: open, end: close });
      }
      continue;
    }
    i = skipWs(B, i);
    if (B[i] !== '{') continue;
    const close = matchBracket(B, i);
    if (close < 0) continue;
    if (word === 'after' || word === 'before') {
      regions.push({ type: 'cleanup', start: i, end: close });
      continue;
    }
    const j = skipWs(B, close + 1);
    if (B.startsWith('catch', j)) {
      const cOpen = B.indexOf('{', j);
      const cClose = cOpen >= 0 ? matchBracket(B, cOpen) : -1;
      const catchBody = cClose > 0 ? B.slice(cOpen, cClose + 1) : '';
      if (EXACT_STATUS.test(catchBody)) regions.push({ type: 'refusal', start: i, end: close, exact: true, code: CODE_PINNED.test(catchBody) });
    } else {
      regions.push({ type: 'swallow', start: i, end: close });
    }
  }
  return regions;
}

const regionsAt = (regions, pos) => regions.filter((r) => pos > r.start && pos < r.end);

// ---------------------------------------------------------------------------
// Assertions.
// ---------------------------------------------------------------------------

const STRONG_ASSERTS = new Set([
  'equal', 'strictEqual', 'deepEqual', 'deepStrictEqual',
  'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual',
  'statusError', 'shape', 'shapeExact', 'includes', 'notIncludes',
  'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual', 'match', 'lengthOf',
]);

/** Call names (dotted, `*` = any suffix) that are assertions in themselves. */
const DEFAULT_STRONG_CALLS = [
  'mongo.assert*', 'store.assert*',
  'browser.waitForText', 'browser.waitForRole', 'browser.waitForGone',
  'screen.waitForText',
];

function splitArgs(args) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of args) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((a) => a.trim());
}

function okExpressionIsStrong(expr) {
  const e = expr.replace(/\s+/g, ' ').trim();
  if (!e || e === 'true') return false;
  if (/\btypeof\b|Array\.isArray|\binstanceof\b/.test(e)) return false;
  if (/^[\w.[\]?]+\s*(?:!==?|===?)\s*(?:null|undefined)$/.test(e)) return false;   // existence dressed up as a comparison
  if (/^[\w.[\]?]+\s*(?:>=\s*0|>\s*-1)$/.test(e)) return false;
  if (/\.length\s*(?:>=\s*1|>\s*0)$/.test(e)) return false;
  if (/===|!==|==|!=|<=|>=|<|>/.test(e)) return true;
  if (/\.(includes|some|every|startsWith|endsWith|has|test|match)\s*\(/.test(e)) return true;
  if (/^!\s*[\w]+(\??\.[\w]+)*$/.test(e)) return true;              // !res.secret — absence of a specific thing
  // A predicate: ok(fits(x)), ok(rules.isValid(t)) — a call whose answer is the check.
  // A call on client./ctx. is a response, not a predicate.
  if (/^!?\s*[A-Za-z_][\w.]*\(.*\)$/.test(e) && !/^!?\s*(client|ctx)\./.test(e)) return true;
  return false;
}

/** { strong, reason } for the assertion `name` at `pos`. */
function classifyAssertion(B, pos, name) {
  const short = name.slice('assert.'.length);
  const open = B.indexOf('(', pos);
  let args = '';
  if (open >= 0 && open - pos <= name.length + 1) {
    const close = matchBracket(B, open);
    if (close > 0) args = B.slice(open + 1, close);
  }
  const parts = splitArgs(args);
  if (STRONG_ASSERTS.has(short)) {
    if (/\btypeof\b/.test(parts[0] || '')) return { strong: false, reason: `${short}(typeof …)` };
    return { strong: true, reason: short };
  }
  if (short === 'ok' || short === 'isTrue') {
    return okExpressionIsStrong(parts[0] || '') ? { strong: true, reason: 'ok(comparison)' } : { strong: false, reason: 'ok(value)' };
  }
  if (short === 'isFalse' || short === 'notOk') {
    return /\(|\.|===|!==/.test(parts[0] || '') ? { strong: true, reason: short } : { strong: false, reason: short };
  }
  return { strong: false, reason: short };
}

function strongCallRe(patterns) {
  const alts = patterns.map((p) => p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[A-Za-z0-9_]*'));
  return alts.length ? new RegExp(`(?<![\\w.])(${alts.join('|')})\\s*\\(`, 'g') : null;
}

// ---------------------------------------------------------------------------
// Events.
// ---------------------------------------------------------------------------

const STEP_CLAUSE = /(^|\n)[ \t]*(given|when|then|and|but|expect|should)[ \t]+"/g;

function blockEvents(S, B, block, ctx) {
  const regions = findRegions(B, block.start, block.end);
  const events = [];
  const body = B.slice(block.start, block.end);
  const skipped = (rs) => rs.some((r) => r.type === 'cleanup' || r.type === 'swallow');
  const bindingAt = (pos) => {
    const lineStart = B.lastIndexOf('\n', pos) + 1;
    const assigned = /^\s*([A-Za-z_][\w.]*)\s*=(?!=)/.exec(B.slice(lineStart, pos));
    return assigned ? assigned[1] : null;
  };
  const pushCall = (action, pos) => {
    const rs = regionsAt(regions, pos);
    if (skipped(rs)) return;
    const refusal = rs.filter((r) => r.type === 'refusal').pop();
    events.push({ k: 'call', action, pos, binding: bindingAt(pos), refusal: refusal ? { exact: refusal.exact, code: refusal.code } : null });
  };

  let m;
  if (ctx.fnToAction.size) {
    const callRe = /\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    while ((m = callRe.exec(body)) !== null) {
      const action = ctx.fnToAction.get(m[1]);
      if (action) pushCall(action, block.start + m.index);
    }
  }
  // rawCalls: a call that names its action in a string (read from the unblanked source).
  const source = S.slice(block.start, block.end);
  for (const re of ctx.rawCalls) {
    re.lastIndex = 0;
    while ((m = re.exec(source)) !== null) {
      const action = m.slice(1).find(Boolean);
      if (action && ctx.known.has(action)) pushCall(action, block.start + m.index);
      if (!re.global) break;
    }
  }

  const assertAt = (pos, strong, reason, args = '') => {
    const rs = regionsAt(regions, pos);
    if (rs.some((r) => r.type === 'cleanup')) return;
    const conditional = rs.some((r) => r.type === 'guard' || r.type === 'swallow');
    events.push({ k: 'assert', pos, strong: strong && !conditional, conditional, reason, args });
  };
  const argsAt = (pos) => {
    const open = B.indexOf('(', pos);
    const close = open >= 0 ? matchBracket(B, open) : -1;
    return close > 0 ? B.slice(open + 1, close) : '';
  };

  const assertRe = /(?<![\w.])(assert\.[a-zA-Z]+)/g;
  while ((m = assertRe.exec(body)) !== null) {
    const name = m[1];
    if (name === 'assert.throws' || name === 'assert.fail' || name === 'assert.rejects') continue;
    const pos = block.start + m.index;
    const cls = classifyAssertion(B, pos, name);
    assertAt(pos, cls.strong, cls.reason, argsAt(pos));
  }
  if (ctx.strongCalls) {
    ctx.strongCalls.lastIndex = 0;
    while ((m = ctx.strongCalls.exec(body)) !== null) {
      const pos = block.start + m.index;
      assertAt(pos, true, m[1], argsAt(pos));
    }
  }
  // `expect sock { … }` / `expect no sock { … }` (WebSockets) and a native unit's
  // `expect <Type> fn(…)` — but not `expect "step"` or `expect { … }` (a then-block).
  const expectRe = /(^|\n)[ \t]*expect[ \t]+(?=[A-Za-z_])/g;
  while ((m = expectRe.exec(body)) !== null) {
    const pos = block.start + m.index + m[1].length;
    assertAt(pos, true, 'expect');
  }

  STEP_CLAUSE.lastIndex = 0;
  while ((m = STEP_CLAUSE.exec(body)) !== null) {
    const nameStart = block.start + m.index + m[0].length;
    const nameEnd = B.indexOf('"', nameStart);
    if (nameEnd < 0) continue;
    const pos = block.start + m.index + m[1].length;
    if (regionsAt(regions, pos).some((r) => r.type === 'cleanup')) continue;
    events.push({ k: 'step', name: S.slice(nameStart, nameEnd), pos });
  }

  events.sort((a, b) => a.pos - b.pos);
  return events;
}

function expandSteps(events, steps, depth = 0) {
  if (depth > 8) return events;
  const out = [];
  for (const ev of events) {
    if (ev.k !== 'step') { out.push(ev); continue; }
    const def = steps.get(ev.name);
    if (def) out.push(...expandSteps(def.events, steps, depth + 1));
  }
  return out;
}

/**
 * Per called action in one event list: { strong, refusalExact, refusalCode, refusalLoose }.
 */
function judgeCalls(events, writeActions) {
  const verdicts = new Map();
  const get = (id) => {
    if (!verdicts.has(id)) verdicts.set(id, { strong: false, refusalExact: false, refusalCode: false, refusalLoose: false });
    return verdicts.get(id);
  };
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.k !== 'call') continue;
    const v = get(ev.action);
    if (ev.refusal) {
      if (ev.refusal.exact) v.refusalExact = true; else v.refusalLoose = true;
      if (ev.refusal.exact && ev.refusal.code) v.refusalCode = true;
      continue;
    }
    let windowOpen = true;
    const reads = ev.binding ? new RegExp(`(^|[^\\w.])${ev.binding.replace(/\./g, '\\.')}\\b`) : null;
    for (let j = i + 1; j < events.length; j++) {
      const nx = events[j];
      if (nx.k === 'assert') {
        // In the window any strong assertion counts; after it, only one that reads
        // what this call returned (`x = call(…)` … `assert.equal(x.title, …)`).
        if (nx.strong && (windowOpen || (reads && reads.test(nx.args)))) { v.strong = true; break; }
        continue;
      }
      if (nx.k === 'call' && nx.action !== ev.action && writeActions.has(nx.action) && !nx.refusal) {
        windowOpen = false;
        if (!reads) break;
      }
      if (nx.k === 'call' && reads && nx.binding === ev.binding) break;   // the name now means something else
    }
  }
  return verdicts;
}

// ---------------------------------------------------------------------------
// Corpus.
// ---------------------------------------------------------------------------

const toCamelCase = (id) => id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());

/** Every .ikt file under each path (a file is taken as it is), sorted. */
function iktFiles(paths, skipDirs = []) {
  const skip = new Set(skipDirs);
  const out = [];
  const walk = (p) => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isFile()) { out.push(p); return; }
    for (const e of fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(p, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(full); } else if (e.name.endsWith('.ikt')) out.push(full);
    }
  };
  for (const p of paths) walk(p);
  return [...new Set(out)];
}

/**
 * Read the sources and judge every block.
 *
 * @param {object} o
 * @param {string[]} o.files         .ikt files
 * @param {string}   [o.root]        paths in the result are relative to it
 * @param {Array<{id, callName?, method?}>} [o.callable]  entries tests CALL (action catalogs)
 * @param {Set<string>} [o.known]    every id in the catalogs (for rawCalls)
 * @param {string[]} [o.strongCalls] extra call names that are assertions (`*` = any suffix)
 * @param {boolean} [o.defaultStrongCalls=true]
 * @param {Array<string|RegExp>} [o.rawCalls]
 * @returns {{ blocks: Block[], newestMtimeMs: number, files: string[] }}
 *   Block = { file, line, kind: 'test'|'scenario', container, name, ids, unit, dataDriven,
 *             scenario, strongAsserts, judged: Map<id, { strong, refusalExact, refusalCode, refusalLoose }> }
 */
function analyseSources({ files, root = process.cwd(), callable = [], known = new Set(), strongCalls = [], defaultStrongCalls = true, rawCalls = [] }) {
  const fnToAction = new Map();
  const writeActions = new Set();
  for (const a of callable) {
    fnToAction.set(a.callName || toCamelCase(a.id), a.id);
    if (a.method && String(a.method).toUpperCase() !== 'GET') writeActions.add(a.id);
  }
  const ctx = {
    fnToAction,
    known,
    strongCalls: strongCallRe([...(defaultStrongCalls ? DEFAULT_STRONG_CALLS : []), ...strongCalls]),
    rawCalls: rawCalls.map((r) => (r instanceof RegExp ? new RegExp(r.source, r.flags.includes('g') ? r.flags : r.flags + 'g') : new RegExp(r, 'g'))),
  };
  const blocks = [];
  const steps = new Map();
  let newestMtimeMs = 0;
  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, 'utf8');
      newestMtimeMs = Math.max(newestMtimeMs, fs.statSync(file).mtimeMs);
    } catch { continue; }
    const { S, B } = prepare(src);
    const rel = path.relative(root, file) || path.basename(file);
    for (const block of findBlocks(S, B)) {
      block.file = rel;
      block.line = lineOf(S, block.declPos);
      block.events = blockEvents(S, B, block, ctx);
      block.scenario = block.kind === 'scenario';
      if (block.kind === 'step') steps.set(block.name, block);
      else blocks.push(block);
    }
  }
  for (const block of blocks) {
    const events = expandSteps(block.events, steps);
    block.strongAsserts = events.filter((e) => e.k === 'assert' && e.strong).map((e) => e.reason);
    block.weakAsserts = events.filter((e) => e.k === 'assert' && !e.strong).map((e) => e.reason);
    block.judged = judgeCalls(events, writeActions);
    delete block.events;
    delete block.start; delete block.end; delete block.declPos;
  }
  return { blocks, newestMtimeMs, files, steps: [...steps.keys()] };
}

module.exports = {
  analyseSources, iktFiles, prepare, findBlocks, findRegions, classifyAssertion, okExpressionIsStrong,
  judgeCalls, toCamelCase, DEFAULT_STRONG_CALLS, STRONG_ASSERTS,
};
