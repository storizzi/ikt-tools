'use strict';

// AST Node Types
const NODE = {
  Document: 'Document',
  Suite: 'Suite',
  Test: 'Test',
  Block: 'Block',
  StepDef: 'StepDef',
  Scenario: 'Scenario',
  ScenarioClause: 'ScenarioClause',
  Background: 'Background',
  AsBlock: 'AsBlock',
  StubDecl: 'StubDecl',
  PersonaDecl: 'PersonaDecl',
  PersonaItem: 'PersonaItem',
  PersonaLink: 'PersonaLink',
  PersonaSeed: 'PersonaSeed',
  ProfileDecl: 'ProfileDecl',
  UseProfile: 'UseProfile',
  ImportDecl: 'ImportDecl',
  RunScenario: 'RunScenario',
  // Statements
  Assignment: 'Assignment',
  If: 'If',
  Try: 'Try',
  AssertThrows: 'AssertThrows',
  ExprStatement: 'ExprStatement',
  StateDecl: 'StateDecl',
  Comment: 'Comment',
  // Expressions
  Call: 'Call',
  MemberAccess: 'MemberAccess',
  Identifier: 'Identifier',
  StringLiteral: 'StringLiteral',
  NumberLiteral: 'NumberLiteral',
  BooleanLiteral: 'BooleanLiteral',
  NullLiteral: 'NullLiteral',
  RegexLiteral: 'RegexLiteral',
  ObjectLiteral: 'ObjectLiteral',
  ArrayLiteral: 'ArrayLiteral',
  IndexAccess: 'IndexAccess',
  NewExpression: 'NewExpression',
  ArrowFunction: 'ArrowFunction',
  Spread: 'Spread',
  BinaryOp: 'BinaryOp',
  Coalesce: 'Coalesce',
  Conditional: 'Conditional',
  Comparison: 'Comparison',
  // Iteration
  ForEach: 'ForEach',
  While: 'While',
  // Test Plans
  TestPlanDecl: 'TestPlanDecl',
  AreaDecl: 'AreaDecl',
  TestCaseDecl: 'TestCaseDecl',
  CohortDecl: 'CohortDecl',
  ProvisionBlock: 'ProvisionBlock',
  DeployBlock: 'DeployBlock',
  TeardownBlock: 'TeardownBlock',
  // Unit tests (jest-style in-process suites and native XCTest/JUnit suites)
  UnitSuite: 'UnitSuite',
  UnitHelper: 'UnitHelper',
  Return: 'Return',
  Throw: 'Throw',
  UnitRequire: 'UnitRequire',
  UnitMock: 'UnitMock',
  UnitTest: 'UnitTest',
  UnitExpect: 'UnitExpect',
};

// --- Document & Suite ---

function Document(suites) {
  return { type: NODE.Document, suites };
}

/**
 * `configOverrides` / `flagOverrides` — suite-level environment variation
 * (`with config { … }` / `with flags { … }`). Each is an ObjectLiteral or null.
 * They are NOT statements the author writes in `before`: the whole point is that
 * the compiler owns both halves, so the restore cannot be forgotten, cannot be
 * skipped by an early failure, and cannot be written with the wrong `target`.
 */
function Suite(name, { stateVars = [], tests = [], before = null, after = null, tags = [], configOverrides = null, flagOverrides = null } = {}) {
  return { type: NODE.Suite, name, stateVars, tests, before, after, tags, configOverrides, flagOverrides };
}

function Test(name, actionIds, body) {
  return { type: NODE.Test, name, actionIds, body };
}

function Block(body) {
  return { type: NODE.Block, body };
}

function StepDef(name, params, body, tags = []) {
  return { type: NODE.StepDef, name, params, body, tags };
}

function Background(body) {
  return { type: NODE.Background, body };
}

function AsBlock(label, clauses) {
  return { type: NODE.AsBlock, label, clauses };
}

function StubDecl(stubType, varName) {
  return { type: NODE.StubDecl, stubType, varName };
}

