# Changelog

All notable changes to `ikt-tools` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/) as described in [VERSIONING.md](VERSIONING.md).

Because IKT is a compiler, a change to **generated output** is called out even when the
`.ikt` language itself is unchanged: regenerate any output you commit when you upgrade.

## [Unreleased]

## [0.6.0] — 2026-12-06

### Added
- `ikt coverage`: what a project's `.ikt` tests cover, measured against an action catalog
  (`[{id, method, …}]`, as `compile` takes) or a feature registry (`{version, features:
  [{featureId, shortName, description, categories, parentIds}], notCovered}`). A test,
  unit test or scenario covers each entry it names in the `[ids]` after its name. Per entry:
  covered / partial / uncovered, **strong** or weak (does a tagged test check an outcome that
  can be wrong: assertion strength, calls verified before the next write, refusal-only checks,
  conditional assertions, steps expanded into scenarios), and, given `--results` (IKT run
  JSON, a `getTestedActions()` map or JUnit), pass / fail / skip / compiled / not-run. Orphan
  tags and catalog problems (unknown parents, cycles, duplicate ids) are reported. A parent
  entry is covered only when all its children are, strong only when all are. Flags: `--json`,
  `--strength`, `--untested-only`, `--scenario-gaps`, and gates `--strict`, `--min-coverage`,
  `--min-strong`, `--require-fresh-results`, plus a ratchet (`--baseline`, `--exemptions`,
  `--write-baseline`, `--exemptions-list`) that fails when an entry newly falls short or is now
  fine. Settings can live in `ikt.project.js` (`coverage: {…}`). The engine is
  `ikt-tools/tools/coverage` (and `tools/coverage-strength`). Guide:
  [docs/IKT-COVERAGE-GUIDE.md](docs/IKT-COVERAGE-GUIDE.md).
- Unit tests take `[ids]` like suite tests, optionally: `test "name" [a, b] { … }` in any `unit`,
  statement-block or native (Swift/Kotlin).
- `runtime/node`: each row of `runSuites()`'s `tests` carries `ids` when the test has them.
  `runtime/python`: `Result.ids` (an attribute; `Result` is still a six-field tuple) in
  `ikt_unit.py` and `ikt_api.py`, and `ikt_unit.write_junit` writes
  `<property name="ikt.ids" value="a,b"/>` for a tagged test. `runtime/junit`'s `parseJunit`
  returns each case's `suite`, `name` and `ids`.
- `examples/todo-app`: `features.json` is a feature registry `ikt coverage` reads; each test is
  tagged with the features it proves; `ikt.project.js` configures coverage, with a baseline;
  `run.js --json` rows say which compiled form ran (`native-swift`, `scenario-python`, …) and
  carry the tests' ids. `test/todo-app-features.test.js` now asks `ikt coverage` instead of
  matching test names by hand, so a removed or untagged test fails it.

### Changed
- Inside an `[ids]` list a reserved word (`scenario`, `test`, `if`, …) is read as an id; it was a
  syntax error.

### Generated output
- Only for unit tests that carry `[ids]` (untagged units compile byte-identically): the shared
  Node runtime's `test("name", ['a', 'b'], …)` (was always `[]`); Python's
  `test("name", _test_0, ids=["a", "b"])`; a `// covers: a, b` comment above the test in jest,
  XCTest and Kotlin JUnit output.

## [0.5.1] — 2026-12-06

### Fixed
- `examples/todo-app`: the Swift tests' results are read from Linux's `swift test` output too
  (`Test Case 'Class.test_x' passed`), not only macOS's; on a Linux CI machine they passed but
  were counted as failed, which failed the v0.5.0 publish.

## [0.5.0] — 2026-12-06

### Added
- Examples: `examples/python-unit` (hooks, `patch`, mocks, `skip`, fixtures in plain Python),
  `examples/unit-suite/ikt/basket.ikt` (hooks and `patch` on node), a README per example.
