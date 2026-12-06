'use strict';
/**
 * ikt-tools/runtime/junit — per-test durations from JUnit XML reports.
 *
 * Gradle (build/test-results), pytest (--junitxml), jest (jest-junit), vitest (--reporter=junit),
 * and xcodebuild via xcpretty / trainer all write the same <testcase name classname time> shape.
 * A tier lists where its reports land (`junit: ['android/app/build/test-results/**\/*.xml']`); the
 * engine reads the files written while the tier ran, so each test's time goes into the history.
 */
const fs = require('fs');
const path = require('path');

/** Expand a glob relative to `root`: `**` = any depth, `*` = within one segment. */
function expandGlob(root, pattern) {
  const parts = pattern.split('/').filter(Boolean);
  const out = [];
  const walk = (dir, i) => {
    if (i === parts.length) { out.push(dir); return; }
    const part = parts[i];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (part === '**') {
      walk(dir, i + 1);
      for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(path.join(dir, e.name), i);
      return;
    }
    const re = new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);
    for (const e of entries) if (re.test(e.name)) walk(path.join(dir, e.name), i + 1);
  };
  walk(path.resolve(root), 0);
  return [...new Set(out)].filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`));
  return m ? m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
};

/**
 * Test cases in one JUnit XML document: [{ id, durationMs, status, suite, name, ids? }].
 * `ids` is a test's [ids] when the report carries them as
 * <property name="ikt.ids" value="a,b"/> (IKT's Python runners write that).
 */
function parseJunit(xml) {
  const cases = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m;
  while ((m = re.exec(xml))) {
    const tag = `<testcase${m[1]}>`;
    const body = m[3] || '';
    const name = attr(tag, 'name') || '?';
    const cls = attr(tag, 'classname');
    const time = parseFloat(attr(tag, 'time'));
    const status = /<(failure|error)\b/.test(body) ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass';
    const c = { id: cls ? `${cls} › ${name}` : name, durationMs: Number.isFinite(time) ? Math.round(time * 1000) : null, status, suite: cls, name };
    const prop = body.match(/<property\b[^>]*\bname\s*=\s*"ikt\.ids"[^>]*>/);
    if (prop) c.ids = (attr(prop[0], 'value') || '').split(',').map((s) => s.trim()).filter(Boolean);
    cases.push(c);
  }
  return cases;
}

/** Every test case in the reports matching `globs` that were written at or after `sinceMs`. */
function collect(root, globs, sinceMs = 0) {
  const tests = [];
  for (const g of [].concat(globs || [])) {
    for (const f of expandGlob(root, g)) {
      try {
        if (fs.statSync(f).mtimeMs + 1000 < sinceMs) continue;   // a report from an earlier run
        // Only what the run history keeps: id, duration, status.
        tests.push(...parseJunit(fs.readFileSync(f, 'utf8')).map(({ id, durationMs, status }) => ({ id, durationMs, status })));
      } catch { /* unreadable report: no timings, never a failure */ }
    }
  }
  return tests;
}

module.exports = { expandGlob, parseJunit, collect };
