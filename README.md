# IKT

**One test language, compiled to the test code your project already runs.**

IKT is a small DSL for writing API test suites, Given/When/Then scenarios and unit tests. The
`.ikt` sources compile to plain, readable tests in **Node.js**, **Python** and **Bash**. `unit`
suites can also compile to **Swift (XCTest)** and **Kotlin (JUnit)**, so one source tests both
halves of a cross-platform app.

- **No runtime dependencies.** The compiler and runtimes use Node built-ins only, and the Python
  runtimes use the standard library only.
- **App-agnostic.** IKT knows nothing about your app. You give it an *action catalog* (what your
  API offers) and a *client*, and it generates tests against them.
- **Strict where it matters.** Calls the generated code must await are awaited. Constructs that
  would silently test the wrong thing are compile errors.

```ikt
suite todos {
  state id

  before {
    res = client.todos.todosCreate({ title: "Buy milk" })
    state.id = res.id
  }

  test "a created todo can be read back" [todos-get] {
    res = client.todos.todosGet(state.id)
    assert.shape(res, { id: "string", title: "string", done: "boolean" })
    assert.equal(res.title, "Buy milk")
  }

  test "an unknown todo is a 404" [todos-get] {
    assert.throws "reading a missing todo should fail" {
      client.todos.todosGet("nope")
    } catch (err) {
      assert.statusError(err, 404)
    }
  }
}
```

