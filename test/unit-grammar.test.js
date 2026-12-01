'use strict';
// Smoke test for the `unit` grammar + gen-swift / gen-kotlin generators. Proves one .ikt unit suite
// compiles to idiomatic XCTest (Swift) and JUnit (Kotlin) — the same intent, both native platforms.
const ikt = require('../src');

const SOURCE = `
unit "DriftMath" {
  kotlin "com.example.app.audio.DriftMath"

  test "factor normalises level to 0..1" {
    expect Double factor(level: 0) == 0
    expect Double factor(level: 6) == 0.5556 eps 1e-6
    expect Double factor(level: 10) == 1
  }

  test "glide step is speed times tick" {
    expect Float glide(level: 10, tick: 0.1) == 0.018 eps 1e-6
  }

  test "positive drift is detectable" {
    expect Bool spatialEnabled(level: 3)
  }
}

unit "ScheduleGenerator" {
  kotlin "com.example.app.audio.ScheduleGenerator"
  test "fibonacci" {
    expect Double fibonacci(5) == 5
    expect Double fibonacci(999) == 144
    expect Double fibonacci(3) < 5
  }
}
`;

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('IKT unit-grammar smoke test\n');

const parsed = ikt.parse(ikt.tokenize(SOURCE));
check('parses with no errors', parsed.errors.length === 0, JSON.stringify(parsed.errors.map(e => e.message)));
check('collects both unit suites', parsed.unitSuites && parsed.unitSuites.length === 2);

console.log('\n[swift]');
const sw = ikt.compile(SOURCE, { lang: 'swift', module: 'ExampleApp', package: 'x' });
check('no errors', sw.errors.length === 0, JSON.stringify(sw.errors.map(e => e.message)));
check('@testable import module', sw.code.includes('@testable import ExampleApp'));
check('XCTestCase class', sw.code.includes('final class DriftMathGeneratedTests: XCTestCase'));
check('keeps Swift argument labels', sw.code.includes('DriftMath.factor(level: 0)'));
check('accuracy on eps compare', sw.code.includes('XCTAssertEqual(DriftMath.factor(level: 6), 0.5556, accuracy: 1e-6)'));
check('exact equal (no eps)', sw.code.includes('XCTAssertEqual(DriftMath.factor(level: 10), 1)'));
check('truthy Bool assertion', sw.code.includes('XCTAssertTrue(DriftMath.spatialEnabled(level: 3))'));
check('comparison operator', sw.code.includes('XCTAssertTrue(ScheduleGenerator.fibonacci(3) < 5)'));

console.log('\n[kotlin]');
const kt = ikt.compile(SOURCE, { lang: 'kotlin', package: 'com.example.app.generated' });
check('no errors', kt.errors.length === 0, JSON.stringify(kt.errors.map(e => e.message)));
check('package', kt.code.includes('package com.example.app.generated'));
check('imports the fully-qualified type', kt.code.includes('import com.example.app.audio.DriftMath'));
check('JUnit @Test class', kt.code.includes('class DriftMathGeneratedTest {'));
check('drops labels → positional', kt.code.includes('DriftMath.factor(0)'));
check('Double delta on eps compare', kt.code.includes('assertEquals(0.5556, DriftMath.factor(6), 1e-6)'));
check('Double zero-delta on exact compare', kt.code.includes('assertEquals(1.0, DriftMath.factor(10), 0.0)'));
check('Float literal suffix + Float delta', kt.code.includes('assertEquals(0.018f, DriftMath.glide(10, 0.1), 1e-6f)'));
check('Double promotion of integer expected', kt.code.includes('assertEquals(5.0, ScheduleGenerator.fibonacci(5), 0.0)'));
check('truthy Bool assertion', kt.code.includes('assertTrue(DriftMath.spatialEnabled(3))'));
check('comparison operator', kt.code.includes('assertTrue(ScheduleGenerator.fibonacci(3) < 5.0)'));

console.log('');
if (failures > 0) { console.error(`FAILED: ${failures} check(s) failed.`); process.exit(1); }
console.log('PASSED: unit grammar compiles to XCTest + JUnit.');
