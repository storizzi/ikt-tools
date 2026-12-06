# IKT `unit` suites

A `unit` tests your own code directly: it imports a module, calls its functions and checks the
answers. There is no server and no network. One `.ikt` source compiles to:

- **Node**: a jest test file, or a file for IKT's own runner (`runtime: 'shared'`, no jest);
- **Python**: a file for IKT's Python runner (`runtime/python/ikt_unit.py`, standard library only,
  no pytest);
- **Swift and Kotlin**: XCTest and JUnit classes, for one algorithm written twice for an iOS and
  an Android app (a smaller grammar, at the end of this guide).

Runnable examples: [`examples/unit-suite`](../examples/unit-suite) (Node),
[`examples/python-unit`](../examples/python-unit) (Python: hooks, `patch`, mocks, `skip`), and
[`examples/todo-app`](../examples/todo-app) (all of it, on one app).

## A first unit

```
unit "cart" {
  require { total, applyDiscount } from "../src/cart.js"    # node: a path, relative to this file
  # require invoice from "invoice"                         # python: an ordinary import

  test "adds up price times quantity" {
    items = [{ price: 2, qty: 3 }, { price: 5, qty: 1 }]
    assert.equal(total(items), 11)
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

- `require` brings in the code under test. Several `unit`s may sit in one file.
- A test is a block of statements: assignments, calls, `if`, `for x in xs`, and the `assert.*`
  vocabulary (`equal`, `notEqual`, `ok`, `includes`, `throws`, …; the full list is in the
  [reference](IKT-REFERENCE.md)).
- `assert.throws "message" { … }` fails with *message* if the block does **not** raise; the
  optional `catch (err) { … }` checks the error it raised.
- The test name is what the runner prints: `ok   cart › adds up price times quantity`.

The sections below add setup and teardown, fakes, mocks and skipping, then cover each target.

### Saying what a test covers

A unit test may name what it proves in brackets after its name, as an API test names its
actions. The ids are optional and come from a catalog you keep (usually a feature registry):

```
test "a todo due today says so" [due-labels, patch] {
  …
}
```

They change nothing about how the test runs; they let [`ikt coverage`](IKT-COVERAGE-GUIDE.md)
report which features have tests, and how strongly those tests check them.

## Node: jest or IKT's own runner

A unit compiles to one of two node targets:

```js
ikt.compileUnit(src, { lang: 'node' });                       // jest module (describe/test) — the default
ikt.compileUnit(src, {
  lang: 'node',
  runtime: 'shared',        // register on ikt-tools/runtime/node instead — NO jest
  importStyle: 'esm',       // requires become dynamic import()s (Node's native TS type
                            // stripping works there; jest's CJS loader can't follow .ts)
  rewriteRequirePath: (p) => ...,   // retarget source-relative paths to the output dir
});
```

Use `runtime: 'shared'` for unit tiers that execute real TypeScript modules without a
build step — the host runner requires the generated module (suites self-register) and
calls `fw.run(ctx)`. This is how a React Native app's `.ts` modules can be tested directly,
via Node ≥22.6 type stripping.

## Python: `lang: 'python'`

Units also compile to **Python**, running on IKT's own small runtime
(`runtime/python/ikt_unit.py`, standard library only — no pytest):

```js
ikt.compileUnit(src, {
  lang: 'python',
  rewriteRequirePath: (p) => ...,   // as for node: source-relative FILE paths → output-relative
});
```

```bash
python3 runtime/python/ikt_unit.py generated/          # CLI: files or dirs, exit 1 on failure
```

or, from a host runner, `sys.path.insert(0, '<ikt>/runtime/python')`, then
`ikt_unit.run_modules(paths)` → `[Result(unit, test, ok, detail, seconds, skipped)]`.
The CLI takes `--junit FILE` (a JUnit XML report) and `-k TEXT` (only tests
whose `unit.test` name contains TEXT); a host writes the same report with
`ikt_unit.write_junit(results, path)`.

**`require` names a module two ways.** A dotted name (`"invoice"`,
`"pathlib"`) is an ordinary import, so the module must be importable by the host
(on `sys.path`). Anything with a `/` or a `.py` suffix is a **file**, loaded by
`load_file` relative to the generated module — authored relative to the `.ikt`
source and translated by `rewriteRequirePath`, exactly as node paths are.

Python-specific behaviour worth knowing:

- **Names are emitted as written.** API suites snake_case every call because
  they drive a generated client whose methods are snake_case. A unit calls real
  code, so inside a unit a required or helper name, and every method, keeps its
  spelling — otherwise `Path(...)` became `path(...)` and `.upperHex()` became
  `.upper_hex()`.
- **Tuples equal arrays.** `[...]` is IKT's only sequence literal and emits a
  list, so a function returning a tuple could never equal anything a source can
  write. The runtime's `assert.equal` compares lists and tuples (and dicts)
  structurally, recursively. `true` never equals `1`.
- **Dicts are indexed, not dotted.** `out.key` on a dict is attribute access in
  Python; write `out["key"]`.
- **`throw <expr>`** raises it if it is an exception, else wraps it
  (`as_error`); `return` works in `fn` helpers.
- **`mock` works** (see [Mocks in python](#mocks-in-python)); jest's automock
  (`mock "m" {}`) and `resolves` members are refused with a compile error —
  refused rather than dropped, because a test silently running against the real
  collaborator would pass for the wrong reason.
- Generated modules are **parse-checked** with `python3` after generation, as
  node output is with `vm.Script`; without a `python3` on PATH the check is
  skipped.

## Setup and teardown: `before each`, `after each`, `before all`, `after all`

```
unit "writing invoices" {
  require invoice from "invoice"
  require shutil from "shutil"
  require tempfile from "tempfile"
  require os from "os"

  before all {                      # once, before the unit's first test
    state.lines = [{ "price": 10, "qty": 1 }]
  }
  before each {                     # before every test
    state.folder = tempfile.mkdtemp()
  }
  after each {                      # after every test: passed, failed or skipped
    shutil.rmtree(state.folder)
  }

  test "an invoice is written into the folder" {
    path = invoice.write(state.lines, state.folder)
    assert.ok(os.path.exists(path))
  }
  test "every test gets a fresh, empty folder" {
    assert.equal(len(os.listdir(state.folder)), 0)
  }
}
```

- **`state`** is how a hook hands a value to the tests: `state.x = …` in a hook,
  `state.x` in a test or helper. It is one object per unit, shared by its hooks,
  helpers and tests, as a suite's `state` is. (`state a, b` may declare the names,
  for the reader; it is not required.) A plain local made in a hook stays in the
  hook.
- **Every after hook runs**: `after each` however the test ended (and after a
  failing `before each`), `after all` however the unit's tests and its
  `before all` ended.
- A failing **`before all`** fails every test of the unit (each reports
  `before all: …`); a failing **`before each`** fails that test. A failing
  **`after each`** fails the test it ran after; a failing **`after all`** is a
  failed result of its own, named `[after all]` (python) — on the node shared
  runtime it is a warning, as a suite's `after` is.
- Several hooks of one kind run in source order.
- **A bare `before { … }` / `after { … }` is a compile error in a unit.** In an
  API `suite` it means "once for the suite"; in a unit, say which you mean.
- Targets: python and node (both jest and `runtime: 'shared'`). jest gets its own
  `beforeAll`/`beforeEach`/`afterEach`/`afterAll`. swift/kotlin units refuse hooks.

## Patching: `patch(target, "name", value)`

Replace an attribute for one test and have it put back — after the test, whether
it passed, failed or skipped:

```
unit "currency conversion" {
  require invoice from "invoice"
  require rates from "rates"          # rates.fetch_rate calls an outside service

  test "converts at the rate the service gives" {
    patch(rates, "fetch_rate", (currency) => 1.25)   # for this test only
    assert.equal(invoice.convert(10, "EUR"), 12.5)
  }
  test "the next test has the real fetch_rate again" {
    assert.throws "the real service can't be reached from a test" {
      invoice.convert(10, "EUR")
    } catch (err) {
      assert.includes(err.args[0], "no network")
    }
  }
}
```

- **Where it is undone**: called in a test, in `before each` / `after each`, or in a
  helper they call → at the end of that test. Called in **`before all`** → at the
  end of the unit (every test sees it; the next unit does not). Undone newest first,
  and every undo runs even when one fails (a failing undo fails the test).
- **Returns the value it replaced**, so a fake can call through to the real thing.
- **`target`** is a module, class or object — or, in python, a dict such as
  `os.environ` (`patch(os.environ, "TZ", "UTC", true)`), or a module *name*
  (`patch("rates", "fetch_rate", fake)`).
- **A name the target does not have is refused** — a misspelling would patch
  nothing and the test would pass against the real code. Pass `true` as a fourth
  argument (`create`) to add one deliberately.
- **Called outside any test or hook** (at import time) it is an error, not a
  patch that lives for the rest of the process.
- Patch where the name is **looked up**: a module that did `from mod import fn`
  holds its own `fn`; patching `mod.fn` does not reach it — patch that module.
- Python: a class's `staticmethod`/`classmethod` is put back as it was.
- Targets: python and node `runtime: 'shared'`. Under jest it is a compile error
  (use `jest.spyOn`).

### From a helper module (python)

Most fixtures live in a `*_helpers.py` module the unit `require`s. The same
runtime functions work there, with the same scoping — they register on whichever
test (or `before all`) is running:

```python
import shutil, tempfile
from ikt_unit import patch, on_cleanup, skip, require_module, require_command