- `examples/todo-app`: one small app (a JSON API and a page) tested every way IKT can: units on
  node and python, a native unit (Swift run with `swift test`, Kotlin compiled), one API suite
  compiled to node, python and bash, steps and Given/When/Then scenarios in node and python, and
  browser scenarios through `runtime/web-driver`. Its `features.json` lists each feature and the
  test that proves it; `test/todo-app-features.test.js` (run by `npm test` through
  `test/examples.test.js`) fails when one stops working.
- Docs for newcomers: the README says why and when to use IKT and explains its terms; the unit
  guide starts from a first unit and its examples run against `examples/python-unit`.
- `waitUntil(read, cond?, opts?)` builtin: poll until a condition holds and return the value; the
  failure names the wait and the last value. Node (inline `runtime/wait.js`) and Python; the bash
  backend refuses it at compile time.
- `runtime/ui-helpers`: `attachUiHelpers(driver, app)` gives a driver `tapRect`, `tapKey`,
  `windowSize`, `scrollIntoView` (keyboard-aware, waits for the fling to stop),
  `waitForKeyboard` and `dismissKeyboard`, all in app points.
- `TouchDrag.swipe(x1, y1, x2, y2)`: a calibrated scroll gesture in app points; `adbBackend` has a
  native `swipe` (`input swipe`).
- Unit setup/teardown hooks: `before each`, `after each`, `before all`, `after all` in a statement-block
  `unit`, with `state.x` to hand values to the tests. After hooks run however the test (or the unit's
  `before all`) ended. Python, jest (`beforeEach` …) and the node shared runtime.
- `patch(target, "name", value[, create])` in a unit: replaces an attribute (python: or a dict key such
  as `os.environ`) until the end of the current test — or of the unit, from `before all` — and is
  undone even when the test fails. A name the target lacks is refused. Python and node shared runtime.
- `skip("reason")` in a unit: the test (from `before all`, every test of the unit) is reported
  **skipped** — counted apart from passes and failures, never changing the exit code. Python and node
  shared runtime (`runSuites`/`run()` count `skipped`).
- `mock` in python units: the named members become recording doubles (`ikt_unit.MockFn`:
  `.mock.calls`, `mockReturnValue`, `mockImplementation`) for the unit, reset before each test and put
  back after it; `mockFn()` / `mockReturns(v)` builders.
- `runtime/python/ikt_unit.py`: `patch`, `on_cleanup`, `skip`, `require_module`, `require_command`
  for helper modules; `Result.skipped` (last field, default `False`; a skip has `ok=True`);
  `counts(results)`; `write_junit(results, path)`; CLI `--junit FILE` and `-k TEXT`; a helper module
  that skips while it is imported reports the file as one skipped `[import]` result.
- `runtime/node.js`: `skip`, `SkipError`, `patch`, `onCleanup`, `unitScope`, `runEach`; `run()`
  returns `skipped`.
- Python API suites: JSON arrays are `ikt_api.Arr` (a list with `map`, `filter`, `find`, `some`,
  `every`, `includes`, `indexOf`, `join`), so `rows.map(r => r.id)` works as under node; and a
  plain read of a member named like a dict method (`v.items`, `g.values`, `keys`, `get`, …) is
  written `v["items"]`, which read the dict method before.
- `ikt_unit.scope()` (python): a context manager giving a host's own, non-IKT tests a scope for
  `patch`/`on_cleanup`, undone on leaving it; such a host can treat `ikt_unit.IktSkip` as a skip.

### Compile errors (new)
- A python unit's `mock "m" {}` (jest automock) and `resolves` / `mockResolves` are refused (all of
  `mock` was refused before).
- `patch()` / `skip()` in a unit compiled for jest are refused, naming `runtime: 'shared'` (they
  compiled to calls to an undefined function before).
- Hooks or `state` in a swift/kotlin unit are refused; a bare `before { … }` / `after { … }` in a unit
  names the `each` / `all` forms.

### Fixed
- Python: an apostrophe in an `assert.throws` message (or a scenario, persona or step name in a
  trace line) ended the generated string early, so the file didn't parse. Python strings now
  escape both quotes. **Generated output** (`raise AssertionError("…")`).
