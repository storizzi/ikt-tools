# Changelog

All notable changes to `ikt-tools` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/) as described in [VERSIONING.md](VERSIONING.md).

Because IKT is a compiler, a change to **generated output** is called out even when the
`.ikt` language itself is unchanged: regenerate any output you commit when you upgrade.

## [Unreleased]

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

[Unreleased]: https://github.com/storizzi/ikt-tools/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/storizzi/ikt-tools/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/storizzi/ikt-tools/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/storizzi/ikt-tools/compare/114b568...v0.2.0
[0.1.0]: https://github.com/storizzi/ikt-tools/commit/114b568
