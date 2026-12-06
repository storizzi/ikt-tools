# One app, tested every way IKT can

A tiny to-do app (a JSON API and one web page), with tests for it written in `.ikt` and
compiled to every language IKT targets. If you are new to IKT, follow one thing, "a to-do",
through each kind of test: the rules as unit tests, the API from three languages, the same
story as Given/When/Then scenarios, and finally a real browser clicking the page.

Nothing to install beyond Node 18+. Python 3, Swift, bash/curl/jq and Playwright each unlock
more of it. When one is missing, that part is reported **skipped**, with the reason.

```bash
node generate.js          # compile ikt/**/*.ikt into generated/
node run.js               # start the server, run everything, stop the server
node run.js api-bash ui   # or only some kinds
node server.js 3000       # the app on its own: open http://localhost:3000
```

## What you want to test, and where it is

| You want to test… | Write it in | IKT compiles it to | Runs on |
|---|---|---|---|
| Plain functions (the rules), in JS **and** Python from one file | [`ikt/units/rules.ikt`](ikt/units/rules.ikt) | `generated/node/units/rules.test.js`, `generated/python/units/rules.py` | IKT's Node runner; `runtime/python/ikt_unit.py` |
| Python-only unit features: `mock`, patching `os.environ`, helper modules | [`ikt/units/python-only.ikt`](ikt/units/python-only.ikt) | `generated/python/units/python_only.py` | `ikt_unit.py` |
| The same rule ported to Swift and Kotlin (a phone app's code) | [`ikt/native/todo-rules.ikt`](ikt/native/todo-rules.ikt) | `generated/swift/TodoKit/…/TodoRulesGeneratedTests.swift` (XCTest), `generated/kotlin/TodoRulesGeneratedTest.kt` (JUnit) | `swift test`; Kotlin: compiled only |
| The HTTP API, from Node, Python and Bash | [`ikt/api/todos.ikt`](ikt/api/todos.ikt) | `generated/node/api/todos.test.js`, `generated/python/api/todos.py`, `generated/bash/api/todos.sh` | IKT's Node runner; `runtime/python/ikt_api.py`; bash + curl + jq |
| The API with arrow functions, `waitUntil`, dates, `shapeExact` | [`ikt/api/tidying.ikt`](ikt/api/tidying.ikt) | Node and Python (Bash can't do these) | as above |
| A user's story as Given/When/Then, with reusable steps | [`ikt/scenarios/todos.ikt`](ikt/scenarios/todos.ikt), [`ikt/steps/todo-steps.ikt`](ikt/steps/todo-steps.ikt) | `generated/{node,python}/scenarios/`, `generated/{node,python}/steps/` | as the API suites |
| The page in a real browser | [`ikt/ui/add-todo.ikt`](ikt/ui/add-todo.ikt), [`ikt/ui/empty-title.ikt`](ikt/ui/empty-title.ikt) | `generated/node/ui/*.js` | `runtime/web-driver` (Playwright) |

## The app and the pieces around the tests

```
todo-app/
  server.js            the app: an in-memory JSON API + public/index.html
  public/index.html    the page (add, tick, see "N open, M done")
  rules/               the rules, twice: todo_rules.js and todo_rules.py
  native/              the due-date rule in Swift and Kotlin
  actions.json         the action catalog: one entry per endpoint
  ikt/                 the tests (.ikt): units, native, api, steps, scenarios, ui
  helpers/             what the generated tests are given (clients, bash runtime, tool checks)
  generate.js          ikt/ → generated/<language>/<kind>/
  run.js               runs each kind, prints a section per kind, --json for results
  features.json        every IKT feature this example checks: a registry for `ikt coverage`
  ikt.project.js       where `ikt coverage` finds the catalogs and tests (see the last section)
  coverage-*.json      the coverage baseline and why each entry on it is there
  generated/           compiler output (not committed; `node generate.js` rebuilds it)
```

The API ([`server.js`](server.js)):

| Action id | Request | Answer |
|---|---|---|
| `todos-list` | `GET /api/todos` | `[todo, …]` |
| `todos-create` | `POST /api/todos {title, due?}` | `201 todo`, or `400 {error}` (empty, too long or not text) |
| `todos-get` | `GET /api/todos/{id}` | `todo`, or `404 {error}` |
| `todos-complete` | `POST /api/todos/{id}/complete` | `todo` |
| `todos-delete` | `DELETE /api/todos/{id}` | `{deleted}` |
| `todos-summary` | `GET /api/summary` | `{total, done, open}` |
| `todos-tidy` | `POST /api/tidy` | `202`; done todos disappear 300 ms later |

A todo is `{id, title, done, due, label}`; `label` is "due today", "overdue", "done" and so on,
from the rules.

---

## 1. Unit tests: one file, two languages

[`ikt/units/rules.ikt`](ikt/units/rules.ikt) tests the rules. The same file is compiled to
JavaScript (against `rules/todo_rules.js`) and to Python (against `rules/todo_rules.py`). It
shows plain tests, `assert.throws`, `assert.shape`, `patch()`, all four hooks with `state`, and
`skip()`.

```
unit "due dates" {
  require rules from "../../rules/todo_rules"

  test "a todo due today says so" {
    patch(rules, "today", () => "2026-12-06")
    assert.equal(rules.dueLabel("2026-12-06"), "due today")
  }
}
```

Node (`generated/node/units/rules.test.js`):

```js
  test("a todo due today says so", [], async (ctx, assert) => {
    await _iktRunEach(_iktEach, async () => {
      await _iktPatch(rules, 'today', () => '2026-12-06');
      await assert.equal(rules.dueLabel('2026-12-06'), 'due today');
    });
  });
```

Python (`generated/python/units/rules.py`):

```python
  def _test_0():
    _ikt_patch(rules, "today", lambda : "2026-12-06")
    assert_.equal(rules.dueLabel("2026-12-06"), "due today")
  test("a todo due today says so", _test_0)
```

`patch()` lasts until the test ends (pass or fail), so the next test sees the real clock.
`generate.js` compiles the Node file with `runtime: 'shared'` (IKT's own runner): `patch()` and
`skip()` need it, and it keeps the example free of jest.

To write one `.ikt` for both languages, stick to what both can say: `len(x)` rather than
`x.length`, `list = [a, b]` rather than `list.push(b)`, and `x["due"]` for a field of a dict you
built yourself. The Python compiler refuses the JavaScript forms with a message naming the
Python one. The Python rules keep the JS function names (`cleanTitle`), because a unit calls
them as written.

[`ikt/units/python-only.ikt`](ikt/units/python-only.ikt) adds what only Python units have:
`mock rules from "todo_rules" { today returns "…" }` (with `.mock.calls` and
`mockReturnValue`), `patch(os.environ, "TODO_THEME", "dark", true)`, and a plain helper module
([`helpers/todo_helpers.py`](helpers/todo_helpers.py)) that uses `ikt_unit.on_cleanup`,
`require_command("git")`, `require_module("yaml")` and `skip(...)`. A test that needs something
this machine lacks is **skipped**, never passed.

## 2. Native units: Swift and Kotlin

[`ikt/native/todo-rules.ikt`](ikt/native/todo-rules.ikt) checks the due-date rule as ported to
[`native/TodoRules.swift`](native/TodoRules.swift) and [`native/TodoRules.kt`](native/TodoRules.kt):

```
unit "TodoRules" {
  swift "TodoRules"
  kotlin "com.example.todo.TodoRules"

  test "days until due become words" {
    expect String labelForDays(days: 0) == "due today"
  }
}
```

```swift
    func test_days_until_due_become_words() {
        XCTAssertEqual(TodoRules.labelForDays(days: 0), "due today")
```

```kotlin
    @Test fun days_until_due_become_words() {
        assertEquals("due today", TodoRules.labelForDays(0))
```

Swift keeps the argument label, Kotlin drops it. `generate.js` wraps the Swift file in a small
Swift package (`generated/swift/TodoKit`, with a copy of `TodoRules.swift`), and `run.js` runs
`swift test` there when Xcode is installed (the first build takes about 20 seconds; set
`IKT_TODO_SKIP_SWIFT=1` to leave it out). The Kotlin file is only compiled: to run it, put it
in a Gradle project's `src/test/kotlin` next to `TodoRules.kt`, with JUnit 5 and `kotlin-test`.

## 3. API tests: one file, three languages

[`ikt/api/todos.ikt`](ikt/api/todos.ikt) calls the server through the action catalog
([`actions.json`](actions.json)). `client.todos.todosComplete(id)` is the action
`todos-complete`; `[todos-complete, todos-get]` after a test's name says which actions it
covers, and an id the catalog doesn't have is a compile error.

```
  test "a todo can be completed" [todos-complete, todos-get] {
    client.todos.todosComplete(state.id)
    res = client.todos.todosGet(state.id)
    assert.equal(res.label, "done")
  }
```

```js
  test('a todo can be completed', ['todos-complete', 'todos-get'], async (ctx, assert) => {
    await ctx.client.todos.todosComplete(state.id);
    const res = await ctx.client.todos.todosGet(state.id);
    assert.equal(res.label, 'done');
  });
```

```python
  def test_todos_1(ctx, assert_):
    ctx["client"].todos.todos_complete(state["id"])
    res = ctx["client"].todos.todos_get(state["id"])
    assert_.equal(res.label, "done")
```

```bash
test_todos_1() {
  local res
  api_call POST "/api/todos/$TODOS_ID/complete"
  res=$(api_call GET "/api/todos/$TODOS_ID")
  assert_equal "$(echo "$res" | jq -r '.label // empty')" "done" || return 1
}
```

Each language is given a client: Node gets [`helpers/client.js`](helpers/client.js) (fetch),
Python [`helpers/todo_client.py`](helpers/todo_client.py) (over `ikt_api.JsonClient`), and Bash
the functions in [`helpers/ikt-bash.sh`](helpers/ikt-bash.sh) (`api_call`, `run_test`,
`assert_equal`…, about a hundred lines of bash 3.2). IKT ships runners for Node and Python but
not for Bash, so this example carries its own.

Bash is the most limited target: no arrow functions, `waitUntil` or spread, and `false` is
written `0`. So `todos.ikt` sticks to what all three can do, and
[`ikt/api/tidying.ikt`](ikt/api/tidying.ikt) (Node and Python only) uses the rest:
`todos.find(t => t.id == state.milk)`, `isoDate(-2 * 86400000)` for "two days ago",
`assert.shapeExact`, a `for`/`if`, and `waitUntil` for the server that tidies 300 ms after it
answers:

```
    ids = waitUntil(() => client.todos.todosList().map(t => t.id), (ids) => !ids.includes(state.tea),
                    { tries: 20, intervalMs: 100, message: "the done todo was tidied away" })
```

## 4. Scenarios: Given / When / Then

[`ikt/scenarios/todos.ikt`](ikt/scenarios/todos.ikt) tells the same story as a user would.
Each scenario is one test that runs top to bottom. Steps
([`ikt/steps/todo-steps.ikt`](ikt/steps/todo-steps.ikt)) are named, reusable pieces with
parameters, and share `state` with the scenario that calls them.

```
step "a todo exists" (title) {
  res = client.todos.todosCreate({ title: title })
  state.id = res.id
}

@smoke
scenario "Completing a todo" [todos-create, todos-complete, todos-get] {
  state id
  given "a todo exists" ("Buy milk")
  when "it is completed" ()
  then "its label is" ("done")
  and {
    assert.equal(client.todos.todosGet(state.id).done, true)
  }
  after {
    try { client.todos.todosDelete(state.id) }
  }
}
```

```js
  test('Completing a todo', ['todos-create', 'todos-complete', 'todos-get'], async (ctx, assert) => {
    // Given: a todo exists
    await steps['a todo exists'](ctx, state, assert, 'Buy milk');
    // When: it is completed
    await steps['it is completed'](ctx, state, assert);
    // Then: its label is
    await steps['its label is'](ctx, state, assert, 'done');
    // Then
    assert.equal((await ctx.client.todos.todosGet(state.id)).done, true);
  });
```

The file also has a `background` (runs before every scenario), `expect` (another name for
`then`), and a data-driven scenario, `scenario "Titles are cleaned" with (typed, stored) [ … ]`,
which becomes one test per row. All of it compiles to Python too. `generate.js` tells the
compiler where the steps are: `stepModules: [{ varName, path: '../steps/todo-steps', module:
'steps.todo_steps' }]` (`path` for Node's `require`, `module` for Python's `import`).

## 5. The page in a browser

[`ikt/ui/add-todo.ikt`](ikt/ui/add-todo.ikt) is the "completing a todo" story again, clicking
the page instead of calling the API:

```
profile "laptop" {
  driver: "web"
  viewport: 1024, 700
}

@ui
scenario "Adding and completing a todo in the page" {
  given {
    use profile "laptop"
    browser.navigateTo("/")
  }
  when {
    browser.fillField("#title", "Water the plants")
    browser.clickSelector("#add")
    browser.waitForText("Water the plants")
  }
  ...
}
```

A `@ui` scenario compiles to a module exporting `run({ browser, … })`. `run.js` is the harness:
it creates a driver with `require('ikt-tools/runtime/web-driver').createDriver({ driver:
'playwright', baseUrl })`, maps `use profile` onto `setViewport`, and runs each scenario. Each UI
file holds one scenario (the compiler refuses two).

Playwright is not a dependency of IKT or of this example. To run the browser tests:

```bash
npm install playwright && npx playwright install chromium      # in this folder, or:
IKT_WEB_DRIVER_FROM=/path/to/a/project/with/playwright node run.js ui
IKT_WEB_DRIVER_CHROMIUM=/path/to/chrome-headless-shell node run.js ui   # a browser you already have
```

Without it, `ui` is reported skipped and says why.

**Phones.** The same scenario style drives iOS simulators and Android emulators: tag a
scenario `@ios` / `@android` and give it a profile with `driver: "ios"`, `"android"` or
`"mobile"` (see the scenarios guide, *Device Profiles* and *Multi-Platform Scenarios*). That
needs a real app on the device, so this example stays in the browser.

## 6. Running it

`run.js` starts the server on a free port, runs each kind under its own header, stops the
server and exits 1 if anything failed:

```
━━ unit-node ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ unit-python ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ native ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ api-node ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ api-python ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ api-bash ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ scenario ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
━━ ui ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  SKIPPED: Playwright is not installed (…)

  unit-node    10 passed, 0 failed, 1 skipped
  …
✓ PASSED: 65 passed, 0 failed, 5 skipped, 3 compile-only
```

The skips you will see on a machine with Python but no PyYAML or Playwright: one test that is
skipped on purpose in each unit language (`skip("…")`), the YAML export (`require_module`), the
reminders test (a helper's `skip`), and the browser tests. `node run.js --json out.json` writes
every test as `{kind, suite, name, test, status, reason}`, status `pass`, `fail`, `skip` or
`compiled`.

| Kind | Needs | Without it |
|---|---|---|
| `unit-node`, `api-node`, `scenario` (Node half) | Node | — |
| `unit-python`, `api-python`, `scenario` (Python half) | `python3` | skipped |
| `native` | Swift with Xcode (XCTest) | Swift skipped; Kotlin is always compile-only |
| `api-bash` | `bash`, `curl`, `jq` | skipped |
| `ui` | Playwright and its Chromium | skipped |

## Every feature, checked

This example is also how IKT checks that its features work. [`features.json`](features.json)
is a **feature registry**: it lists each feature the example exercises. The test that proves a
feature carries the feature's id in the `[ids]` after its name, as an API test carries the
actions it calls:

```
test "the patch is gone in the next test" [patch-undone] { … }
test "a new todo is stored with a clean title" [todos-get, api-suite-node] { … }
```

```json
{
  "featureId": "patch-undone",
  "shortName": "patch() is undone",
  "description": "The next test sees the real function again.",
  "categories": ["unit"],
  "parentIds": ["patch"],
  "kind": "unit-node",
  "runs": "always"
}
```

`ikt coverage` reads the registry, [`actions.json`](actions.json) and the tags; this folder's
[`ikt.project.js`](ikt.project.js) tells it where they are, so from here:

```bash
ikt coverage                                    # covered / strong, per category
ikt coverage --strength                         # …and which entries are only weakly checked
node run.js --json /tmp/r.json && ikt coverage --results /tmp/r.json   # …and how each one ran
```

`kind` is the compiled form whose result counts for the feature (one of `run.js`'s kinds:
`unit-node`, `unit-python`, `native-swift`, `native-kotlin`, `api-node`, `api-python`,
`api-bash`, `scenario-node`, `scenario-python`, `ui`). `runs` is `always` (must pass),
`if-tool:<tool>` (must pass when the tool is there, must be reported skipped when it isn't; the
tools are probed by [`helpers/tools.js`](helpers/tools.js), which `run.js` uses too) or
`compile-only`. A feature whose test is meant to be skipped (`skip()` itself) says
`"expect": "skip"`. `notCovered` lists what the example leaves out and why (personas,
WebSockets, mobile devices…).

`npm test` runs [`test/todo-app-features.test.js`](../../test/todo-app-features.test.js): it
generates, runs `run.js --json`, then `ikt coverage --results`, and fails when a feature has no
tagged test (a test removed, renamed away from its tag or untagged), when its test didn't pass in
its `kind`, wasn't skipped for a missing tool, or when any test failed. The project's coverage
settings gate too: no orphan tag, every entry covered, and the weak-check baseline
([`coverage-baseline.json`](coverage-baseline.json), with the reasons in
[`coverage-exemptions.json`](coverage-exemptions.json)) may only shrink. It ends with:

```
  features: 55 checked, 5 skipped because a tool is missing, 15 not covered (see features.json)
  ikt coverage: 67/67 covered (100%), 62 strong (92.5%), 0 orphan tags
```

When you add a feature to IKT, add a test for it here, tag it, and add an entry to
`features.json`. The [coverage guide](../../docs/IKT-COVERAGE-GUIDE.md) walks through this
example.
