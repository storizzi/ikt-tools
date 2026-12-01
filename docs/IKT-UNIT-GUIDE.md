# IKT `unit` suites → Swift XCTest / Kotlin JUnit

The `unit` suite is IKT's third shape (alongside API `suite`s and BDD `scenario`s): **pure in-process
function assertions**, authored once and compiled to native mobile unit tests. It exists so a
cross-platform algorithm (ported line-for-line between Swift and Kotlin) can be *tested* line-for-line
from one source — extending the framework instead of skipping the test because the target didn't exist.

## Grammar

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

## Output mapping

| `.ikt` | Swift (XCTest) | Kotlin (JUnit) |
|---|---|---|
| `expect Double factor(level: 6) == 0.5556 eps 1e-6` | `XCTAssertEqual(T.factor(level: 6), 0.5556, accuracy: 1e-6)` | `assertEquals(0.5556, T.factor(6), 1e-6)` |
| `expect Double factor(level: 10) == 1` | `XCTAssertEqual(T.factor(level: 10), 1)` | `assertEquals(1.0, T.factor(10), 0.0)` |
| `expect Float glide(level: 10, tick: 0.1) == 0.018 eps 1e-6` | `XCTAssertEqual(T.glide(level: 10, tick: 0.1), 0.018, accuracy: 1e-6)` | `assertEquals(0.018f, T.glide(10, 0.1), 1e-6f)` |
| `expect Bool spatialEnabled(level: 3)` | `XCTAssertTrue(T.spatialEnabled(level: 3))` | `assertTrue(T.spatialEnabled(3))` |
| `expect Double fibonacci(3) < 5` | `XCTAssertTrue(T.fibonacci(3) < 5)` | `assertTrue(T.fibonacci(3) < 5.0)` |

## Compile

```js
const ikt = require('ikt-tools');
ikt.compile(src, { lang: 'swift',  module: 'MyApp' });                    // final class <Type>GeneratedTests: XCTestCase
ikt.compile(src, { lang: 'kotlin', package: 'com.example.generated' });   // class <Type>GeneratedTest
```

Both generators emit a `// DO NOT EDIT` header; `sourceName` sets the file named in it. A typical
consumer compiles one `.ikt` to both files and writes them into the app's iOS and Android test dirs.

## Current scope

Covers pure functions whose arguments are **scalar literals**. Collections, enum values, object
construction, and variable bindings are not in the grammar yet — those assertions stay hand-written in the
native test targets. Adding enum/collection/variable literals (with a per-language value mapping table) is
the natural next extension.

## jest-kind units: choosing the execution target

jest-kind `unit` suites (`require {…} from` + statement-block tests) compile to one of
two node targets:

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

## Python units: `lang: 'python'`

jest-kind units also compile to **Python**, running on IKT's own small runtime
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
`ikt_unit.run_modules(paths)` → `[Result(unit, test, ok, detail, seconds)]`.

**`require` names a module two ways.** A dotted name (`"mermaid_config"`,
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
- **`mock` is refused** with a compile error for now (node only) — refused
  rather than dropped, because a test silently running against the real
  collaborator would pass for the wrong reason.
- Generated modules are **parse-checked** with `python3` after generation, as
  node output is with `vm.Script`; without a `python3` on PATH the check is
  skipped.