- Python: `assert.shape` / `assert.shapeExact` compiled to `assert_.shape` / `shape_exact`, which
  neither python runtime had (AttributeError). `ikt_unit` (and so `ikt_api`) now has both, with the
  node runtime's rules and the same diagnostics.
- Python: a generated file using `isoDate()`, `epochZero()`, `date()`, `base64()` or `timestamp()`
  didn't import `datetime` / `base64` / `time` (NameError). **Generated output**: the import is
  added after the docstring.
- Python: with the dict-method subscript above, `client.items.itemsCreate(…)` (a category named
  `items`, `keys`, `values`, `get`, …) was written `client["items"]…`, a bare undefined `client`.
  A member of `client` is always a category now. **Generated output**.
- Python steps: a step whose `try` caught an error raised NameError on `_ikt_trace_enabled`, which
  only the scenario module defined. **Generated output**: the steps module defines its trace helper.
- Python: `compileScenario` with a `stepModules` entry lacking `module` wrote
  `from undefined import steps`; it is now a compile error naming the field.
- Scenarios (node, python): a scenario with no `state` line that calls a step, or sits in a file
  with a `background`, used an undeclared `state` (ReferenceError / NameError); python's
  data-driven rows also left out the file's `background`. **Generated output**.
- Node steps: every steps module required `../helpers/mongo-validator`, so it failed to load in a
  project without one; it is required only when a step uses it. **Generated output**.
- Bash: a path parameter named as a string (`pathParams: ['id']`, the documented form) or written
  `{id}` in the path was never filled in (`/todos/{id}` went out as is). Both forms, and
  `{ name }` / `:id`, work. A `$(…)` argument to an assert is quoted, so a value with a space
  isn't split into two words. **Generated output**.
- `bin/check-consumers.js` crashed on a consumer step that could not start (a broken venv link)
  instead of reporting it.

Generated output for sources that use none of the above is byte-identical (checked against every
consumer by `npm run test:consumers`).

## [0.4.0] — 2026-12-01

### Added
- MIT licence.
- `version` export (`require('ikt-tools').version`) and `ikt --version`.
- `examples/`: a runnable `unit` suite and an API suite against a small HTTP server, run by `npm test`.
- `engines` field: Node.js 20 or later.
- CHANGELOG.md and VERSIONING.md.

### Changed
- **Generated output (node):** an async call nested anywhere in an expression is awaited where it
  stands and parenthesised: object/array literal values, spreads, `new` arguments, index
  expressions, `??` operands, step arguments and builtin arguments. A method called on an async
  call's result is awaited too (`await (await client.a.withToken(k)).get(…)`).
  `xs.map(cb)` with a promise-returning callback becomes `Promise.all`. Committed output gains
  parentheses and awaits; no await is removed.
- **Generated output (node):** a call to a local arrow function whose body yields a promise is awaited.
- `ikt help` prints only the usage text (it printed the comment terminator and two source lines).

### Fixed
- In an `as`-block, a client call nested in an object literal, array or operator binds to the
  block's user instead of the shared scenario client.

### Compile errors (new)
- `filter`/`find`/`some`/`every`/`reduce`/`sort` (and their variants) with a promise-returning
  callback are refused, because the result would be decided by a Promise rather than by the data.

## [0.3.0] — 2026-11-05

### Added
- **Python API suites:** `runtime/python/ikt_api.py`, the Python counterpart of `runtime/node.js`
  (suite registration, asserts, a standard-library JSON client, `run_modules`).
- **Personas in any block:** `seed persona "name"` works in a suite `before`, a test or a step;
  the host's `ctx.persona.create(fields)` creates the items, and the `personaTypes` option sets the
  item-type vocabulary.
- **Pluggable store validator:** `store.method(args)` calls the runner's `ctx.store`.
- **Test-plan profiles:** endpoints, action ids, auth header, batch actions, tester defaults and
  deploy lanes are passed as `compile(src, { testplan: {…} })`.
- **WebSocket tests:** `ws.connect/send/received/close` and `expect [no] sock { shape } [within ms]`
  in any suite, step or scenario, with clients for Node (built-ins only, Node < 22 too) and Python.
