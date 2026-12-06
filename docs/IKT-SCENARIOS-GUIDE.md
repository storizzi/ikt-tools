# IKT Scenarios Guide

A scenario is a user story written as Given/When/Then, built from reusable **steps**:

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

Steps live in their own `.ikt` files and are shared by every scenario that names them, so a
story reads like a sentence and the "how" is written once. A scenario calls the same client an
API suite does, so it can check a service; tagged `@ui`, `@ios` or `@android`, it drives a
browser or a phone simulator instead. [`examples/todo-app`](../examples/todo-app) has runnable
scenarios against an API and a web page.

This guide covers every scenario construct: steps, tags, data-driven tables, several users in
one story (`as` blocks), stubs, personas and devices. Its longer examples come from a kanban-board
app (boards, cards, items); read `client.<area>.<action>(…)` as "whatever your client offers".

## Table of Contents

- [Basic Scenarios](#basic-scenarios)
- [Step Definitions](#step-definitions)
- [Keyword Aliases: and, expect, should](#keyword-aliases)
- [Background Blocks](#background-blocks)
- [Tags](#tags)
- [Data-Driven Scenarios](#data-driven-scenarios)
- [Cross-User As Blocks](#cross-user-as-blocks)
- [Stubs](#stubs)
- [Personas](#personas)
- [Device Profiles](#device-profiles)
- [Cross-File Imports](#cross-file-imports)
- [Generated Output Patterns](#generated-output-patterns)
- [CLI Options](#cli-options)

---

## Basic Scenarios

Scenarios are sequential test flows using Given/When/Then clauses, one or more per `.ikt` file (for example under `tests/ikt/scenarios/`).

```ikt
scenario "Create and verify a board" {
  state boardId

  given "a board exists" ("My Board")

  when {
    res = client.items.itemsGet(state.boardId)
  }

  then {
    assert.equal(res.title, "My Board")
  }

  after {
    try {
      if state.boardId { client.items.itemsDelete(state.boardId) }
    }
  }
}
```

### Clause Types

Each clause can be a **step reference** or an **inline body**:

```ikt
# Step reference — calls a named step with arguments
given "a board exists" ("My Board")
when "the board is shared readonly" ("user@test.local")

# Inline body — code runs directly
then {
  assert.ok(state.boardId, "Board should exist")
}
```

---

## Step Definitions

Reusable, parameterized blocks placed in `tests-ikt/steps/` as `.ikt` files.

```ikt
# steps/common.ikt

step "a board exists" (title) {
  root = client.items.itemsGetRoot()
  board = client.items.itemsCreate({
    title: title,
    type: "board",
    parentId: root.id
  })
  state.boardId = board.id ?? board.item.id
}
```

Steps receive `ctx`, `state`, and `assert` automatically. User parameters follow.

---

## Keyword Aliases

### `and`

Continues the previous clause kind. Avoids repeating `given`/`when`/`then`.

```ikt
scenario "Multiple setup steps" {
  state boardId, listId, cardId

  given "a board exists" ("Board")
  and "a list exists on the board" ("List")
  and "a card exists on the list" ("Card")

  when {
    client.items.itemsUpdate(state.cardId, { title: "Updated" })
  }

  then {
    res = client.items.itemsGet(state.cardId)
    assert.equal(res.title, "Updated")
  }
}
```

`and` after `given` produces a `given` clause. `and` after `when` produces `when`, etc.

### `expect` and `should`

Aliases for `then`. Use whichever reads most naturally:

```ikt
when {
  res = client.items.itemsCreate({ title: "Test", type: "board", parentId: root.id })
}

expect {
  assert.ok(res.id, "Should return an ID")
}

should {
  assert.equal(res.type, "board", "Type should be board")
}
```

Both compile identically to `then` — no semantic difference.

---

## Background Blocks

A `background` block runs before every scenario in the file. Useful for shared setup.

```ikt
background {
  root = client.items.itemsGetRoot()
  state.rootId = root.id
}

scenario "Create board" {
  state rootId, boardId

  when {
    board = client.items.itemsCreate({
      title: "Board",
      type: "board",
      parentId: state.rootId
    })
    state.boardId = board.id
  }

  then {
    assert.ok(state.boardId)
  }
}
```

**Generated output**: The background body is emitted as a `before` hook inside each scenario's suite.

---

## Tags

Tags annotate scenarios (and suites/steps) for filtering and categorization.

```ikt
@smoke
scenario "Health check" {
  when {
    res = client.system.apiHealth()
  }
  then {
    assert.isObject(res)
  }
}

@slow @integration
scenario "Full sync cycle" {
  # ...
}
```

### Tag Syntax

- Tags start with `@` followed by an identifier: `@smoke`, `@slow`, `@integration`
- Multiple tags can be stacked before a construct
- Tags attach to the next `scenario`, `suite`, `unit`, `step` or `testplan`

### Suite and unit tags reach the generated code

A tagged `suite` or `unit` emits its tags as an optional 5th argument, and the node runtime
records them on the registry entry:

```javascript
// Tags: @gate-web-no-white-screen @smoke
suite('demo', ACTIONS, VERSIONS, async (ctx, { test, assert }) => {
  // ...
}, { tags: ["gate-web-no-white-screen", "smoke"] });
```

An **untagged** suite emits exactly what it always did — no 5th argument, no comment — so adding
tags to one suite never churns the generated output of any other. That is deliberate: two
consumers commit their generated files.

Use this to name the property a suite defends (a "gate") and then select the suites that defend
it, rather than keeping that mapping in a document beside the tests, where it drifts.

### Generated Output

```javascript
// Tags: @smoke
const TAGS = ['smoke'];
suite('Health check', ACTIONS, VERSIONS, async (ctx, { test, assert }) => {
  // ...
});
```

### Filtering by tag

```javascript
// Only generate scenarios tagged @smoke
ikt.compile(source, { lang: 'node', tagFilter: 'smoke' });
```

With `tagFilter`, scenarios without the matching tag are left out of the output. A generate
script typically maps a `--tag` flag of its own onto this option.

---

## Data-Driven Scenarios

Run the same scenario with different input data. Each row expands into a separate test.

```ikt
scenario "Create items" with (type, title) [
  ("board", "My Board"),
  ("list", "My List"),
  ("card", "My Card"),
] {
  when {
    res = client.items.itemsCreate({
      type: type,
      title: title,
      parentId: root.id
    })
  }

  then {
    assert.ok(res.id)
    assert.equal(res.type, type)
  }
}
```

### Syntax

```
scenario "name" with (<param1>, <param2>, ...) [
  (<val1>, <val2>, ...),
  (<val1>, <val2>, ...),
] {
  # clauses can reference param1, param2, etc.
}
```

### Generated Output

Each row produces a separate test:

```javascript
// Test 1: Create items ['board', 'My Board']
suite('Create items [board, My Board]', ACTIONS, VERSIONS, async (ctx, { test, assert }) => {
  test('Create items [board, My Board]', [], async (ctx, assert) => {
    const type = 'board';
    const title = 'My Board';
    // ... clauses
  });
});

// Test 2: Create items ['list', 'My List']
suite('Create items [list, My List]', ACTIONS, VERSIONS, async (ctx, { test, assert }) => {
  // ...
});
```

---

## Cross-User As Blocks

Test interactions between multiple user accounts. Each `as` block switches to a different authenticated user context.

```ikt
scenario "Share and accept" {
  state boardId, shareId

  as "owner" {
    given "a board exists" ("Test Board")

    when {
      res = client.shares.sharesCreate({
        itemId: state.boardId,
        recipientEmail: "recipient@test.local",
        shareRoleId: "share-readonly"
      })
      state.shareId = res.id ?? res.share.id
    }
  }

  as "recipient" {
    when {
      shares = client.shares.sharesListReceived()
    }

    then {
      assert.isArray(shares)
    }
  }
}
```

### How It Works

1. **Parsing**: `as "label" { ... }` creates an `AsBlock` node containing Given/When/Then clauses
2. **Multi-user setup**: A `before` hook calls `setupMultiUserContext(ctx, ['owner', 'recipient'])` to create separate test accounts
3. **Context switching**: Each `as` block compiles to a JS block scope with `const _ctx = ctx.users['label']`
4. **Teardown**: An `after` hook calls `teardownMultiUserContext(ctx)` to clean up all accounts

### Generated Output (Node.js)

```javascript
before(async (ctx) => {
  ctx.users = await setupMultiUserContext(ctx, ['owner', 'recipient']);
});

test('Share and accept', [], async (ctx, assert) => {
  // as "owner"
  {
    const _ctx = ctx.users['owner'];
    let res;
    // Given: a board exists
    await steps['a board exists'](_ctx, state, assert, 'Test Board');
    // When
    res = await _ctx.client.shares.sharesCreate({ ... });
    state.shareId = res.id || res.share?.id;
  }
  // as "recipient"
  {
    const _ctx = ctx.users['recipient'];
    let shares;
    // When
    shares = await _ctx.client.shares.sharesListReceived();
    // Then
    assert.isArray(shares);
  }
});

after(async (ctx) => {
  await teardownMultiUserContext(ctx);
});
```

### Python

```python
# as "owner"
_ctx_owner = ctx["users"]["owner"]
# ... step calls use _ctx_owner instead of ctx
```

### Bash

Best-effort: emits `# TODO: Switch to user context "owner"` comments for manual setup.

### Infrastructure

The `test-account.js` helper exports two functions:

- `setupMultiUserContext(parentCtx, labels)` — calls `setup(baseUrl)` for each label, returns `{ label: ctx }` map
- `teardownMultiUserContext(ctx)` — iterates `ctx._multiUsers` calling `teardown()` for each

---

## Stubs

Declarative test doubles for external services.

```ikt
scenario "Share sends notification" {
  stub "email" as emailStub

  when {
    client.shares.sharesCreate({
      itemId: state.boardId,
      recipientEmail: "user@test.local",
      shareRoleId: "share-readonly"
    })
  }

  then {
    emails = emailStub.getMessages()
    assert.greaterThan(emails.length, 0)
  }
}
```

### Syntax

```
stub "<type>" as <varName>
```

### Supported Stub Types

| Type | Methods |
|------|---------|
| `email` | `recordMessage(msg)`, `getMessages()`, `clear()` |
| *(generic)* | `record(...args)`, `getCalls()`, `clear()` |

### Generated Output

```javascript
const emailStub = createStub('email');
```

The `createStub` function is imported from `helpers/stub-manager.js`.

---

## Personas

Personas define declarative item hierarchies that seed realistic test data. They're ideal for testing features (like search) that need a rich data set.

### Declaration

Define a persona at the top level of a `.ikt` file, before any scenarios:

```ikt
persona "app-creator" {
  board "Computer Project Kanban" as main-board {
    list "Backlog" {
      card "Research database options" @research @backend
      card "Design user authentication flow" @design @security
      card "Plan CI/CD pipeline" @devops @infrastructure
    }
    list "In Progress" {
      card "Implement search functionality" @feature @frontend @backend
    }
    board "Architecture Decisions" {
      list "Frontend" {
        card "React vs Vue framework choice" @architecture @frontend
      }
      list "Backend" {
        card "REST vs GraphQL API design" @architecture @backend
      }
    }
  }

  board "Focus" as focus-board {
    list "Today" {
      card "Fix critical login bug" @urgent @bug @frontend
      card "Review pull request #42" @urgent @review
    }
  }

  link "Focus" from main-board to focus-board
}
```

### Item Syntax

```
<type> "title" [("description")] [as refname] [@tag1 @tag2...] [with { field: value, ... }] [{ children }]
```

- **Type keywords** (`board`, `list`, `card` by default) are contextual — only treated as item types inside persona blocks. The compile's `personaTypes` option sets another vocabulary (see IKT-REFERENCE *Personas*)
- **Title**: required quoted string
- **Description**: optional `("text")` — if `@tags` are present, they override the description
- **Ref**: optional `as identifier` — creates a named reference for use in links and `state` access
- **Tags**: zero or more `@word` annotations — serialized to the item's description field (e.g., `@urgent @bug` → `"@urgent @bug"`)
- **Fields**: optional `with { ... }` — added to the item's create call
- **Children**: optional `{ ... }` block for nested items (boards can contain lists and boards; lists can contain cards)

### Links

```
link "title" from sourceRef to targetRef
```

Creates a link item (`type: 'link'`) as a child of the source ref, pointing to the target ref.

### Using in Scenarios

Use `given persona "name"` to seed the data:

```ikt
scenario "Search persona items by title" {
  given persona "app-creator"

  when {
    res = client.search.itemsSearch({ q: "database options" })
  }

  then {
    assert.ok(res.items.total >= 1, "Should find 'Research database options' by title")
  }

  after {
    try { client.items.itemsDelete(state.personaMainBoard) }
    try { client.items.itemsDelete(state.personaFocusBoard) }
  }
}
```

### Outside scenarios

`seed persona "name"` seeds the same persona from any block — a suite's `before`, a test, a step — and a host can make the items itself through `ctx.persona.create(fields)`, so a persona can describe another app's data (tickets, documents) rather than the default `client.items` items. See IKT-REFERENCE *Personas*.

### State Keys

Each ref declared with `as refname` is exposed as a state variable using camelCase conversion:

| Ref | State Key |
|-----|-----------|
| `main-board` | `state.personaMainBoard` |
| `focus-board` | `state.personaFocusBoard` |

The `state` variable is auto-declared by the compiler when any clause uses `given persona`.

### Multiple Scenarios

A single persona declaration can be shared by multiple scenarios in the same file. Each scenario that uses `given persona "name"` will independently seed the full item tree:

```ikt
persona "app-creator" { ... }

scenario "Search by title" {
  given persona "app-creator"
  when { ... }
  then { ... }
  after { ... }
}

scenario "Search by tag" {
  given persona "app-creator"
  when { ... }
  then { ... }
  after { ... }
}
```

### Generated Code

The persona compiles to a seed function that creates items via the API:

**Node.js:**
```javascript
async function _seedPersona_app_creator(ctx, state) {
  const _rootId = await _iktPersonaRoot(ctx);
  const _refs = {};
  // Creates all items recursively via _iktPersonaCreate (ctx.persona, else itemsCreate)
  // Creates links between referenced items
  state.personaMainBoard = _refs['main-board'];
  state.personaFocusBoard = _refs['focus-board'];
}
```

**Python:**
```python
def _seed_persona_app_creator(ctx, state):
    _root_id = _ikt_persona_root(ctx)
    _refs = {}
    # Creates all items recursively
    state["personaMainBoard"] = _refs["main-board"]
    state["personaFocusBoard"] = _refs["focus-board"]
```

**Bash:**
```bash
_seed_persona_app_creator() {
  local _root_id
  _root_id=$(api_call GET /api/items/root | jq -r '.id // .data.id')
  # Creates all items recursively
  SCENARIO_PERSONA_MAIN_BOARD="$_ref_main_board"
  SCENARIO_PERSONA_FOCUS_BOARD="$_ref_focus_board"
}
```

---

## Device Profiles

Profiles define named device configurations for functional test scenarios, enabling responsive testing and device switching.

### Declaration

Define profiles at the top level, before any scenarios:

```ikt
profile "desktop" {
  driver: "web"
  viewport: 1280, 720
}

profile "tablet-vertical" {
  driver: "web"
  viewport: 1024, 768
}

profile "ios-default" {
  driver: "ios"
}
```

Properties:
- **`driver`**: `"web"` (Playwright browser), `"ios"` (xcrun simulator), `"android"` (adb/emulator), `"desktop"` (native desktop app), or `"mobile"` (polymorphic — resolves to the compiled variant's platform, `ios` or `android`; use with multi-platform scenarios). Default: `"web"`.
- **`viewport`**: `width, height` in pixels. Default: `1280, 720`. Only meaningful for web driver.

### Using Profiles in Scenarios

Use `use profile` to apply a profile mid-test:

```ikt
@ui
scenario "Responsive layout test" {
  given {
    use profile "desktop"
    browser.login(config.testEmail, config.testPassword)
    browser.screenshot("01-desktop")
  }
  when {
    use profile "tablet-vertical"
    sleep(500)
    browser.screenshot("02-tablet")
  }
}
```

### Dynamic Profile Selection with `param()`

Use the `param()` built-in to select a profile at runtime:

```ikt
@ui
scenario "Configurable device test" {
  given {
    use profile param("profile", "desktop")
    browser.login(config.testEmail, config.testPassword)
  }
}
```

Run with: `node run.js ui/smoke-web --param profile=tablet-vertical`

The `param()` lookup order: CLI `--param key=value` → env var `UI_TEST_PARAM_KEY` → default value.

### Generated Output

```javascript
const PROFILES = {
  'desktop': { driver: 'web', viewport: { width: 1280, height: 720 } },
  'tablet-vertical': { driver: 'web', viewport: { width: 1024, height: 768 } },
};

module.exports = {
  name: 'Responsive layout test',
  profiles: PROFILES,

  async run({ browser, remote, output, config }) {
    // Given
    await browser.applyProfile(PROFILES['desktop']);
    await browser.login(config.testEmail, config.testPassword);
    await browser.screenshot('01-desktop');
    // When
    await browser.applyProfile(PROFILES['tablet-vertical']);
    await new Promise(r => setTimeout(r, 500));
    await browser.screenshot('02-tablet');
  },
};
```

### Profile-Aware Runner

The test runner resolves the active profile before launching the browser:
1. Checks `config.param('profile')` for a CLI/env override
2. Falls back to the first defined profile
3. Uses the profile's `driver` to choose the driver (Playwright, iOS simulator, Android emulator, or desktop app); driver `"mobile"` resolves to the compiled variant's platform
4. Passes the profile's `viewport` to `browser.launch()`

## Multi-Platform Scenarios

One scenario source can target several platforms by stacking platform tags:

```ikt
profile "mobile-default" {
  driver: "mobile"
}

@ui @ios @android
scenario "Runs on both mobile platforms" {
  given {
    use profile "mobile-default"
    browser.login(config.testEmail, config.testPassword)
  }
  ...
}
```

The compiler emits one variant per platform tag. `compileScenario` returns:
- `code` — the primary variant (first tag in canonical `ios → android → desktop` order; byte-identical to a single-platform file, so existing consumers are unaffected)
- `variants` — `{ ios: code, android: code }`, one entry per platform tag
- `platforms` — the tag list in canonical order

Consumers write each variant to its own scenario file (e.g. `smoke-mobile.js` + `smoke-mobile.android.js`). Small per-platform differences use the runner-provided `config.platform`:

```ikt
if config.platform == "android" {
  browser.screenshot("android-only")
}
```

There is intentionally no compile-time platform-guarded block grammar — revisit if a real test needs more than `if config.platform` can express.

---

## Cross-File Imports

Import personas and scenarios from other `.ikt` files for reuse.

### Import Persona

```ikt
import persona "app-creator" from "search-persona"
```

Imports the persona declaration from `search-persona.ikt` so it can be used with `given persona "app-creator"` in scenarios in this file.

### Import Scenario

```ikt
import scenario "Search persona items by title" from "search-persona"
```

Imports the named scenario and any personas it references. Use with `run scenario` to inline its clauses.

### Run Scenario

```ikt
scenario "Extended search flow" {
  run scenario "Search persona items by title"

  when { res = client.search.itemsSearch({ q: "sprint" }) }
  then { assert.ok(res.items.total >= 1) }
}
```

`run scenario` inlines the target scenario's clauses into the current scenario at compile time. The target's `after` hook is not inlined — cleanup stays with the host scenario. Works with both imported and local scenarios.

### File Resolution

The compiler searches for imported files in this order:
1. Same directory as the importing file
2. Parent directory
3. `scenarios/` subdirectory
4. `../scenarios/` subdirectory

The `.ikt` extension is added automatically.

### Safeguards

- **Circular imports** are detected and reported as errors
- **Duplicate persona imports** are detected and reported as errors
- **Import caching** prevents re-parsing the same file multiple times
- When importing a scenario, any personas it references are auto-imported

### Generated Output

`run scenario` inlines the target's clauses directly:

```javascript
// Node.js
test('Extended search flow', [], async (ctx, assert) => {
  // run scenario "Search persona items by title"
  // Given: persona "app-creator"
  await _seedPersona_app_creator(ctx, state);
  // When
  res = await ctx.client.search.itemsSearch({ q: 'database options' });
  // Then
  assert.ok(res.items.total >= 1, 'Should find results');
  // When (from host scenario)
  res = await ctx.client.search.itemsSearch({ q: 'sprint' });
  // Then
  assert.ok(res.items.total >= 1);
});
```

---

## Generated Output Patterns

### Node.js
- Scenarios → `tests/node/scenarios/<name>.test.js`
- Steps → `tests/node/steps/<name>.js`
- All clause bodies use `let` pre-declarations to avoid `const` re-declaration across clauses

### Python
- Scenarios → `tests/python/scenarios/<name>.py`
- Steps → `tests/python/steps/<name>.py`
- `as` blocks use `_ctx_<label>` variable naming

### Bash
- Scenarios → `tests/bash/scenarios/<name>.test.sh`
- Steps → `tests/bash/steps/<name>.sh`
- `as` blocks emit TODO comments for manual context switching

---

## Debugging and Tracing

### Compile-Time Debugging

Use `debug: true` in compile options to trace import resolution:

```javascript
const result = ikt.compileScenario(source, {
  lang: 'node',
  basePath: __dirname,
  debug: true,
});
```

### Runtime Tracing

Generated test code includes trace instrumentation. Enable at runtime:

```bash
IKT_TRACE=1 npm run tests:run
```

Trace output shows execution flow with depth-indented markers:
```
[IKT TRACE] → scenario "Item CRUD lifecycle"
[IKT TRACE]   → persona "app-creator"
[IKT TRACE]   ← persona "app-creator"
[IKT TRACE]   given: a board exists
[IKT TRACE]   when (inline)
[IKT TRACE]   then (inline)
[IKT TRACE]   → run scenario "Search items"
[IKT TRACE]     when (inline)
[IKT TRACE]     then (inline)
[IKT TRACE]   ← run scenario "Search items"
[IKT TRACE]   catch: Item not found (404)
[IKT TRACE] ← scenario "Item CRUD lifecycle"
```

Zero runtime cost when `IKT_TRACE` is not set.

### Try-Catch Error Visibility

Bare `try` blocks suppress errors silently. With `IKT_TRACE=1`, suppressed errors are logged:

```ikt
# Without catch: error is logged when IKT_TRACE=1
try { client.items.itemsDelete(state.boardId) }

# With catch: you handle the error explicitly
try { res = client.items.itemsGet(id) } catch (err) { log("Expected:", err) }
```

### Troubleshooting Guide

| Symptom | Diagnostic | Fix |
|---------|-----------|-----|
| OOM / crash | `IKT_TRACE=1` to see last trace before crash | Check for circular `run scenario` references |
| Import not found | `debug: true` compile option | Verify file path, check search directories |
| Silent test failure | `IKT_TRACE=1` reveals catch messages | Add explicit assertions, reduce try wrapping |
| Wrong state values | Trace persona/step entry/exit | Check step state key names |
| Cleanup not running | Trace shows `catch:` messages | Fix the cleanup code, don't just suppress |

---

## DRY Patterns

### Shared Steps (steps/common.ikt)

Use shared steps instead of inline boilerplate:

```ikt
# BAD: 15 lines of board/list/card creation repeated everywhere
scenario "My test" {
  given {
    root = client.items.itemsGetRoot()
    board = client.items.itemsCreate({ title: "Test", type: "board", parentId: root.id })
    state.boardId = board.id ?? board.item.id
    # ... 10 more lines for list and card
  }
}

# GOOD: One-liner using shared step
scenario "My test" {
  given "a board with list and card" ("Test Board", "Test List", "Test Card")
}
```

### Composing Scenarios

Use `import` + `run scenario` to build E2E flows from smaller pieces:

```ikt
import scenario "Create board with items" from "item-lifecycle"
import scenario "Share the board" from "share-flow"

scenario "Full collaboration flow" {
  run scenario "Create board with items"
  run scenario "Share the board"

  # Add flow-specific assertions
  when { res = client.shares.sharesListByItem(state.boardId) }
  then { assert.ok(res.shares.length >= 1) }
}
```

### Background Blocks

Use `background` for setup shared across all scenarios in a file:

```ikt
background {
  root = client.items.itemsGetRoot()
  state.rootId = root.id
}

scenario "Test A" { given "a board exists" ("Board A") ... }
scenario "Test B" { given "a board exists" ("Board B") ... }
```

---

## File Layout

```
tests/ikt/
├── *.ikt              # Suite definitions
├── steps/
│   └── common.ikt     # Shared steps
└── scenarios/
    ├── item-lifecycle.ikt   # e.g. tagged @smoke
    └── cross-user-share.ikt # e.g. tagged @integration
```

## UI Scenario Harness Contract

UI scenarios (compiled to `functional-tests/scenarios/`) receive these context
objects in `run()`: `browser`, `remote`, `http`, `output`, `config`, `treeUtil`.

### Login owns readiness — do not add post-login waits

`browser.login(...)` waits until the app is READY on every driver (web waits
for the header's `user-menu-trigger`; ios/desktop poll auth + settle). Do NOT
follow it with `waitForText`/`sleep` "just in case" — if what "logged-in looks
like" ever changes, it is fixed once in `functional-tests/lib/browser-commands.js`
(`waitForAppReady`), not in every test. (The old
`browser.waitForText("<brand name>")` idiom is BROKEN on web — the brand string is
an input *value*, which Playwright's text matcher cannot see — and was removed
from all scenarios.)

If a scenario reloads or navigates mid-test, re-assert readiness explicitly:

```ikt
browser.waitForAppReady()
```

### Session creation owns client-connection — do not sleep after it

`remote.createSession(...)` polls the backend until the app has picked the
session up (`lastPollAt` set, ~20s cap, non-fatal on timeout). Do NOT follow
it with a `sleep()` — the first `remote.execute` can run immediately.

### `treeUtil` — read-subtree assertions without hand-rolled loops

For `item.read-subtree` readbacks, use `treeUtil` instead of `for child in
tree.children { if child.title == ... }` loops:

```ikt
probe = remote.execute(session.id, "item.read-subtree", { listTitle: "Groceries" }, 15000)
tree = probe.result.data.tree

# First matching direct child (null when absent). { deep: true } searches the whole subtree.
assert.ok(treeUtil.findByTitle(tree, "Milk"), "Milk exists")

# Duplicate detection
assert.strictEqual(treeUtil.countByTitle(tree, "Milk"), 1, "exactly one Milk")

# Ordered titles of direct children
titles = treeUtil.titles(tree)
```

Helpers live in `functional-tests/lib/tree-utils.js` — extend THAT file (and
this doc) when a new readback pattern repeats across scenarios.

## Real gestures — `runtime/touch`

A test that calls an app's drop or tap handler directly never exercises the gesture, the
recognisers, hit testing or the visual feedback. `ikt-tools/runtime/touch` posts REAL input
through each platform's own path, in the app's coordinates, and never touches the host's mouse
(cliclick is an explicit last resort).

**Scenario verbs** (bound by the consumer's harness to a `TouchDrag`):

```ikt
cal = browser.calibrateTouch(session.id)          # once per scenario
browser.tapPoint(x, y)
browser.dragStart(x, y, { holdMs: 800 })          # press and hold past the long-press delay
browser.dragMove(x2, y2, { steps: 16 })           # then read state MID-DRAG, screenshot…
mid = remote.execute(session.id, "dnd.state", {}, 30000)
browser.dragEnd()                                  # …and release (or dragFlick: move+release at once)
```

Aim with the app's own geometry readbacks (a `ui.rect`-style remote command), never fixed numbers.

**Backends**

| Platform | Backend | Mapping | App side |
|---|---|---|---|
| iOS simulator | `idbBackend({ udid })` — HID touches via `idb-touch.py`. The companion performs a stream's events (and delays) when the stream ENDS and acks at once, so anything timed — the long-press hold (`press`), a move's pace (`path`) — goes inside ONE stream; the touch stays down between streams | static (device points) | — |
| Android | `adbBackend({ run })` — `input motionevent DOWN/MOVE/UP` | probe-calibrated | `lastTouch()` |
| Web view / desktop webview | `remotePointerBackend({ send })` | static (CSS px) | `synthetic-pointer.js` behind e.g. a `ui.pointer` command |
| Last resort | `cliclickBackend({ windowRect, focus })` — moves the REAL mouse | probe-calibrated | `lastTouch()` |

Harness binding (sketch):

```js
const { TouchDrag, idbBackend, adbBackend, remotePointerBackend } = require('ikt-tools/runtime/touch');
const td = new TouchDrag(adbBackend({ run: (args) => execSync(`adb -s ${serial} ${args}`, { encoding: 'utf8' }) }));
await td.calibrate({
  lastTouch: async () => (await remote.execute(sid, 'ui.last-touch', {})).result.data.touch, // {x, y, seq}
  probe: (on) => remote.execute(sid, 'ui.probe', { on }),  // optional layer that swallows probe taps
});
await td.start(x, y, { holdMs: 800 }); await td.move(x2, y2); await td.end();
```

**Gotchas learned the hard way**
- Probe calibration fits x and y separately (probes are spread on both axes): assuming the
  vertical from the horizontal once put every iOS tap 20pt above its aim.
- Android edge-to-edge: `measureInWindow` excludes the status bar while touches count from the top
  of the screen — report geometry with `measure()` page coordinates, or every press lands ~24pt
  high (it looked exactly like "gestures never fire" for small targets).
- A held drag **trembles**: while nothing else is sent, `TouchDrag` moves the touch half a point
  and back every `tremorMs` (default 4000; `new TouchDrag(backend, { tremorMs: 0 })` turns it
  off). A perfectly still finger held through a slow screenshot (19s on a loaded Mac) looked
  like a stuck drag to the app's inactivity watchdog, which cancelled the drop.
- A release should be judged from the FINAL pointer: `dragFlick` sends the moves and the release
  in one burst to catch handlers that trust the last move callback.
