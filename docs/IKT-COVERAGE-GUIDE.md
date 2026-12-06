# Coverage guide: `ikt coverage`

`ikt coverage` answers one question about a project's `.ikt` tests: **of the things that
should be tested, which are, and how well?** "The things" are a list you keep: the API's
endpoints (an action catalog) or the features of a product (a feature registry). Each test says
which of them it is about by carrying their ids in brackets after its name.

This guide is for someone meeting it for the first time. It covers what coverage means here,
how to tag tests, the two kinds of catalog, the difference between *covered* and *strong*, how
to gate CI on it, and a worked example on the to-do app in
[`examples/todo-app`](../examples/todo-app/README.md).

- [What coverage means here](#what-coverage-means-here)
- [Tagging tests](#tagging-tests)
- [Catalogs and registries](#catalogs-and-registries)
- [Covered is not strong](#covered-is-not-strong)
- [Adding the last run's results](#adding-the-last-runs-results)
- [Gating CI](#gating-ci)
- [Configuring it in `ikt.project.js`](#configuring-it-in-iktprojectjs)
- [Worked example: the to-do app](#worked-example-the-to-do-app)
- [From code](#from-code)
- [Reference](#reference)

## What coverage means here

This is not line coverage. Nothing is instrumented and nothing has to run. `ikt coverage` reads
two things:

1. **A catalog**: the list of what should be tested. An entry has an id such as `todos-create`
   or `patch-undone`.
2. **The `.ikt` sources**: every `test` and `scenario`, and the ids in the brackets after its
   name.

An entry is **covered** when at least one test is tagged with its id. Because the answer comes
from the sources, it is never out of date: rename a test's tag, delete the test, and the next
`ikt coverage` says so.

Each entry ends up as one of:

| Status | Means |
|---|---|
| covered | a test is tagged with it (for a parent: every child is covered, see below) |
| partial | a parent of which only some children are covered |
| uncovered | no test is tagged with it |

And, separately, **strong** or not: does a tagged test check an outcome that could be wrong?
(See [Covered is not strong](#covered-is-not-strong).)

Two more things are reported:

- **Orphan tags**: an id in a test that no catalog has. It is usually a renamed or removed
  entry, or a typo. `--strict` fails on them.
- **Known gaps**: a registry's `notCovered` list, the things you have decided not to test, each
  with a reason. They are listed, not counted.

## Tagging tests

The ids go in brackets straight after the test's name. A suite test has always needed them:

```
suite todos {
  test "an unknown todo is a 404" [todos-get] {
    assert.throws "should be refused" {
      client.todos.todosGet("nope")
    } catch (err) {
      assert.statusError(err, 404)
    }
  }
}
```

A **scenario** takes the same list, before any `with (…)` table:

```
scenario "Completing a todo" [todos-create, todos-complete, todos-get] {
  …
}

scenario "Titles are cleaned" [todos-create] with (typed, stored) [
  ("  Buy   milk ", "Buy milk"),
] {
  …
}
```

A **unit test** may carry ids too (new in this release; they are optional there):

```
unit "due dates" {
  require rules from "../../rules/todo_rules"

  test "the patch is gone in the next test" [patch-undone] {
    assert.equal(rules.today(), realToday)
  }
}
```

The same goes for a native unit (`swift "…"` / `kotlin "…"`).

The rules:

- Ids are separated by commas. The list may wrap over several lines and end with a comma. An id
  may be quoted (`"odd id"`). A reserved word is fine as an id (`[scenario, test]`).
- An action id and a feature id can share one bracket: `[todos-get, api-suite-node]`. Each
  catalog picks out its own ids. With only one of the catalogs loaded, the others' ids show as
  orphans.
- Only the bracket right after a name is read. An array literal in the body, or ids in a
  comment, are not tags.

### What the ids become in generated code

A suite test's ids were already in its output. For a unit test, untagged units compile exactly
as before, and a tagged one gets:

| Target | Output |
|---|---|
| node, IKT's shared runtime | `test("name", ['a', 'b'], async …)`; the result row carries `ids` |
| node, jest | a `// covers: a, b` comment above the `test(…)` |
| python (`ikt_unit.py`) | `test("name", _test_0, ids=["a", "b"])`; `Result.ids`; `<property name="ikt.ids">` in JUnit |
| swift (XCTest), kotlin (JUnit) | a `// covers: a, b` comment above the test function |

Native units only get a comment because XCTest and JUnit have no place for test metadata that
survives into their reports without app-side code. Coverage doesn't need it, because it reads
the `.ikt` source. When you give native results to `ikt coverage`, they are matched by unit and
test name (see [Adding the last run's results](#adding-the-last-runs-results)).

## Catalogs and registries

`--catalog` takes either kind of file, and tells them apart by their content.

**An action catalog** is the same file `ikt.compile` takes to build the API client. It is an
array (or `{ "actions": [...] }`) of entries with an `id`:

```json
[
  { "id": "todos-create", "method": "POST", "path": "/api/todos" },
  { "id": "todos-get", "method": "GET", "path": "/api/todos/{id}" }
]
```

Tests call actions through the client: `client.<namespace>.<camelCase id>(…)`, so
`todos-create` is called as `todosCreate`. A `callName` field overrides the method name. Because
the calls are visible, an action's strength is judged from them (below).

**A feature registry** describes features rather than endpoints:

```json
{
  "version": 1,
  "features": [
    {
      "featureId": "patch",
      "shortName": "patch()",
      "description": "patch(target, name, value) swaps a function for one test.",
      "categories": ["unit"],
      "parentIds": []
    },
    {
      "featureId": "patch-undone",
      "shortName": "patch() is undone",
      "description": "The next test sees the real function again.",
      "categories": ["unit"],
      "parentIds": ["patch"]
    }
  ],
  "notCovered": [
    { "id": "personas", "why": "The to-do app has no users." }
  ]
}
```

`longName` is optional. Any other fields are kept and passed through to the JSON report, so a
registry can carry your own data.

Either kind of entry may say `kind` (a string or a list). When results are given, only result
rows of that kind count for the entry. The to-do app uses it to say a feature is proven by its
Python run, not its Node one.

`categories` groups the summary ("By category"). An action catalog's single `category` field
counts as one category.

### Parents

An entry is a **parent** when other entries name it in `parentIds`. The rule:

- A parent is **covered** when every child is covered (each child judged the same way, down the
  tree).
- It is **partial** when at least one child is covered, or when it is tagged itself but some
  child is not.
- Otherwise it is **uncovered**.
- It is **strong** when every child is strong.

A parent's own tag never makes up for an untested child. The point of listing children is to
say "this feature is these things". If one of them has no test, the feature doesn't either.
Partial counts as not covered in the percentages.

Unknown parents, cycles in `parentIds`, ids that appear in two catalogs, and `notCovered`
entries without a `why` are reported as **problems** (`--strict` fails on them).

## Covered is not strong

A tag says a test is *about* something. It doesn't say the test *checks* it:

```
test "the list includes it" [todos-list] {
  res = client.todos.todosList()
  assert.isArray(res)          # true for [], for a list of the wrong todos…
  assert.notEmpty(res)         # …and for any other todos
}
```

That test passes as long as the endpoint answers with any non-empty list, so it would still
pass if the todo just created were missing. Compare:

```
test "a new todo is in the list" [todos-list] {
  made = client.todos.todosCreate({ title: "Buy milk" })
  res = client.todos.todosList()
  assert.ok(res.some((t) => t.id == made.id && t.title == "Buy milk"))
}
```

Both tests cover `todos-list`. Only the second is **strong**: it can fail because the value is
wrong.

The rules are kept simple so you can predict the verdict.

**Strong assertions** can fail for a wrong value:

- `equal`, `strictEqual`, `deepEqual` (and their `not` forms), `statusError`, `shape`,
  `shapeExact`, `includes`, `notIncludes`, `greaterThan` / `lessThan` (and `OrEqual`), `match`,
  `lengthOf`.
- `assert.ok(expr)` / `isTrue` when `expr` compares something (`==`, `<`, `.includes(…)`,
  `.some(…)`, `!res.secret`) or calls a predicate (`ok(fits(x))`, though not a call on
  `client.` or `ctx.`, which is a response, not a predicate).
- A WebSocket `expect sock { … }` and a native unit's `expect <Type> fn(…)`.
- `store.assert*`, `mongo.assert*`, and the text/role/gone waits of `browser.*` and `screen.*`.

**Weak assertions** only prove that something came back: `ok(value)`, `isObject`, `isArray`,
`hasProperty`, `notEmpty`, a comparison with `null` / `undefined`, `typeof`, `.length > 0`.

**Conditional assertions** count as weak. That means one inside `if state.… { }` (it can be
skipped) or inside a bare `try { }` (it swallows its own failure). A scenario's `after { }` and a
bare `try { }` are clean-up, and their calls don't count.

**Feature entries** are strong when a tagged test holds at least one unconditional strong
assertion.

**Action entries** are judged by their calls. A tagged test must call the action, and the call
must be *verified*. A call is verified in either of two ways:

- a strong assertion follows it before the next call to a different write action (a `method`
  other than GET), so `create → get → assert.equal` verifies the create through its read-back;
- or a later strong assertion reads the variable the call's result went into.

A call inside `assert.throws { } catch (e) { assert.statusError(e, 400) }` checks a refusal. If
that is all a test does with the action, its verdict is **refusal-only**: useful, but nothing
shows the action ever succeeds. A test tagged with an action it never calls is weak
(**tag only**).

Steps are expanded where a scenario calls them, so an assertion in a `then "…"` step counts for
the scenario.

The verdicts `ikt coverage --strength` lists are:

| Verdict | Means |
|---|---|
| `strong` | a tagged test checks an outcome |
| `weak` | tagged, but only weak or conditional assertions (or, for an action, a tag only) |
| `refusal-only` | the action is only ever checked failing |
| `weak-child` | a parent whose children are not all strong (the children are named) |
| `untested` | no tagged test |

### When your project calls actions another way

The defaults cover IKT's own constructs. App-specific shapes are options, not built in:

- `strongCalls`: more call names that are themselves assertions, where `*` stands for any rest
  of a name: `'audit.assertLogged'`, `'audit.assert*'`. Set `defaultStrongCalls: false` to drop
  IKT's list.
- `rawCalls`: patterns for calls that name an action in a string rather than through the client.
  Capture group 1 is the id, for example `'\\bhttp\\.readAction\\(\\s*"([a-z0-9-]+)"'`. A call
  found this way is judged like a client call.

## Adding the last run's results

Coverage comes from the sources, so it never needs a run. With `--results`, it also says how
each entry's tests *ran*: `pass`, `fail`, `skip`, `compiled` (generated and compiled but not
run, as with Kotlin here) or `not-run`.

It reads:

- IKT run JSON: `{ "tests": [...] }` from `runSuites` in `runtime/node`, `{ "results": [...] }`,
  or a bare array of rows `{ suite, name, status, ids?, kind? }`;
- the `{ "<id>": { status } }` map that `getTestedActions()` returns;
- JUnit XML, including the `ikt.ids` property that Python units write.

A row that carries `ids` counts for those ids. Otherwise it is matched to a source test by
container (the suite, unit or scenario) and test name. A data-driven scenario's rows are named
`<name> [<row>]`, and they match too.

When an entry has several tagged tests or rows, it reports the first of these that any of them
has: fail, pass, compiled, skip, not-run. So one failure shows, and a pass anywhere outranks a
skip elsewhere.

Results older than the newest `.ikt` source are **stale**. They are ignored, because they might
belong to a test that has changed since, and the report says why.
`--use-stale-results` shows them anyway. `--require-fresh-results` fails when there are none or
they are stale.

## Gating CI

`ikt coverage` exits **0** when its gates pass, **1** when one fails, and **2** for a usage error
(an unknown flag, or nothing to read).

| Flag | Fails when |
|---|---|
| `--strict` | there is an orphan tag, or a catalog or source problem |
| `--min-coverage N` | fewer than N% of entries are covered |
| `--min-strong N` | fewer than N% of entries are strong |
| `--require-fresh-results` | `--results` are missing or stale |
| `--baseline FILE` | something newly falls short, or something on the baseline is now fine |

### The ratchet: a baseline and its exemptions

A floor such as `--min-strong 90` lets a strong entry turn weak while another turns strong, and
nobody notices. A **baseline** pins the list instead. It is a file of the ids that are allowed to
fall short today:

```json
{
  "uncovered": [],
  "notStrong": ["api-hooks-state", "helper-skip"]
}
```

With `--baseline`, an entry that newly falls short fails ("not on the baseline"). So does one on
the baseline that is now fine ("take it off"), so the list only ever shrinks.
`ikt coverage --write-baseline` rewrites it from the current tree. The lists are `uncovered`,
`notStrong` and, if you add it, `notInScenario`. Only leaf entries are listed, because a parent
falls short exactly when one of its children does.

Next to it, an **exemptions** file says why each entry is there:

```json
{
  "reasons": {
    "nothing-to-check": { "description": "The test is about being skipped.", "reviewDays": 365 }
  },
  "notStrong": {
    "helper-skip": {
      "reason": "nothing-to-check",
      "notes": "skip() from a helper module: skipped before its assertion runs.",
      "listedAt": "2026-12-06",
      "reviewBy": "2028-06-01"
    }
  }
}
```

`--write-baseline` adds an empty record for each new entry and removes records that are no
longer listed. When both files are given, these each fail the check:

- a record with no reason;
- a reason missing from `reasons` (when `reasons` is given);
- a `reviewBy` date that has passed;
- a record for an id that isn't on the baseline.

`ikt coverage --exemptions-list` prints the records, the ones due first. Add `--due` for those
due within 14 days.

A CI job usually runs:

```bash
ikt coverage --strict --min-coverage 100 --baseline coverage-baseline.json --exemptions coverage-exemptions.json
```

Or, with the settings in `ikt.project.js`, just `ikt coverage`.

## Configuring it in `ikt.project.js`

With no `--source` or `--catalog`, `ikt coverage` reads the `coverage` block of the project's
`ikt.project.js`. The project is the one you are in, or one you name (`ikt coverage my-app`,
`ikt coverage path/to/dir`). Paths are relative to the project root. Flags given on the command
line override the block.

```js
module.exports = {
  name: 'my-app',
  tiers: [ /* … */ ],
  coverage: {
    sources: ['tests-ikt'],                 // .ikt files or folders
    catalogs: ['actions.json', 'features.json'],
    results: ['.ikt-results/last.json'],    // optional
    strict: true,
    minCoverage: 90,
    minStrong: 75,
    baseline: 'coverage-baseline.json',
    exemptions: 'coverage-exemptions.json',
    // requireFreshResults, useStaleResults, skipDirs, strongCalls, rawCalls,
    // defaultStrongCalls, title
  },
};
```

`skipDirs` lists folder names left out when looking for `.ikt` files. `node_modules` and folders
whose names start with `.` are always left out.

## Worked example: the to-do app

[`examples/todo-app`](../examples/todo-app/README.md) is a small API and web page, tested every
way IKT can. It is also how IKT checks that its own features work. It has two catalogs:

- [`actions.json`](../examples/todo-app/actions.json): the seven endpoints (`todos-create`,
  `todos-list`, …);
- [`features.json`](../examples/todo-app/features.json): a registry of the 60 IKT features the
  example exercises (`patch`, `scenario-data-driven`, `native-swift`, …), plus 15 `notCovered`
  entries with a reason.

Each test carries both kinds of id, for example in
[`ikt/api/todos.ikt`](../examples/todo-app/ikt/api/todos.ikt):

```
test "a new todo is stored with a clean title" [todos-get, api-suite-node] { … }
```

Its [`ikt.project.js`](../examples/todo-app/ikt.project.js) holds the settings:

```js
coverage: {
  sources: ['ikt'],
  catalogs: ['features.json', 'actions.json'],
  strict: true,
  minCoverage: 100,
  baseline: 'coverage-baseline.json',
  exemptions: 'coverage-exemptions.json',
},
```

So, in that folder:

```
$ ikt coverage --strength
IKT coverage
============
Catalogs: features.json (60 features), actions.json (7 actions)
Sources:  9 .ikt file(s), 38 tests/scenarios, 35 tagged

Entries:     67
Covered:     67 (100%)
Strong:      62 (92.5%) — a tagged test checks an outcome that can be wrong
Weak:        5 — tagged, outcome never asserted
Uncovered:   0
Orphan tags: 0
Known gaps:  15 (notCovered, with a reason)

By category (strong / covered / entries):
  api         █████████████████░░░ 12/14/14
  …
  unit        ██████████████████░░ 26/29/29

Weakly checked (5) — tagged, but no tagged test checks an outcome:
  weak-child   skip — not strong: helper-skip
  weak-child   helper-module — not strong: helper-skip
  weak         helper-skip
      at ikt/units/python-only.ikt:71  exporting todos › reminders are sent
  weak-child   api-suite-node — not strong: api-hooks-state
  weak         api-hooks-state
      at ikt/api/todos.ikt:32  todos › the list includes it

Baseline coverage-baseline.json: 0 new shortfall(s), 0 to take off
```

Here is how to read it:

- Everything is covered. The two weak leaves are on the baseline, each with a reason in
  `coverage-exemptions.json`:
  - `helper-skip` is a test whose whole point is to be skipped.
  - `api-hooks-state` is the weak "the list includes it" test above. It is kept weak because the
    same file also compiles to Bash, which has no arrow functions to search the list with, and
    `tidying.ikt` checks the list strongly.
- `skip`, `helper-module` and `api-suite-node` are parents. They are only as strong as their
  weakest child, and the report names that child.

Breaking things shows what the check catches:

- Rename the tag `[patch-undone]` to `[patch-undun]`. `ikt coverage` then fails three ways: an
  orphan tag `patch-undun`, coverage below 100%, and a new shortfall not on the baseline.
  `patch`, its parent, turns partial.
- Change a strong test's `assert.equal` into `assert.isObject`. The baseline catches it as newly
  `notStrong`.
- Make a weak test strong. The baseline then says to take it off (`--write-baseline`), so the
  gain can't be quietly lost later.

With results, [`run.js`](../examples/todo-app/run.js) writes one row per test with its `kind`
(`unit-node`, `api-python`, `native-swift`, …) and its `ids`. Each feature's `kind` in the
registry then picks out the run that proves it:

```bash
node run.js --json /tmp/results.json
ikt coverage --results /tmp/results.json
```

`npm test` does exactly this, in
[`test/todo-app-features.test.js`](../test/todo-app-features.test.js). On top of the gates, it
checks the example's own rule, `runs`, for each feature:

- `always` means the feature's test passed;
- `if-tool:swift` means it passed, or was reported skipped when Swift isn't installed;
- `compile-only` means it compiled.

## From code

`ikt coverage` is a thin wrapper over `ikt-tools/tools/coverage`:

```js
const cov = require('ikt-tools/tools/coverage');

const report = cov.coverage({
  root: __dirname,
  sources: ['ikt'],
  catalogs: ['features.json', 'actions.json'],   // paths, or parsed JSON
  results: ['results.json'],                      // optional
  baseline: 'coverage-baseline.json',             // optional
  exemptions: 'coverage-exemptions.json',         // optional
  // strongCalls, rawCalls, defaultStrongCalls, skipDirs, useStaleResults
});
const failures = cov.gate(report, { strict: true, minCoverage: 100, minStrong: 90 });
console.log(cov.format(report, { strength: true }));
process.exitCode = failures.length ? 1 : 0;
```

| Export | Does |
|---|---|
| `coverage(options)` | the report, as below |
| `gate(report, { strict, minCoverage, minStrong, requireFreshResults })` | a list of failure messages (the baseline's are always included) |
| `format(report, { strength, scenarioGaps, untestedOnly })` | the text report |
| `loadCatalog(pathOrJson, { root })` | one catalog as entries, with its problems |
| `readResults(fileOrJson, { root })` | one results file's rows, from run JSON or JUnit |
| `writeBaseline(report, file, { exemptionsFile })` | write the ratchet files |
| `exemptionRows(baselineFile, exemptionsFile, { within, on })` | the records, due first (`within` days, default 14) |
| `main(argv, io)` | the command line; returns the exit code |

`ikt-tools/tools/coverage-strength` holds the source reader and strength rules on their own
(`analyseSources`, `classifyAssertion`, `okExpressionIsStrong`, `DEFAULT_STRONG_CALLS`), for
tooling that wants them without catalogs.

## Reference

### The report (`--json`)

```
{
  summary: { entries, covered, partial, uncovered, strong, weak, orphans, knownGaps,
             scenarioGaps, coveragePercent, strongPercent, results? },
  catalogs: [{ path, type: 'actions'|'features', entries, notCovered }],
  sources: { files, tests, tagged, newestMtime },
  entries: [{
    id, name, catalog, categories, parentIds, children, kind,
    status: 'covered'|'partial'|'uncovered', strong, verdict, inScenario,
    tests: [{ site: 'file:line', kind: 'test'|'scenario', container, name, scenario, unit,
              verdict, called, results: [{ status, kind }] }],
    result: 'pass'|'fail'|'skip'|'compiled'|'not-run'|null,
    …any other catalog fields
  }],
  orphans: [{ id, sites }],
  knownGaps: [{ id, why }],
  problems: [string],
  results: { used, rows, files: [{ path, exists, stale, rows, mtime }] },
  baseline: { file, exists, regressions: [{ list, id }], fixed: [{ list, id }], problems } (with --baseline),
  gate: { failures: [string] }      (set by gate(); the command's --json has it)
}
```

### Command line

```
ikt coverage [project|dir] [options]

  --source DIR|FILE      .ikt sources (repeatable)
  --catalog FILE         an action catalog or feature registry (repeatable)
  --results FILE         last run's results: IKT run JSON or JUnit XML (repeatable)
  --json                 the whole report as JSON
  --untested-only        only what is not covered, orphans and problems
  --strength             list what is covered but only weakly checked
  --scenario-gaps        list what no scenario covers
  --strict               fail on orphan tags and catalog/source problems
  --min-coverage N       fail below N% covered
  --min-strong N         fail below N% strong
  --require-fresh-results   fail when the results are missing or older than the sources
  --use-stale-results    show results even when older than the sources
  --baseline FILE        ratchet: fail when something newly falls short, or is now fine
  --exemptions FILE      why each baseline entry is exempt (checked with --baseline)
  --write-baseline       write the baseline (and exemption records) from this tree
  --exemptions-list [--due]  list the exemption records (--due: review within 14 days)
```
