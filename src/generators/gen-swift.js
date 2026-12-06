'use strict';

// gen-swift — compiles IKT `unit` suites (pure in-process function assertions) to XCTest.
// Authored once in .ikt, generated to Swift here and Kotlin/JUnit in gen-kotlin — the same intent,
// both platforms (the "extend the framework, don't work around it" principle applied to native unit tests).

function pascal(name) {
  return name.split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Unit';
}

// A test name → an XCTest method identifier (must start with "test").
function funcName(name) {
  const cleaned = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return 'test_' + (cleaned || 'case');
}

// Swift infers numeric types from context, so we emit the bare literal (dropping any `f` suffix).
function lit(l) {
  if (!l) return '';
  if (l.kind === 'string') return JSON.stringify(l.text);
  if (l.kind === 'bool') return l.text;
  return l.text.replace(/[fF]$/, '');
}

function call(type, e) {
  const args = e.args.map(a => (a.label ? `${a.label}: ${lit(a.lit)}` : lit(a.lit))).join(', ');
  return `${type}.${e.method}(${args})`;
}

function assertLine(type, e) {
  const c = call(type, e);
  if (!e.op) return `        XCTAssertTrue(${c})`;                      // truthy Bool
  const exp = lit(e.expected);
  if (e.op === '==') {
    return e.eps
      ? `        XCTAssertEqual(${c}, ${exp}, accuracy: ${lit(e.eps)})`
      : `        XCTAssertEqual(${c}, ${exp})`;
  }
  if (e.op === '!=') return `        XCTAssertNotEqual(${c}, ${exp})`;
  return `        XCTAssertTrue(${c} ${e.op} ${exp})`;                  // < > <= >=
}

function generateUnit(ast, options = {}) {
  const suites = ast.unitSuites || [];
  const module = options.module || 'App';
  const note = options.headerNote
    || `Auto-generated from ${options.sourceName || 'an .ikt file'} by ikt-tools (gen-swift). DO NOT EDIT — edit the .ikt and regenerate.`;
  const lines = [];
  lines.push(`// ${note}`);
  lines.push('import XCTest');
  lines.push(`@testable import ${module}`);
  lines.push('');
  for (const s of suites) {
    const type = s.swiftType || s.name;
    lines.push(`final class ${pascal(s.name)}GeneratedTests: XCTestCase {`);
    s.tests.forEach((t, i) => {
      if (i > 0) lines.push('');
      // XCTest have no place for a test's [ids]: a comment, for a reader.
      if ((t.actionIds || []).length) lines.push(`    // covers: ${t.actionIds.join(', ')}`);
      lines.push(`    func ${funcName(t.name)}() {`);
      for (const e of t.expectations) lines.push(assertLine(type, e));
      lines.push('    }');
    });
    lines.push('}');
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = { generateUnit };