> **Status:** pre-1.0 (current version in [CHANGELOG.md](CHANGELOG.md)). The language is in daily
> use, but minor versions can still change generated output. See [VERSIONING.md](VERSIONING.md).

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start: a unit suite](#quick-start-a-unit-suite)
- [Quick start: an API suite](#quick-start-an-api-suite)
- [Other targets and shapes](#other-targets-and-shapes)
- [Running tests with the `ikt` CLI](#running-tests-with-the-ikt-cli)
- [Programmatic API](#programmatic-api)
- [Runtime modules](#runtime-modules)
- [Documentation](#documentation)
- [Versioning](#versioning)
- [Developing IKT](#developing-ikt)

## Requirements

- **Node.js 20+** to compile (and to run node output).
- **Python 3** for Python output. Optional: generated Python is syntax-checked with `python3` when one is on `PATH`.
- Optional, only for the features that use them: Playwright or Puppeteer (browser `@ui`
  scenarios), Xcode/`idb` (iOS simulator), the Android SDK/`adb` (Android emulator). None are
  dependencies. Each is loaded lazily and reported as missing if absent.

## Installation

Add IKT as a dev dependency of the project that holds your tests. Use one of these sources:

```bash
# From a git tag (pin the version you have tested)
npm install --save-dev "github:storizzi/ikt-tools#v0.4.0"

# From a registry that hosts the package
npm install --save-dev ikt-tools

# From a local checkout. npm symlinks it, so edits to IKT are picked up live
npm install --save-dev ../path/to/ikt
```

Check it worked:

```bash
npx ikt --version
node -e "console.log(require('ikt-tools').version)"
```

## Quick start: a unit suite

Both quick starts are complete projects under [`examples/`](examples/), and `npm test` runs them.

A `unit` suite tests your own functions in process, with no server. Given a module:

```js
// src/cart.js
function total(items) { return items.reduce((s, i) => s + i.price * i.qty, 0); }
function applyDiscount(amount, pct) {
  if (pct < 0 || pct > 100) throw new Error('bad discount');
  return Math.round(amount * (100 - pct)) / 100;
}
module.exports = { total, applyDiscount };
```

**1. Write the test** in `ikt/cart.ikt`. The `require` path is relative to the `.ikt` file:

```ikt
unit "cart" {
  require { total, applyDiscount } from "../src/cart.js"

  test "adds up price times quantity" {
    items = [{ price: 2, qty: 3 }, { price: 5, qty: 1 }]
    assert.equal(total(items), 11)
  }

  test "a discount is a percentage" {
    assert.equal(applyDiscount(200, 25), 150)
  }

  test "an impossible discount is refused" {
    assert.throws "a discount over 100% should throw" {
      applyDiscount(10, 150)
    } catch (err) {
      assert.equal(err.message, "bad discount")
    }
  }
}
```

**2. Compile it.** `tools/compile` is the discover-compile-write loop, so a generate script only
says *what* to compile:

```js
// generate.js
const path = require('path');
const ikt = require('ikt-tools');
const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');

const jobs = discoverIktFiles(path.join(__dirname, 'ikt')).map((f) => ({
  label: f.id,
  out: path.join(__dirname, 'generated', f.id + '.test.js'),
  // runtime: 'shared' registers on IKT's own runner, so jest is not needed.
  // Leave it out to get a jest module (describe/test) instead.
  run: () => ikt.compileUnit(f.source, { lang: 'node', runtime: 'shared', displayName: f.id }),
}));
process.exit(runCompileJobs(jobs, { relativeTo: __dirname }) ? 1 : 0);
```

**3. Run it.** Generated suites register themselves when required. Then `run()` executes them:

```js
// run.js
const fs = require('fs');
const path = require('path');
const fw = require('ikt-tools/runtime/node');

const dir = path.join(__dirname, 'generated');
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.test.js'))) require(path.join(dir, f));
fw.run({}).then(({ failed }) => process.exit(failed ? 1 : 0));
```

```console
$ node generate.js && node run.js
✓ cart           → generated/cart.test.js

suite cart
  ✓ adds up price times quantity
  ✓ a discount is a percentage
  ✓ an impossible discount is refused

✓ PASSED — 3 test(s) across 1 suite(s)
```

Commit the `.ikt` sources. Whether you also commit `generated/` is up to you (see
[VERSIONING.md](VERSIONING.md#if-you-commit-generated-output)).

## Quick start: an API suite

An API `suite` tests a running service through a client. Your project supplies three things, and
the [`examples/api-suite`](examples/api-suite) project shows all three:

| You provide | Why |
|---|---|
| An **action catalog** (`actions.js`): `{ id, version, category, method, path, pathParams, hasBody }` per endpoint | IKT records which actions a suite covers; the Bash generator builds requests from it |
| A **client** on `ctx.client`, shaped `client.<category>.<camelCaseActionId>(...pathParams, body)` | The generated code calls it; it throws an error with `.status` on a non-2xx response |
| `helpers/test-framework.js` next to the generated directory, containing one line: `module.exports = require('ikt-tools/runtime/node')` | Generated suites `require('../helpers/test-framework')`; re-export the runtime, don't fork it |

```js
// actions.js
module.exports = [
  { id: 'todos-create', version: '1.0.0', category: 'todos', method: 'POST', path: '/todos', pathParams: [], hasBody: true },
  { id: 'todos-get',    version: '1.0.0', category: 'todos', method: 'GET',  path: '/todos/{id}', pathParams: ['id'], hasBody: false },
];
```

Compile with `ikt.compile(source, { lang: 'node', displayName, actions })`, then run with
`fw.run({ client })`. The suite is the one at the top of this page:

```console
$ node generate.js && node run.js
suite todos
  ✓ a created todo can be read back
  ✓ an unknown todo is a 404

✓ PASSED — 2 test(s) across 1 suite(s)
```

The example's `helpers/client.js` builds a `fetch` client from the catalog in about twenty lines.
A real project usually generates its client from an OpenAPI spec or its route table instead.

**Suggested layout** for a new project:

```
tests/
  ikt/            .ikt sources (suites, scenarios, units, steps)
  helpers/
    test-framework.js   one-line re-export of ikt-tools/runtime/node
    client.js           your API client
  generated/      compiler output (gitignore it, or commit it and review the diffs)
  generate.js     compile step
  run.js          run step: start/locate the server, build ctx, fw.run(ctx)
```

## Other targets and shapes

**The same suite in Python or Bash.** Change `lang`:

```js
ikt.compile(source, { lang: 'python', displayName: 'todos', actions });
ikt.compile(source, { lang: 'bash',   displayName: 'todos', actions });   // api_call GET /todos/... via curl
```

Generated Python imports `helpers.test_framework`. Make that a re-export of
`runtime/python/ikt_api.py`, as `helpers/test-framework.js` is for Node.

**Scenarios** are sequential Given/When/Then flows built from reusable steps. They compile with
`compileSteps` and `compileScenario`, and can drive a browser or a native device (`@ui`, `@ios`,
`@android`). See the [scenarios guide](docs/IKT-SCENARIOS-GUIDE.md).

```ikt
step "a todo exists" (title) {
  res = client.todos.todosCreate({ title: title })
  state.id = res.id
}

scenario "Completing a todo" {
  state id
  given "a todo exists" ("Buy milk")
  when  { client.todos.todosComplete(state.id) }
  then  { assert.equal(client.todos.todosGet(state.id).done, true) }
}
```

**Native unit tests.** A `unit` suite with `swift`/`kotlin` members compiles to XCTest and JUnit
from one source. See the [unit guide](docs/IKT-UNIT-GUIDE.md).

```ikt
unit "DriftMath" {
  kotlin "com.example.audio.DriftMath"
  test "factor normalises level to 0..1" {
    expect Double factor(level: 6) == 0.5556 eps 1e-6   # Swift keeps `level:`, Kotlin → factor(6)
  }
}
```

```js
ikt.compile(src, { lang: 'swift',  module: 'MyApp' });                   // → XCTest
ikt.compile(src, { lang: 'kotlin', package: 'com.example.generated' });  // → JUnit
```

## Running tests with the `ikt` CLI

For a project with several kinds of test (unit, API, device), declare them as **tiers** in an
`ikt.project.js` at the repo root. `ikt test` runs them and keeps timing history:

```js
// ikt.project.js
module.exports = (ikt) => ({
  name: 'my-app',
  required: ['unit'],                       // these must RUN (not skip) for a green result
  tiers: [
    { id: 'unit', run: ikt.all(ikt.node('tests/generate.js'), ikt.node('tests/run.js')) },
    { id: 'api',  run: ikt.node('tests/run-api.js'),
      skip: () => (process.env.API_URL ? null : 'API_URL not set') },
    { id: 'ios',  devices: ['ios'], autoBoot: 'ios', run: ikt.cmd('xcodebuild', ['test', /* … */]),
      junit: ['build/reports/*.xml'] },     // per-test timings from JUnit XML
  ],
});
```

```bash
ikt test                       # every tier of the project you are in (or: ikt test <name|dir> [tier…])
ikt register                   # add this project to the inventory, so `ikt test my-app` works anywhere
ikt projects                   # the inventory
ikt ps                         # runs in progress in every project: elapsed vs typical
ikt stats [project] [--tests]  # median / p90 / pass rate / trend per tier (and per test)
ikt trend [project]            # what has got slower recently
ikt history [project] [-n 20]
ikt devices boot ios|android   # boot a simulator/emulator; the last run using it shuts it down
ikt --version
```

Run state lives in `~/.ikt`, or in `$IKT_STATE_HOME` if set. `IKT_KEEP_DEVICES=1` keeps booted
devices after a run. `IKT_TRACE=1` traces generated calls and prints stack traces for non-assertion errors.

## Programmatic API

```js
const ikt = require('ikt-tools');

const { code, errors, ast } = ikt.compile(source, {
  lang: 'node',            // 'node' | 'python' | 'bash' | 'swift' | 'kotlin'
  displayName: 'Items',
  actions: [ /* action catalog */ ],
  appName: 'MyApp',        // optional: brands the generated header
});
if (errors.length) { /* each has a message, line and column */ }
```

| Export | Does |
|---|---|
| `compile(src, opts)` | Compile any source; routes by what it contains (suite, scenario, steps, unit) |
| `compileUnit(src, opts)` | `unit` suites. `runtime: 'shared'` for IKT's runner, `importStyle: 'esm'` for `.ts` via Node type stripping, `rewriteRequirePath` to retarget paths |
| `compileSteps(src, opts)` / `compileScenario(src, opts)` | Step libraries and scenarios (`stepModules` links them) |
| `tokenize`, `parse` | The front end, for tooling |
| `generators` | The per-language generators |
| `clearImportCache()` | Forget cached `import`ed `.ikt` files (watch mode) |
| `version` | The package version |

## Runtime modules

The generated code runs on these modules. All are importable as `ikt-tools/runtime/<name>`.

| Module | What it does |
|---|---|
| `runtime/node` | The Node runner generated suites register on: `suite`/`test`/hooks, the assert vocabulary, `run(ctx)` / `runSuites(names, ctx)` |
| `runtime/python/ikt_api.py`, `ikt_unit.py` | The Python runners for API suites and units (standard library only) |
| `runtime/ws`, `runtime/python/ikt_ws.py` | WebSocket clients behind `ws.*` / `expect sock` |
| `runtime/web-driver` | One browser contract for `@ui` scenarios, implemented on both Playwright and Puppeteer |
| `runtime/touch` | Real gestures in the app's coordinates (iOS simulator HID, Android, webviews) |
| `runtime/screen-text` | Text on a native device's screen, including system alerts (`screen.*`, `device.*`) |
| `runtime/mailbox` | A capture-only SMTP server, for testing email flows such as double opt-in |
| `runtime/mcp` | A Streamable HTTP MCP client for testing MCP servers |
| `runtime/totp` | RFC 6238 codes, so a suite can complete a two-factor login |
| `runtime/tiers`, `runs`, `devices`, `inventory`, `junit` | The `ikt` CLI's engine: tiers, run history, device leases |
| `tools/compile`, `tools/prereqs` | Helpers for generate scripts and for checking prerequisites |

## Documentation

- [Language reference](docs/IKT-REFERENCE.md): every construct, builtin and assert, and which calls are awaited.
- [Scenarios guide](docs/IKT-SCENARIOS-GUIDE.md): steps, scenarios, personas, browser and device UI tests.
- [Unit guide](docs/IKT-UNIT-GUIDE.md): `unit` suites for Node, Python, Swift and Kotlin.
- [Changelog](CHANGELOG.md) and [versioning policy](VERSIONING.md).

## Versioning

IKT uses [semantic versioning](https://semver.org/). A release is a `v*` git tag that matches
`package.json` and has a [changelog](CHANGELOG.md) entry. Before 1.0, minor versions may change
generated output, so pin `~0.x.y`. [VERSIONING.md](VERSIONING.md) says exactly what counts as
breaking and how releases are made.

## Developing IKT

```bash
npm test        # every compiler and runtime test, plus the examples
```

```
src/
  tokenizer.js, parser.js, types.js   source → AST
  index.js                            compile(): route by AST shape → generator → checks
  generators/                         gen-node, gen-python, gen-bash, gen-swift, gen-kotlin, gen-testplan
runtime/                              what generated code runs on (see above)
tools/                                helpers for consumers' generate scripts
bin/                                  the ikt and ikt-devices CLIs
examples/                             the quick-start projects
test/                                 one file per behaviour; npm test runs them all
```

Rules for changes to the core:

- **A generator never hardcodes an app.** App-specific details come in through compile options
  (`actions`, `appName`, `personaTypes`, `testplan`, …) or through `ctx` at run time.
- **A construct either compiles correctly or fails to compile.** It must never compile into code
  that silently tests something else. Generated Node is parse-checked before it is returned, and so
  is Python when `python3` is available.
- **A change to generated output goes in the changelog**, marked **Generated output**.