/**
 * `actionIds` — the `[action-id, …]` list a scenario may carry after its name,
 * exactly as a `test` does.
 *
 * A scenario exercises real endpoints; without a way to say WHICH, every
 * coverage tool scored a cross-cutting scenario as testing nothing. Consumers
 * worked around it by writing the ids in `#` comments — which no tool can trust
 * (a comment naming a since-renamed action is indistinguishable from a real
 * reference, and one such comment was the sole thing failing a consumer's
 * `--strict` coverage gate).
 */
function Scenario(name, { clauses = [], after = null, stateVars = [], tags = [], actionIds = [], dataParams = [], dataRows = [], stubDecls = [], configOverrides = null, flagOverrides = null } = {}) {
  return { type: NODE.Scenario, name, clauses, after, stateVars, tags, actionIds, dataParams, dataRows, stubDecls, configOverrides, flagOverrides };
}

function ScenarioClause(kind, { stepName = null, args = [], body = null, personaName = null } = {}) {
  return { type: NODE.ScenarioClause, kind, stepName, args, body, personaName };
}

// --- Statements ---

function Assignment(target, value) {
  return { type: NODE.Assignment, target, value };
}

function If(condition, body, elseBody) {
  return { type: NODE.If, condition, body, elseBody: elseBody || null };
}

function Try(body, catchVar, catchBody) {
  return { type: NODE.Try, body, catchVar: catchVar || null, catchBody: catchBody || null };
}

// `assert.throws ["message"] { body } [catch (err) { inspect }]` — the block MUST
// throw; the test fails (with `message`) if it completes. Replaces the error-prone
// hand-rolled `try { call; assert.fail(..) } catch (e) { assert.ok(e) }` pattern
// (which passed vacuously when assert.fail was missing from a runtime).
function AssertThrows(message, body, catchVar, catchBody) {
  return { type: NODE.AssertThrows, message: message || null, body, catchVar: catchVar || null, catchBody: catchBody || null };
}

function ExprStatement(expression) {
  return { type: NODE.ExprStatement, expression };
}

function StateDecl(vars) {
  return { type: NODE.StateDecl, vars };
}

function Comment(text) {
  return { type: NODE.Comment, text };
}

// --- Expressions ---

/** `optional`: reached through `?.` (only set when true, so other trees are unchanged). */
function Call(object, method, args, optional) {
  return { type: NODE.Call, object: object || null, method, args, ...(optional ? { optional: true } : {}) };
}

function MemberAccess(object, property, optional) {
  return { type: NODE.MemberAccess, object, property, ...(optional ? { optional: true } : {}) };
}

function Identifier(name) {
  return { type: NODE.Identifier, name };
}

function StringLiteral(value) {
  return { type: NODE.StringLiteral, value };
}

function NumberLiteral(value) {
  return { type: NODE.NumberLiteral, value };
}

function BooleanLiteral(value) {
  return { type: NODE.BooleanLiteral, value };
}

function NullLiteral() {
  return { type: NODE.NullLiteral };
}

// `/pattern/flags` — pattern exactly as written (escapes kept), flags as a string.
function RegexLiteral(pattern, flags) {
  return { type: NODE.RegexLiteral, pattern, flags };
}

function ObjectLiteral(properties) {
  return { type: NODE.ObjectLiteral, properties };
}

function ArrayLiteral(elements) {
  return { type: NODE.ArrayLiteral, elements };
}

function BinaryOp(op, left, right) {
  return { type: NODE.BinaryOp, op, left, right };
}

/**
 * `params => body`.
 *
 * `body` is a single expression when `expressionBody` is true, otherwise an
 * array of statements. The distinction is not cosmetic: Python can only express
 * the expression form as a lambda, so a block-bodied arrow has to be reported as
 * unsupported there rather than mistranslated.
 */
/** `...argument` — an element of an array, a property of an object or a call argument. */
function Spread(argument) {
  return { type: NODE.Spread, argument };
}

function ArrowFunction(params, body, expressionBody) {
  return { type: NODE.ArrowFunction, params, body, expressionBody };
}

/** `test ? consequent : alternate` — right-associative, lowest precedence after assignment. */
function Conditional(test, consequent, alternate) {
  return { type: NODE.Conditional, test, consequent, alternate };
}