def fixed_rate(rate):
    """The rate service answers `rate`, for the current test only."""
    import rates
    patch(rates, "fetch_rate", lambda currency: rate)

def temp_folder():
    d = tempfile.mkdtemp()
    on_cleanup(lambda: shutil.rmtree(d, ignore_errors=True))   # same scope as a patch
    return d

def pdf_reader():
    return require_module("pypdf")          # the module, or this test is SKIPPED
```

`on_cleanup(fn)` runs `fn` at the end of the same scope (newest first, mixed with
patches). Called from `before all`, `temp_folder()` gives one directory for the
whole unit; from `before each` or a test, one per test.


**Outside IKT's runner.** A host that runs its own plain Python tests (and
wants them to share helpers that call `patch`) can open a scope per test:

```python
import ikt_unit
with ikt_unit.scope():          # patch/on_cleanup inside are undone on exit
    my_test()
```

and report `ikt_unit.IktSkip` (raised by `skip()` / `require_module()`) as a
skip rather than a failure.

## Mocks in python

`mock` (see the reference) also compiles for python. The module is imported as a
`require` would import it, and the named members are replaced by recording
doubles (`ikt_unit.MockFn`) for the unit's duration, then put back:

```
unit "asking the rate service" {
  mock rates from "rates" {
    fetch_rate returns 2              # every call answers 2, and is recorded
  }
  require invoice from "invoice"

  test "one conversion is one call, with the currency" {
    assert.equal(invoice.convert(5, "USD"), 10)
    assert.equal(len(rates.fetch_rate.mock.calls), 1)
    assert.equal(rates.fetch_rate.mock.calls[0][0], "USD")
  }
  test "calls are counted per test" {
    assert.equal(len(rates.fetch_rate.mock.calls), 0)
    rates.fetch_rate.mockReturnValue(3)            # for this test only
    assert.equal(invoice.convert(5, "USD"), 15)
  }
}
```

- A double answers its `returns` value (else `None`), records each call's
  positional arguments in `.mock.calls`, and can be reprogrammed with
  `mockReturnValue(v)` / `mockImplementation(fn)`. Before each test it is reset to
  the declaration — calls cleared, programming dropped.
- `mockFn()` and `mockReturns(v)` build a double anywhere an expression goes.
- Refused at compile time: a member-less `mock "m" {}` (jest's automock has no
  python meaning) and `resolves` members / `mockResolves` (node's promises).
- Refused at run time (the unit's tests fail with the reason): a member the module
  does not have, and a member some other loaded module imported **by name**
  (`from rates import fetch_rate`) — the double would not reach that copy. Use
  `patch(<that module>, "fetch_rate", …)` for it.

## Skipping: `skip("reason")`

A test that cannot run here says so, and is reported **skipped** — not passed, not
failed:

```
unit "PDF export" {
  require shutil from "shutil"

  test "pages break where the markdown says" {
    if shutil.which("qpdf") == null {
      skip("needs qpdf on PATH")
    }
    …
  }
}

