'use strict';

// gen-kotlin — compiles IKT `unit` suites (pure in-process function assertions) to JUnit 4.
// The Kotlin twin of gen-swift: same .ikt intent, idiomatic JUnit output. Kotlin is strict about
// numeric types, so literals are rendered against the `expect <Type>` annotation (Float → `f`,
// Double → ensure a decimal), and argument labels are dropped to positional form.

function pascal(name) {
  return name.split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Unit';
}

function funcName(name) {
  const cleaned = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  return cleaned || 'case_';
}

function simpleName(fqn) {
  const i = fqn.lastIndexOf('.');
  return i >= 0 ? fqn.slice(i + 1) : fqn;
}

// Render a literal for Kotlin. `type` = the value-type context (Double/Float/Long) for return
// values/expected/eps; pass null for call arguments (they carry their own `float` flag from the source).
function lit(l, type) {
  if (!l) return '';
  if (l.kind === 'string') return JSON.stringify(l.text);
  if (l.kind === 'bool') return l.text;
  let t = l.text.replace(/[fF]$/, '');
  const wantFloat = type === 'Float' || (type == null && l.float);
  if (wantFloat) return t + 'f';
  if (type === 'Double') return /[.eE]/.test(t) ? t : t + '.0';   // Kotlin needs a Double, not an Int
  if (type === 'Long') return /[lL]$/.test(t) ? t : t + 'L';
  return t;   // Int / untyped argument
}

function call(type, e) {
  const args = e.args.map(a => lit(a.lit, null)).join(', ');   // positional — labels dropped
  return `${type}.${e.method}(${args})`;
}

function assertLine(type, e) {
  const c = call(type, e);
  if (!e.op) return `        assertTrue(${c})`;                        // truthy Bool
  const vt = e.valueType;
  const floaty = vt === 'Double' || vt === 'Float';
  const exp = lit(e.expected, vt);
  const zeroDelta = vt === 'Float' ? '0.0f' : '0.0';
  if (e.op === '==') {
    if (floaty) return `        assertEquals(${exp}, ${c}, ${e.eps ? lit(e.eps, vt) : zeroDelta})`;
    return `        assertEquals(${exp}, ${c})`;
  }
  if (e.op === '!=') {
    if (floaty) return `        assertNotEquals(${exp}, ${c}, ${e.eps ? lit(e.eps, vt) : zeroDelta})`;
    return `        assertNotEquals(${exp}, ${c})`;
  }
  return `        assertTrue(${c} ${e.op} ${exp})`;                    // < > <= >=
}

function generateUnit(ast, options = {}) {
  const suites = ast.unitSuites || [];
  const pkg = options.package || 'com.example.generated';
  const note = options.headerNote
    || `Auto-generated from ${options.sourceName || 'an .ikt file'} by ikt-tools (gen-kotlin). DO NOT EDIT — edit the .ikt and regenerate.`;
  const lines = [];
  lines.push(`// ${note}`);
  lines.push(`package ${pkg}`);
  lines.push('');
  lines.push('import org.junit.Assert.assertEquals');
  lines.push('import org.junit.Assert.assertNotEquals');
  lines.push('import org.junit.Assert.assertTrue');
  lines.push('import org.junit.Test');
  const imports = new Set();
  for (const s of suites) {
    const kt = s.kotlinType || s.name;
    if (kt.includes('.')) imports.add(kt);
  }
  for (const imp of [...imports].sort()) lines.push(`import ${imp}`);
  lines.push('');
  for (const s of suites) {
    const type = simpleName(s.kotlinType || s.name);
    lines.push(`class ${pascal(s.name)}GeneratedTest {`);
    s.tests.forEach((t, i) => {
      if (i > 0) lines.push('');
      // JUnit have no place for a test's [ids]: a comment, for a reader.
      if ((t.actionIds || []).length) lines.push(`    // covers: ${t.actionIds.join(', ')}`);
      lines.push(`    @Test fun ${funcName(t.name)}() {`);
      for (const e of t.expectations) lines.push(assertLine(type, e));
      lines.push('    }');
    });
    lines.push('}');
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = { generateUnit };