- **Language:** `typeof`; regex literals; shorthand object properties; braceless `if`/`else`;
  bitwise operators with JavaScript precedence.
- **Screen text on native devices:** `screen.texts / findText / waitForText / tapText` and
  `device.acceptSystemAlert / dismissSystemAlert` (iOS simulator via Vision OCR, Android via
  uiautomator).
- **web-driver:** role queries (`clickRole`, `waitForRole`, `isRoleVisible`, `roleState`, `roleBox`,
  `autoDismiss`), pointer and window verbs (`clickAt`, `wheelAt`, `getViewport`/`setViewport`,
  `bringToFront`), `focus`, `typeText`, `selectOption`, `waitForGone`, `boundingBox`, exact text
  matching and an `executablePath` launch option.

### Changed
- An unknown character in a source is a compile error. It used to be skipped silently, so `x ^ 1`
  compiled as `x; 1;`.
- Author mistakes are reported as such instead of as compiler bugs.
- tiers: with `autoBoot`, a tier's `bootTarget` is the simulator it runs on, booted beside any
  simulator another session already has running.

### Fixed
- touch: a stale `idb` companion no longer fails the run, and a held drag no longer jumps back on
  slow backends.

## [0.2.0] — 2026-10-15

First version published as a package (to GitHub Packages).

### Added
- **Common runner:** `runtime/tiers` driven by an `ikt.project.js`, the `ikt` CLI (`projects`,
  `test`, `ps`, `history`, `stats`, `trend`, `devices`), run history and timings under `~/.ikt`,
  device leases (`runtime/devices`) and JUnit timing import (`runtime/junit`).
- **Python units:** jest-kind `unit` suites compile to Python and run on `runtime/python/ikt_unit.py`
  (standard library only).
- **Real gestures:** `runtime/touch`, with idb (iOS simulator), adb (Android), remote synthetic
  pointer (webviews) and cliclick backends.
- **web-driver:** one browser contract for `@ui` scenarios, implemented on both Playwright and
  Puppeteer (neither is a dependency).
- **Language:** the conditional operator `? :`, optional chaining `?.`, spread `...`, `new`,
  arithmetic, `delete`, `fn` helpers with `return`, `throw`, `mock` (node), `while`, grouping
  parentheses, chaining, `merge()`, `isoDate(offsetMs)`, `totp(secret)`, `len`/`count`/`isEmpty`
  on objects.
- **Asserts:** `assert.throws` block form, `assert.shape` / `assert.shapeExact`,
  `assert.notIncludes`, `assert.statusError`, `deepStrictEqual`, `notStrictEqual`.
- **Scenarios:** multi-platform UI targets (`@ios @android` compile to per-platform variants).
- **Runtime:** a capture-only SMTP mailbox (`runtime/mailbox`), an MCP client (`runtime/mcp`) and
  `output.addLog` in units.
- Suite and unit `@tags` carried into generated code and the runtime.
- `tools/compile` (the shared generate-script driver) and `tools/prereqs`.
- `runtime: 'shared'` target for jest-kind units, with no jest required.

### Fixed
- Many generated-node `await` fixes: `for x in <async call>`, async operands of operators, property
  reads off async calls in `as`-blocks, before/after hooks analysed like test bodies.
- Generated node output that would not parse is a compile error. Previously it surfaced at run time.
- A dropped UI scenario fails the build instead of warning.
- `assert.isObject` no longer passes on a response with the wrong field names.

## [0.1.0] — 2026-06-21

### Added
- The app-agnostic IKT core: tokenizer, parser and generators for Node, Python and Bash, with no
  runtime dependencies.
- `unit` suites compiled to Swift (XCTest) and Kotlin (JUnit).

[Unreleased]: https://github.com/storizzi/ikt-tools/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/storizzi/ikt-tools/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/storizzi/ikt-tools/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/storizzi/ikt-tools/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/storizzi/ikt-tools/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/storizzi/ikt-tools/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/storizzi/ikt-tools/compare/114b568...v0.2.0
[0.1.0]: https://github.com/storizzi/ikt-tools/commit/114b568