unit "browser rendering" {
  before all {
    skip("no browser in this environment")    # every test of the unit is skipped
  }
  test "…" { … }
}
```

- In a test, `before each`, or a helper they call: that test is skipped. In
  `before all`: every test of the unit is. In a helper module raised while it is
  imported (`require_module(...)` at module level): the generated file reports one
  skipped `[import]` result.
- `after each` / `after all` still run after a skip; if one fails, the test is a
  failure after all.
- Python helpers: `skip(reason)`, `require_module(name)` (returns the module, or
  skips "needs the python module …"), `require_command(name)` (returns its path,
  or skips "needs the command … on PATH").
- **Reporting** (python): the CLI prints `skip unit › test — reason` and
  `N passed, M failed, K skipped`; a skip never changes the exit code; the JUnit
  report has `<skipped message="reason"/>` and a `skipped=` count. A `Result` has
  `skipped=True`, `ok=True` (a skip is not a failure, so a host written before
  skips existed keeps passing — but count `r.skipped` apart, or it reads as a
  pass), `detail` = the reason. `ikt_unit.counts(results)` →
  `(passed, failed, skipped)`.
- Node `runtime: 'shared'`: `runSuites` counts `skipped` and lists the test with
  `status: 'skip'` and its `reason`; `run()` returns `skipped` too. Under jest,
  `skip()` is a compile error (jest has no run-time skip).
## Native units: Swift and Kotlin

For one algorithm written twice (Swift for iOS, Kotlin for Android), a unit with `swift` /
`kotlin` members compiles to an XCTest class and a JUnit class from one source, so both ports are
held to the same answers. This form has its own, smaller grammar: each test is a list of
`expect` lines calling static methods with literal arguments.

### Grammar

```
unit "<TypeName>" {
  swift  "<SwiftType>"          # optional; defaults to <TypeName> (module via compile opt `module`)
  kotlin "<pkg.KotlinType>"     # optional; if it has a dot, the package is imported

  test "<name>" {
    expect <Type> <method>(<arg>, ...) [<op> <expected> [eps <accuracy>]]
    ...
  }
}
```

- **`<Type>`** ∈ `Int | Long | Double | Float | Bool | String` — required. It drives per-language literal
  typing (Kotlin is strict: `Float` → `f` suffix, `Double` → a decimal point, exact `==` gets a `0.0`
  delta). Swift infers from context.
- **`<arg>`** = `[label:] <literal>`. Swift **keeps** the label; Kotlin **drops** it to positional.
  A `0.4f` literal marks a **Float** argument (Swift emits `0.4`, Kotlin `0.4f`). Numbers accept
  scientific notation (`1e-6`).
- **`<op>`** ∈ `== != < > <= >=`. Omit the op+expected for a **truthy Bool** assertion.
- **`eps <accuracy>`** — float tolerance (Swift `accuracy:`, Kotlin delta).

### Output mapping

| `.ikt` | Swift (XCTest) | Kotlin (JUnit) |
|---|---|---|
| `expect Double factor(level: 6) == 0.5556 eps 1e-6` | `XCTAssertEqual(T.factor(level: 6), 0.5556, accuracy: 1e-6)` | `assertEquals(0.5556, T.factor(6), 1e-6)` |
| `expect Double factor(level: 10) == 1` | `XCTAssertEqual(T.factor(level: 10), 1)` | `assertEquals(1.0, T.factor(10), 0.0)` |
| `expect Float glide(level: 10, tick: 0.1) == 0.018 eps 1e-6` | `XCTAssertEqual(T.glide(level: 10, tick: 0.1), 0.018, accuracy: 1e-6)` | `assertEquals(0.018f, T.glide(10, 0.1), 1e-6f)` |
| `expect Bool spatialEnabled(level: 3)` | `XCTAssertTrue(T.spatialEnabled(level: 3))` | `assertTrue(T.spatialEnabled(3))` |
| `expect Double fibonacci(3) < 5` | `XCTAssertTrue(T.fibonacci(3) < 5)` | `assertTrue(T.fibonacci(3) < 5.0)` |

### Compile

```js
const ikt = require('ikt-tools');
ikt.compile(src, { lang: 'swift',  module: 'MyApp' });                    // final class <Type>GeneratedTests: XCTestCase
ikt.compile(src, { lang: 'kotlin', package: 'com.example.generated' });   // class <Type>GeneratedTest
```

Both generators emit a `// DO NOT EDIT` header; `sourceName` sets the file named in it. A typical
consumer compiles one `.ikt` to both files and writes them into the app's iOS and Android test dirs.

### Current scope

Covers pure functions whose arguments are **scalar literals**. Collections, enum values, object
construction, and variable bindings are not in the grammar yet — those assertions stay hand-written in the
native test targets. Adding enum/collection/variable literals (with a per-language value mapping table) is
the natural next extension.