function Coalesce(left, right) {
  return { type: NODE.Coalesce, left, right };
}

function Comparison(op, left, right) {
  return { type: NODE.Comparison, op, left, right };
}

function IndexAccess(object, index) {
  return { type: NODE.IndexAccess, object, index };
}

/**
 * `new Ctor(...)` — constructing an instance.
 *
 * Needed to exercise anything whose unit under test IS a constructor: Mongoose
 * models (`new Model({...}).validateSync()` is the only way to assert schema
 * validation without touching a database), Error subclasses, Date, Set/Map.
 * Without it those had to be tested outside IKT, against the IKT-first rule.
 *
 * `callee` is a dotted name so `new mongoose.Types.ObjectId()` works.
 */
function NewExpression(callee, args) {
  return { type: NODE.NewExpression, callee, args: args || [] };
}

function ForEach(varName, iterable, body) {
  return { type: NODE.ForEach, varName, iterable, body };
}

/**
 * `while (<condition>) { ... }`.
 *
 * IKT had `each`/`for` over a collection but no way to loop on a CONDITION, so
 * anything counting, accumulating or building a buffer had to be unrolled by
 * hand or pushed into a `fn`. Test authors were rewriting the test to suit the
 * language rather than the other way round.
 */
function While(condition, body) {
  return { type: NODE.While, condition, body };
}

// --- Persona ---

function PersonaDecl(name, items, links) {
  return { type: NODE.PersonaDecl, name, items: items || [], links: links || [] };
}

function PersonaItem(itemType, title, { description = '', ref = null, tags = [], fields = null, children = [] } = {}) {
  return { type: NODE.PersonaItem, itemType, title, description, ref, tags, fields, children };
}

function PersonaLink(title, fromRef, toRef) {
  return { type: NODE.PersonaLink, title, fromRef, toRef };
}

// `seed persona "name"` — a statement, so a persona can be seeded from any
// block (a suite's before, a test, a step), not only a scenario's given.
function PersonaSeed(name) {
  return { type: NODE.PersonaSeed, name };
}

function ProfileDecl(name, driver, viewport) {
  return { type: NODE.ProfileDecl, name, driver: driver || 'web', viewport: viewport || { width: 1280, height: 720 } };
}

function UseProfile(profileExpr) {
  return { type: NODE.UseProfile, profileExpr };
}

function ImportDecl(importType, name, sourceFile) {
  return { type: NODE.ImportDecl, importType, name, sourceFile };
}

function RunScenario(scenarioName) {
  return { type: NODE.RunScenario, scenarioName };
}

// --- Test Plans ---

function TestPlanDecl(name, { areas = [], cohorts = [], deploy = null, teardown = null, tags = [] } = {}) {
  return { type: NODE.TestPlanDecl, name, areas, cohorts, deploy, teardown, tags };
}

function AreaDecl(name, { description = '', testCases = [] } = {}) {
  return { type: NODE.AreaDecl, name, description, testCases };
}

function TestCaseDecl(title, { priority = 'medium', steps = [], expected = '', scenario = null, tags = [] } = {}) {
  return { type: NODE.TestCaseDecl, title, priority, steps, expected, scenario, tags };
}

function CohortDecl(name, provisions = []) {
  return { type: NODE.CohortDecl, name, provisions };
}

function ProvisionBlock(properties) {
  return { type: NODE.ProvisionBlock, properties };
}

function DeployBlock(properties) {
  return { type: NODE.DeployBlock, properties };
}

function TeardownBlock(properties) {
  return { type: NODE.TeardownBlock, properties };
}

// --- Unit tests (jest-style in-process suites AND native XCTest/JUnit suites) ---

// A unit suite groups pure-function tests. Two kinds share the `unit` keyword:
//   kind 'node'   → `require {…} from "path"` members + full statement-block tests; compiles to a jest `describe`.
//   kind 'native' → optional `swift "Type"` / `kotlin "pkg.Type"` mappings + restricted
//                   `expect Type fn(args) op literal` tests; compiles to XCTest / JUnit.
// `hooks` (node kind only): `before each` / `after each` run around every test,
// `before all` / `after all` once for the unit; each a list of statement blocks
// in source order. `stateVars` are the names a `state a, b` member declared.
function UnitSuite(name, { kind = 'node', requires = [], mocks = [], helpers = [], tests = [], tags = [], swiftType = null, kotlinType = null, hooks = null, stateVars = [] } = {}) {
  return {
    type: NODE.UnitSuite, name, kind, requires, mocks, helpers, tests, tags, swiftType, kotlinType,
    hooks: hooks || { beforeAll: [], beforeEach: [], afterEach: [], afterAll: [] },
    stateVars,
  };
}

// `fn name(a, b) { ... return <expr> }` declared inside a unit — shared setup
// available to every test in that unit. Emitted as a plain function declaration
// inside the generated describe/suite block, so tests call it directly.
function UnitHelper(name, params, body) {
  return { type: NODE.UnitHelper, name, params, body };
}

// `return <expr>` (or bare `return`) inside a helper body.
function Return(expression) {
  return { type: NODE.Return, expression };
}

// `throw <expr>` — the only way to make a helper FAIL on purpose. Without it a
// suite that needs to exercise an error path had to fake one by returning a
// rejected promise, which only works where the caller happens to await.
function Throw(expression) {
  return { type: NODE.Throw, expression };
}

// `require { a, b } from "path"` (names set) or `require m from "path"` (whole
// module → names null, binding = m). Emitted as a CommonJS require at file top.
function UnitRequire(names, binding, path) {
  return { type: NODE.UnitRequire, names: names || null, binding: binding || null, path };
}

// `mock Binding from "path" { member, member resolves <expr>, member returns <expr> }`
// (binding optional: `mock "path" { … }`). Replaces a module with an auto-mocked
// double for the whole test file — the unit-test equivalent of a scenario `stub`,
// for collaborators a pure function can't be tested against (a DB model, a config
// reader). Each member becomes a mock function; `resolves`/`returns` give it a
// default value. Members = [{ name, mode: 'bare'|'resolves'|'returns', value }].
function UnitMock(binding, path, members) {
  return { type: NODE.UnitMock, binding: binding || null, path, members: members || [] };
}

// A single unit test. jest kind → `body` (statement block, compiled to an async jest test);
// native kind → `expectations` (UnitExpect list, compiled to XCTest/JUnit asserts).
function UnitTest(name, { body = null, expectations = null, actionIds = [] } = {}) {
  return { type: NODE.UnitTest, name, body, expectations, actionIds };
}

// One native assertion: call `method(args)` (args = [{ label, lit }]) and compare its result of `valueType`
// (Int/Double/Float/Bool/String) to `expected` with `op` (== != < > <= >=), within `eps` for floats.
// op/expected null → a truthy Bool assertion. A `lit` is { kind:'number'|'string'|'bool', text, float }.
function UnitExpect({ valueType = null, method, args = [], op = null, expected = null, eps = null } = {}) {
  return { type: NODE.UnitExpect, valueType, method, args, op, expected, eps };
}

module.exports = {
  ArrowFunction,
  NODE,
  Document, Suite, Test, Block,
  StepDef, Scenario, ScenarioClause,
  Background, AsBlock, StubDecl,
  Assignment, If, Try, AssertThrows, ExprStatement, StateDecl, Comment,
  Call, MemberAccess, Identifier, StringLiteral, NumberLiteral,
  BooleanLiteral, NullLiteral, RegexLiteral, ObjectLiteral, ArrayLiteral, Spread,
  IndexAccess, NewExpression, BinaryOp, Coalesce, Conditional, Comparison,
  ForEach,
  While,
  PersonaDecl, PersonaItem, PersonaLink, PersonaSeed,
  ProfileDecl, UseProfile,
  ImportDecl, RunScenario,
  TestPlanDecl, AreaDecl, TestCaseDecl, CohortDecl,
  ProvisionBlock, DeployBlock, TeardownBlock,
  UnitSuite, UnitHelper, Return, Throw, UnitRequire, UnitMock, UnitTest, UnitExpect,
};
