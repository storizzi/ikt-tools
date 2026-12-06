# IKT Language Reference

Every construct, builtin and assert in the `.ikt` language. IKT sources come in three shapes,
each with a guide that introduces it before this page lists the details:

| Shape | Tests | Compiles to | Guide |
|---|---|---|---|
| `suite` | a running service, through its API | Node, Python, Bash | this page, and [`examples/api-suite`](../examples/api-suite) |
| `unit` | your own functions, in process | Node, Python, Swift, Kotlin | [unit guide](IKT-UNIT-GUIDE.md) |
| `scenario` / `step` | user stories (Given/When/Then), against an API, a browser or a device | Node, Python | [scenarios guide](IKT-SCENARIOS-GUIDE.md) |

New to IKT? Read the README's [ideas in two minutes](../README.md#the-ideas-in-two-minutes) and
run one of the [examples](../examples) first; [`examples/todo-app`](../examples/todo-app) shows
every shape on one app.

## File Structure

```ikt
# Comments start with #
suite <name> {
  state <var1>, <var2>, ...    # Declare shared state

  before { ... }               # Suite setup hook
  after { ... }                # Suite teardown hook

  test "<name>" [<action-ids>] { ... }
}
```

## Constructs

### Suite
```ikt
suite items { ... }
```
One suite per file. The name labels the suite in the generated header and the runner's output;
by convention it names the API area it covers (`todos`, `users`).

### Suite-level environment variation — `with config` / `with flags`

A suite may declare server settings and feature flags that must hold for the
whole suite. The COMPILER owns both halves — apply and restore — because the
hand-written version cannot be made safe:

```ikt
suite ratelimits with config { SIGNUP_RATE_LIMIT_MAX: 2 } {
  with flags { "signups-open": "enabled" }        # member form; same result

  test "the third sign-up in a window is refused" [auth-signup] {
    ...
  }
}
```

Both forms are accepted: after the suite name (the header form) and as a member
of the body (better when the block runs to several lines). Declaring either kind
twice is an error, not a silent overwrite.

Compiles to:

| | Emitted |
|---|---|
| apply | a `before` hook registered FIRST — reads each key's current value, then writes the override |
| restore | an `after` hook registered LAST — writes the previous value back, or clears the key if there was none |

Guarantees that make it worth using instead of writing the calls yourself:

- **The restore cannot be skipped.** After hooks run even when a `before` hook or
  a test threw — which is exactly when an override is most likely stranded.
- **The restore puts back what was there**, not "the default": a pre-existing
  override survives the suite.
- **A half-applied set is rolled back** rather than left in place.
- **`target: "json"` is passed explicitly in BOTH directions.** The two admin
  endpoints disagree on their default — `PUT /admin/config/:key` writes the
  server's `.env` FILE, `DELETE /admin/config/:key` clears the runtime overlay —
  so the obvious hand-written pair writes a permanent change and then deletes an
  overlay that never existed. This is not a hypothetical: a suite really did
  leave `SYNC_MAX_CHANGES_PER_RESPONSE=2` in a checked-in `.env`.
- **Admin-only, and it says so.** A suite whose context has no admin token fails
  with "suite-level overrides need an ADMIN context", not a confusing 403.

A **scenario** takes the same construct, in either order relative to the
data-driven `with (…)` clause:

```ikt
scenario "sync paging honours the limit" [sync-batch] with config { SYNC_MAX_CHANGES_PER_RESPONSE: 2 } { … }
scenario "rows" with config { A: 1 } with (a) [("x")] { … }
```

Only the node backend applies overrides; python and bash emit a WARNING banner in
the generated file rather than dropping them silently. Endpoints come from
`runtime/overrides.js` and can be replaced per app by supplying `ctx.overrides`.

**Write the assertion so it is FALSE under the default configuration.** Otherwise
a silently-unapplied override still passes, and the suite proves nothing about
the value it claims to vary.

### Test
```ikt
test "GET /api/health returns status" [api-health] {
  res = client.system.apiHealth()
  assert.isObject(res, "Health response should be an object")
}
```
- Name: quoted string shown in test output
- Action IDs: bare hyphenated identifiers in brackets, tracks which API actions are exercised.
  A **scenario** takes the same list (`scenario "…" [a, b] { … }`), which is how a
  cross-cutting flow gets credited with the endpoints it drives; without it every
  coverage tool scores a scenario as testing nothing.
  Segments may start with digits when letters follow (`auth-login-2fa`); a bare
  trailing number (`count-2`) still lexes as subtraction. The list may wrap over lines
  and end with a comma; an id may be quoted, and a reserved word (`scenario`, `test`)
  is read as an id there.
- The ids are what `ikt coverage` measures: a test covers each catalog entry (action
  or feature) it names. Action and feature ids may share one bracket. See the
  [coverage guide](IKT-COVERAGE-GUIDE.md).

### State
```ikt
state rootId, boardId, listId
```
Declares mutable variables shared across tests in the suite. Access via `state.varName`.

Assignments to a MEMBER target (`state.x = ...`, `ctx.refreshToken = ...`,
`obj.field = ...`) compile to plain assignments; only a bare identifier's
first assignment declares a new local. Note `ctx` mutations are visible to
LATER SUITES in the same run (one shared test account) — a suite that
destroys shared auth state (logout / revoke-all / enabling 2FA) must restore
it in its `after` block (see auth-flows.ikt).

Reserved words (`profile`, `test`, `suite`, `scenario`, ...) cannot be used
as variable names.

### Before / After Hooks
```ikt
before {
  root = client.items.itemsGetRoot()
  state.rootId = root.id
}

after {
  try {
    if state.boardId {
      client.items.itemsDelete(state.boardId)
    }
  }
}
```

### If / Else If / Else
```ikt
if state.boardId {
  client.items.itemsDelete(state.boardId)
}

if condition {
  ...
} else if otherCondition {
  ...
} else {
  ...
}
```

As in JavaScript, a parenthesised condition may take a single statement with no
braces, on the same line — `else` the same way:

```ikt
if (!res) return null
if (url.includes("good")) fetched.push(url)
if (n < 0) sign = "-"
else if (n == 0) sign = ""
else sign = "+"
```

The braceless body is exactly one statement (a `return`, `throw`, assignment or
call). It works in every block — `test`, unit `test` and `fn`, arrow bodies,
scenario `given`/`when`/`and`/`then`, steps. A condition is an ordinary
expression, so `if (a) && b { … }` still works; when `(cond)` is followed by
`[`, the parentheses belong to the `if` (`if (x) [a, b].forEach(f)` runs the
statement), as in JavaScript.

### Try / Try-Catch
```ikt
# Bare try — suppress errors (cleanup code)
try {
  client.items.itemsDelete(state.boardId)
}

# Try-catch — handle errors explicitly
try {
  res = client.items.itemsGet(state.cardId)
} catch (err) {
  log("Failed:", err)
}
```
Without `catch`, errors are silently suppressed (used for cleanup). With `catch`, the error variable is available in the catch body.

### For / Each Iteration
```ikt
# 'each' and 'for' are interchangeable
each entry in res.entries {
  assert.ok(entry.timestamp)
}

for item in items {
  log(item.title)
}
```

## Expressions

### Constructing instances — `new`

```ikt
doc = new Model({ id: "n1", type: "alarm" })
err = new Model({ id: "n2" }).validateSync()   # chain straight off the instance
now = new Date()
oid = new mongoose.Types.ObjectId()             # dotted constructor names work
```

Compiles to a real `new` in Node/JS. Python and Swift/Kotlin have no `new`
keyword, so it emits a bare constructor call (`Model(...)`). Bash has no
equivalent and emits `# unknown: NewExpression`.

Mainly for `unit` suites whose subject *is* a constructor — most often a
Mongoose model, where `new Model({...}).validateSync()` is the only way to
assert schema validation without touching a database.

`new` is **not** a reserved word: it is only treated as a constructor when
immediately followed by an identifier, so existing suites using `new` as a
variable or property name keep working.

### API Calls
```ikt
res = client.<namespace>.<method>(<args>)
```
Compiles to:
- **Node.js**: `await ctx.client.namespace.method(args)`
- **Python**: `ctx["client"].namespace.method_name(args)`
- **Bash**: `api_call METHOD /path "body"`

### Which calls are awaited

A call is **async** when it is a method of `client`, `mongo` or `ctx` (any
depth: `ctx.fakeStripe.get(…)`), of `store` / `ws` (suites, steps, scenarios),
of `browser` / `remote` / `http` / `screen` / `device` (UI scenarios), `sleep()`,
a unit `fn` helper whose body awaits, or a local arrow whose call yields a
promise. Step calls and persona seeds are always awaited.

An async call is awaited **where it stands**, however deep in an expression —
emitted `(await …)`, parenthesised so the await binds to that call alone:

| Position | IKT | Node |
|---|---|---|
| statement value | `r = client.a.b()` | `const r = await ctx.client.a.b();` |
| object / array literal value, spread | `{ token: mongo.token(e) }`, `[client.a()]`, `{ ...mongo.doc() }` | `{ token: (await mongoValidator.token(e)) }` |
| call / builtin / `new` argument, step argument | `find(client.a(), "id", v)` | `(await ctx.client.a()).find(x => …)` |
| member, index, chained call | `client.a().id`, `m[mongo.key()]`, `client.a().filter(…)` | `(await ctx.client.a()).id` |
| operators, `??`, `? :` | `"t" + mongo.s()`, `client.a() ?? 5` | `('t' + (await mongoValidator.s()))` |
| `if` / `while` / `for` head (every context) | `if client.a() { … }` | `if ((await ctx.client.a())) {` |

Two exceptions keep a promise a promise: an arrow's expression body that IS an
async call is returned, not awaited (the arrow is the promise); and the receiver
of `.then` / `.catch` / `.finally` is left a promise, the whole chain being
awaited where it stands (`t = client.a().then(f)` → `await ctx.client.a().then(f)`).

**Async callbacks to array methods.** An arrow that awaits (or whose body is an
async call) yields a promise, so handing it to a method that calls its callback
synchronously would compute with unresolved Promises (`.filter` keeps everything,
`.forEach` fires and forgets). `.map` alone has a clear meaning, the array of
results: `ids = rows.map(r => client.items.itemsGet(r.id).id)` is emitted and
awaited as `Promise.all(rows.map(async …))` (the calls run concurrently; inside
an explicit `Promise.all(…)` the map is left as written). `filter`, `find`,
`findIndex`, `findLast`, `findLastIndex`, `some`, `every`, `forEach`, `reduce`,
`reduceRight`, `flatMap`, `sort` and `toSorted` with such a callback are a
**compile error**: `.map` first and filter the results, or use a `for` loop.

Python is synchronous, so none of this applies there; bash runs calls in sequence.

### API Response Auto-Unwrapping

The generated API client automatically unwraps the `{ success: true, data: X }` envelope, returning `X` directly. This means you do **not** need `??` fallback patterns in test code:

```ikt
# GOOD — client returns the item directly
board = client.items.itemsCreate({ title: "Test", type: "board", parentId: root.id })
state.boardId = board.id

# UNNECESSARY — these fallbacks are dead code
# state.boardId = board.id ?? board.item.id   # Don't do this
```

When writing steps and scenarios, access response properties directly without defensive `??` chains.

### Assertions
```ikt
assert.ok(value, "message")
assert.equal(a, b, "message")
assert.isObject(value, "message")
assert.isArray(value, "message")
assert.isFunction(value, "message")        # e.g. a required module still exports it
assert.hasProperty(obj, "key", "message")
assert.greaterThan(a, b)
assert.includes(arr, item)
assert.notEmpty(arr, "message")            # Array is non-empty
assert.every(arr, "prop", "message")       # All items have truthy prop
assert.some(arr, "prop", "message")        # At least one has truthy prop
assert.notIncludes(arr, item, "message")   # The absent case is a real assertion
assert.statusError(err, 403, "message")    # An error carries this HTTP status
```

### Whole-response shape — `assert.shape` / `assert.shapeExact`

A pile of `assert.ok(res.x)` lines has three blind spots, and one `assert.shape`
closes all three while telling them apart when it fails:

| Blind spot | What the pile does | What `shape` does |
|---|---|---|
| A field was RENAMED | `assert.ok(res.title)` says "Expected truthy, got undefined" — reads as "empty", not "gone". Fields nobody named are unchecked entirely. | `missing: "title" (expected string)` |
| A field's TYPE drifted | `assert.ok(res.count)` passes for `3`, `"3"`, `[]`, `{}` — and *fails* for the legitimate `0`, so authors delete it. | `wrong type: "count" — expected number, got string ("3")` |
| A field APPEARED | Invisible. | `unexpected: "passwordHash" (string)` — under `shapeExact` |

```ikt
assert.shape(res, {
  id: "string",
  title: "string",
  parentId: "string?",          # optional: absent, null or undefined all pass
  rank: "string|number",        # union
  childCount: "number",         # 0 passes — unlike assert.ok
  done: "boolean",              # false passes — unlike assert.ok
  settings: "object",
  tags: ["string"],             # array whose EVERY element matches
  owner: { id: "string" },      # nested, checked recursively
  success: true,                # a non-type literal is compared for equality
  anything: "any",              # must be PRESENT; type not checked
})
```

`assert.shape` is OPEN: extra keys are allowed, because a server may add a field
without breaking a client and a suite that fails on every additive change gets
its assertions deleted. `assert.shapeExact` fails on extra keys — use it where
the key SET is the contract: a response that must not leak, a projection, a
public payload, a blob a client round-trips.

Type specs: `string number boolean object array null function any`, plus a `?`
suffix (optional) and `|` unions. A failure names every offender at once, grouped
by class, rather than dying on the first.

### Expected failures — `assert.throws`

The block MUST throw (API error, rejection); the test fails with the authored
message if it completes. Optional `catch` binds the error for inspection.

```ikt
assert.throws "Duplicate reference should be rejected" {
  client.attachments.attachmentsCopyReference(state.guid, { destinationItemId: state.cardBId })
}

assert.throws "Nonexistent item is rejected" {
  client.tts.requestTts({ itemId: "nope" })
} catch (err) {
  assert.ok(err.status, "error should carry a status")
}
```

Never hand-roll `try { call; assert.fail("...") } catch (e) { assert.ok(e) }` —
if `assert.fail` is missing from a runtime the catch swallows the TypeError and
the test passes vacuously (this bug shipped; `assert.throws` exists because of it).
Compiles to node (awaited try/catch), python (`raise AssertionError`), and bash
(subshell must exit non-zero).

### Store validation — `store.*`

`store.method(args)` asks the app's own store what a request left behind. The
runner supplies the validator as `ctx.store`; the compiler knows nothing
about it, so any store works: Mongo, JSON files, markdown and git.

```ikt
test "a status change writes only that page" [status] {
  store.baseline()
  client.post("/api/status", { path: path, status: "Done" })
  store.assertStatus("SMP-002", "Done")
  assert.equal(store.changed(), [path])
}
```

- **node**: `await _iktStore(ctx).assertStatus(…)`; the method may be sync or
  async, and its value can be used anywhere an expression can.
- **python**: `_ikt_store(ctx).assert_status(…)` — methods are snake_cased, as
  client calls are; `ctx` may be a dict or an object.
- **bash**: unsupported, and says so in the generated script.
- A run whose ctx has no `store` fails the test with *this run has no store
  validator*.
- Suites, steps and scenarios only (not `@ui`). In a `unit` there is no ctx,
  so `store` is an ordinary name there.
- A validator signals a failed check by throwing (node) or raising (python).

### WebSockets — `ws.*` and `expect`

A suite, step or scenario can open a WebSocket, send on it, and wait for a
reply by its shape:

```ikt
suite sync {
  state sock

  before {
    res = client.auth.login(ctx.username, ctx.password)
    state.sock = ws.connect(ctx.wsUrl, { headers: { Authorization: "Bearer " + res.token } })
  }

  test "subscribing sends a snapshot" [sync-subscribe] {
    ws.send(state.sock, { type: "subscribe", itemId: ctx.rootId })
    snap = expect state.sock { type: "snapshot", itemId: ctx.rootId } within 5000
    assert.isArray(snap.items)
    expect no state.sock { type: "error" } within 500
  }

  test "a bad token is refused at the handshake" [sync-auth] {
    assert.throws { ws.connect(ctx.wsUrl, { headers: { Authorization: "Bearer nope" } }) }
  }
}
```

- `ws.connect(url, { headers, protocols, within })` returns a socket and
  throws when the server refuses the handshake or it doesn't open in time.
  `ws.send(sock, msg)` sends an object as JSON text and a string as it is.
  `ws.received(sock)` returns everything that has arrived so far, and
  `ws.close(sock)` closes the socket.
- `expect sock { shape } [within ms]` waits for the **first** message, already
  arrived or still to come, that matches, and returns it (assign it with
  `msg = expect …`). Other messages stay queued for later expects, so a test
  doesn't depend on what the server happens to send first. A shape matches when
  every key it names matches: objects partially and recursively, arrays element
  by element (same length), anything else exactly. A string shape matches a
  text message that isn't JSON. On a timeout it fails with the shape and every
  message received. If the server closed the socket, it fails at once, giving
  the close code.
- `expect no sock { shape } within ms` waits the whole window and fails if a
  matching message arrives in it.
- `within` defaults to 5000ms; set `IKT_WS_TIMEOUT` to change the default.
- **Cleanup is the compiler's job.** A suite that uses `ws` closes the sockets
  each test opened when that test ends, pass or fail. Sockets the `before`
  hook opened are closed after the suite.
- The client is the runner's `ctx.ws` if it supplies one, otherwise IKT's own:
  `runtime/ws.js` (Node's built-in WebSocket on Node 22+, and on older Node
  an RFC 6455 client over `http`/`https`, built-ins only; re-exported by
  `runtime/node` as `ws`) or `runtime/python/ikt_ws.py` (an RFC 6455 client
  on the standard library only, re-exported by `ikt_api`).
- A transport that isn't a plain WebSocket, such as socket.io, keeps the
  language and swaps the client. The runner sets `ctx.ws` to IKT's client with
  its own `connect` that returns `ws.wrap({ send, close, subscribe })`
  (node). In Python that is `ws.wrap(send, close)`, then `sock.push(msg)` for
  each message.
- `expect` compiles to `ws.expect(sock, shape, ms)` / `ws.expectNone(…)`
  (python `expect_none`), so those calls work too.
- node awaits every `ws.*` call. Python calls them synchronously, with
  snake_case method names. Bash can't open a socket: the generated script
  says so instead of skipping the call silently.

Why it is built in: a reply can arrive out of order, after other messages,
or never. Waiting for it with a timeout, keeping the messages that don't
match, and saying what did arrive is the part every app's own socket helper
got wrong or left out. Closing sockets when a test fails is the part a
hand-written suite forgets. Without that, a failed expect left the process
hanging.

### MongoDB Validation
The original MongoDB validator, kept as it was: `mongo.*` compiles to an
import of the consumer's `helpers/mongo-validator` (node) or
`helpers.mongo_validator` (python).
```ikt
mongo.assertItemExists(id, { title: "Test" })
mongo.assertItemNotExists(id)
mongo.assertShareExists(id)
mongo.assertAttachmentExists(id)
mongo.getUser(userId)
```

### File uploads — `file()`

`file("relative/path"[, "mime/type"])` compiles to a multipart file part: the node
and python API clients detect the marker in a request body and switch the whole
request to `multipart/form-data` (the body key becomes the file field name, other
body fields become plain form fields). Relative paths resolve against
`$IKT_FIXTURES_DIR` (a runner typically points it at its fixtures directory).

```ikt
res = client.attachments.attachmentsUpload({
  itemId: state.cardId,
  file: file("ikt-upload-fixture.txt", "text/plain")
})
```

The bash client has no multipart support — a bash run of an upload test fails
loudly rather than silently JSON-encoding the marker.

### Object Literals
```ikt
{ key: "value", num: 42, flag: true, nested: { a: 1 } }
embedArticleImages(html, { fetchImage })        # shorthand: { fetchImage: fetchImage }
{ a, b: b * 10, ...rest }
```

A shorthand property is a bare name followed by `,`, `}` or a line break; it is
the name's value under the same key (python `{'a': a}`). Only a plain name can
be shorthand — a quoted or reserved-word key still needs `key: value`.

### Array Literals
```ikt
["a", "b", "c"]
```

### Null Coalesce
```ikt
state.boardId = res.id ?? res.item.id
```
Compiles to optional chaining in Node.js (`res.id || res.item?.id`), `.get()` chains in Python, `jq` in Bash.

### String Concatenation
```ikt
name = "Updated " + ctx.name
msg = "Item " + state.boardId + " created"
```
Compiles to:
- **Node.js**: `'Updated ' + ctx.name`
- **Python**: `"Updated " + ctx["name"]`
- **Bash**: `"Updated $NAME"`

### Array Index Access
```ikt
first = items[0]
last = items[len(items) - 1]
nested = res.entries[0].id
dynamic = items[i]
```
Compiles to:
- **Node.js**: `items[0]`
- **Python**: `items[0]`
- **Bash**: `$(echo $items | jq -c '.[0]')`

### `each` / `for` Iteration
```ikt
each entry in res.entries {
  assert.ok(entry.timestamp, "Entry should have timestamp")
}

# 'for' is an alias for 'each'
for item in items {
  log(item.title)
}
```
Compiles to:
- **Node.js**: `for (const entry of res.entries) { ... }`
- **Python**: `for entry in res.entries: ...`
- **Bash**: `for entry in $(echo $arr | jq -c '.[]'); do ... done`

`while` repeats while its condition holds — in units, API scenarios and UI
scenarios alike. An async call in the condition is awaited each time round, which
makes it the way to poll for something that lands later:

```ikt
saved = http.readAction("spatial-workspace-get", "/api/spatial-workspace")
tries = 0
while (len(saved.data.workspace.representations) == 0 && tries < 30) {
  sleep(500)
  saved = http.readAction("spatial-workspace-get", "/api/spatial-workspace")
  tries = tries + 1
}
```

A statement a generator cannot emit is a compile error, never dropped.

### Arithmetic Operators

```ikt
total + 1
total - 1
days * 86400000
bytes / 1024
index % 3
```

`*`, `/` and `%` bind tighter than `+` and `-`, so `a + b * c` is `a + (b * c)`.
Use parentheses to override. All five work anywhere an expression is allowed —
including inside constructor arguments and object literals, which is where the
absence of the multiplicative level used to surface as a confusing
`Expected ')' after constructor arguments` pointing at the operator:

```ikt
createdAt: new Date(Date.now() - ageDays * 86400000)
```

### Regex Literals

```ikt
imgs = a.contentHtml.match(/<img[^>]*>/g) || []
uses = (out.html.match(/\.\.\/Images\/x\.png/g) || []).length
assert.ok(/^item-\d+$/i.test(id))
```

JavaScript's `/pattern/flags`, emitted by node exactly as written. A `/` is a
regex or division depending on the token before it, the way JavaScript decides:
**division** after a value — a name, number, string, `)`, `]`, `}`,
`true`/`false`/`null`, `state` — and a **regex** anywhere else (start of a line,
after an operator, `(` `,` `=` `:` `[` `!` `&&` `||` `?`, or after `return`,
`typeof`, `throw`, …). So `bytes / 1024` and `(a + b) / 2` stay division. A
pattern may contain `/` inside a character class (`[^/]`) or escaped (`\/`),
and `#` inside it is not a comment; it cannot span lines.

One JavaScript corner is not reproduced: after a braceless `if (cond)` a
statement cannot START with a regex (`if (x) /a/.test(s)` reads `)` then
division) — write `if (x) ok = /a/.test(s)` or use braces.

Target support: **node** as written; **python** `re.compile("…")` with `i`/`m`/`s`
mapped to `re.I`/`re.M`/`re.S` (`g`/`y` dropped; method calls are not
translated); **bash** reports it as unsupported.

### Comparison Operators
```ikt
children.length >= 1
a == b
x != null
```

### Logical Operators
```ikt
a && b
a || b
```

### Conditional Operator
```ikt
label = problem ? "problem: " + problem : "fine"
size = n > 100 ? "big" : n > 10 ? "medium" : "small"
```

As in JavaScript: lowest precedence (below `||` and `??`), nesting to the right.
An async call in any part is awaited where it stands. Python emits
`b if a else c`; bash a subshell that tests and echoes one side.

### Optional Chaining
```ikt
timeout = registry[id]?.timeout
name = user?.profile?.name
count = list?.filter(x => x.done)
```

`a?.b` reads undefined when `a` is null or undefined (node emits `?.`). It once
compiled silently as `a.b` — an unknown `?` was dropped — so older tests that
used it threw where a value was missing; they now read undefined, as written.

### Arrow Functions

```ikt
match = options.find(o => o.kind == "accept-server")
kinds = options.map(o => o.kind)
pairs = rows.filter((a, b) => a != b)
value = compute(() => 1)
```

The body's value is returned, so an object literal needs the same wrapping
parentheses JavaScript requires — `x => ({ a: 1 })` — because a bare `{` reads
as a block. The parentheses may span lines (`x => (\n  { a: x }\n)` or
`x => ({\n  a: x\n})`), and node output keeps them (`(x) => ({ a: x })`).
A block body is a statement block, laid out over as many lines as needed:

```ikt
fetchImage = (url) => {
  fetched.push(url)
  if (url.includes("good")) { return png() }
  return null
}
out = embedArticleImages(html, { fetchImage })
```

A block body (`x => { … }`) is a statement block — node emits it as one;
python and bash refuse it rather than mistranslate it. Assigning, inside a
block body, a name an enclosing scope already declares is a WRITE to that
variable (`done = false` … `p.then(() => { done = true })` changes `done`), and
the outer declaration is emitted `let`; a name only the body assigns stays a
local of the callback. A body that awaits (a `sleep`, an async helper) is
emitted as an `async` arrow.

A unit helper can return an arrow — `return () => { … }` (an id generator handed
to the code under test, say) — and `return (a + b) * 2` returns the whole
expression. Only `return(x)` written with no space keeps its reading as a call.

Arrows exist mainly so an assertion can pick one element out of a returned
array (`res.items.find(o => o.id == wanted)`) instead of asserting positionally.

Target support: **node** emits an arrow; **python** emits a `lambda`; **bash**
has no first-class functions and reports the construct as unsupported rather
than emitting something that would run and test nothing.

### Spread

```ikt
ids = [...new Set(found.map(o => o.id))]
largest = Math.max(...sizes)
request = { ...defaults, title: "Changed" }
```

`...x` spreads an array into an array literal or a call's arguments, and an
object's properties into an object literal. **node** emits it as written;
**python** unpacks with `*` (lists, calls) and `**` (dicts); **bash** has no
such values and reports it as unsupported.

### `delete`

```ikt
delete process.env.API_KEY
delete cache[key]
```

Emits `delete` in node and `del` in python. `delete` is *contextual*, not a
reserved word — it is only an operator directly before an identifier, so
`store.delete(id)` is still an ordinary method call and any suite using
`delete` as a name is unaffected.

### `typeof`

```ikt
assert.ok(typeof res.count == "number")
if (typeof value == "string") { ... }
```

JavaScript's `typeof`, binding the same way (`typeof x.y == "string"` compares
the type of `x.y`); `typeof(x)` is the operator too, not a call, and an async
operand is awaited first. **node** emits it as written; **python** maps values
to JavaScript's names (`None` is `"object"`, as `null` is); **bash** reports it
as unsupported. A bare `typeof` with no value is a compile error. For checking a
response's shape, `assert.shape` says more when it fails.

## Built-in Functions

| Function | Purpose | Node.js | Python | Bash |
|----------|---------|---------|--------|------|
| `toArray(res, "key1", "key2")` | Normalize response: if array return as-is, else try `res.key1` then `res.key2` | ternary | `isinstance` check | `jq` |
| `base64(str)` | Base64-encode a string | `Buffer.from().toString('base64')` | `base64.b64encode()` | `base64` |
| `timestamp()` | Current time in milliseconds | `Date.now()` | `int(time.time() * 1000)` | `date +%s%3N` |
| `isoDate(offsetMs?)` | ISO 8601 timestamp: now, or now shifted by `offsetMs` (negative = past) — for alarm, schedule and expiry fixtures | `new Date(Date.now() + offsetMs).toISOString()` | `utcnow() + timedelta(milliseconds=…)` | `date -u -d @…` / `-r …` |
| `epochZero()` | ISO timestamp for Unix epoch (1970-01-01) | `new Date(0).toISOString()` | `datetime(1970,1,1)` | literal |
| `date(iso)` | Construct a Date from an ISO string (mainly for `unit` tests exercising date-handling modules; node also accepts `date(y, m, d, h, min)` component form) | `new Date(...)` | `datetime.fromisoformat()` (ISO form only) | ISO string pass-through |
| `log(args)` | Console/print output | `console.log()` | `print()` | `echo` |
| `sleep(ms)` | Delay execution by ms | `await new Promise(r => setTimeout(r, ms))` | `time.sleep(ms/1000)` | `sleep $((ms/1000))` |
| `randomString(len)` | Random alphanumeric string | `crypto.randomBytes().toString('hex')` | `random.choices()` | `/dev/urandom \| base64` |
| `waitUntil(read, cond?, opts?)` | Call `read()` until `cond(value)` holds (default: the value is truthy) and return the value. A throw in `read`/`cond` counts as "not yet". `opts`: `tries` (10), `intervalMs` (500), `timeoutMs` (instead of tries), `message`, `soft` (return the last value instead of failing). The failure names the wait and the last value — e.g. `saved = waitUntil(() => remote.execute(s, "item.read", {id: id}, 15000), (r) => r.result.data.title == "New", { tries: 10, intervalMs: 1000, message: "the title was saved" })` | inline `runtime/wait.js` source, awaited | `_ikt_wait_until()` helper | refused at compile time |
| `totp(secretOrUri, atMs?)` | Current RFC 6238 one-time code for a base32 secret or an `otpauth://` URI (its digits/period/algorithm win) — the authenticator app's half of a 2FA test | inline `runtime/totp.js` source (no package dependency) | `_ikt_totp()` helper (hmac) | `oathtool --totp -b` (bare secret only) |
| `jsonStringify(obj)` | Serialize to JSON string | `JSON.stringify()` | `json.dumps()` | `jq -c .` |
| `len(arr)` | Array, string or object size (object = number of keys). **null/undefined throw** — a missing field is not an empty one; write `len(x ?? [])` when absence is allowed | size helper (`.length` / `Object.keys().length`) | `len()` | `jq 'length'` |
| `keys(obj)` | Object keys as array | `Object.keys()` | `list(.keys())` | `jq 'keys'` |
| `merge(base, patch, …)` | Shallow, right-biased object merge — **this is the language's object spread**; see the note below | `Object.assign({}, …)` | `{**a, **b}` | `jq -s '. + $x'` |
| `param(name, default)` | Runtime parameter lookup (CLI → env → default) | `config.param(name, default)` | — | — |

> **`merge` instead of `...` spread.** The grammar has no spread operator, and
> `merge` is why it does not need one. Test fixtures are written as "these
> defaults, with this one field different", which is an object merge; every use of
> spread found across the consuming apps was exactly that — none spread an array,
> a call argument or a rest parameter. As a builtin it costs no token, no parser
> rule and no AST node, and it works in every generator that has objects.
>
> It earns its place where the base is a value the test does **not** spell out —
> a module's own exported constant, an element of a fixture array:
>
> ```
> assert.equal(activeFilterCount(merge(NO_FILTERS, { openChatsOnly: true })), 1)
> ```
>
> Writing that literal longhand would copy the module's data into the test, and
> the copy then stops tracking the original: the module gains a field, the test
> goes on asserting the old shape, and nothing says so.
>
> It is **shallow and right-biased**, matching `Object.assign` — a nested object
> in `patch` replaces the one in `base` rather than merging into it. (The bash
> generator uses jq's `+` for that reason, never `*`, which is jq's *recursive*
> merge and would agree with the other generators on flat fixtures then quietly
> disagree on nested ones.)

> **A unit's own names win.** Inside a `unit`, a `fn` helper, a `require`d name
> or a `mock` binding with the same name as a builtin **shadows** it, exactly as
> the nearest declaration does in JavaScript: `fn first() {…}` makes `first()`
> call the helper, and `require { sort } from "./lib"` makes `sort(xs, "k")` call
> the module's `sort`. Other units in the file that declare no such name keep
> the builtin. (API suites and scenarios cannot declare functions, so builtins
> there always apply.)

### Collection Functions

| Function | Purpose | Node.js | Python | Bash |
|----------|---------|---------|--------|------|
| `first(arr)` | First element | `arr[0]` | `arr[0]` | `jq '.[0]'` |
| `last(arr)` | Last element | `arr[arr.length - 1]` | `arr[-1]` | `jq '.[-1]'` |
| `find(arr, prop, val)` | First item where `prop === val` | `.find(x => x[prop] === val)` | `next(x for x if ...)` | `jq select` |
| `filter(arr, prop, val)` | All items where `prop === val` | `.filter(x => ...)` | `[x for x if ...]` | `jq select` |
| `contains(arr, val)` | Check if array includes value | `.includes(val)` | `val in arr` | `jq contains` |
| `every(arr, prop)` | All items have truthy `prop` | `.every(x => x[prop])` | `all(...)` | `jq all` |
| `some(arr, prop)` | At least one has truthy `prop` | `.some(x => x[prop])` | `any(...)` | `jq any` |
| `pluck(arr, prop)` | Extract `prop` from each item | `.map(x => x[prop])` | `[x[prop] for x]` | `jq [.[].prop]` |
| `sort(arr, prop?)` | Sort by optional property | `[...arr].sort(...)` | `sorted(...)` | `jq sort_by` |
| `unique(arr)` | Deduplicate values | `[...new Set(arr)]` | `list(set(arr))` | `jq unique` |
| `flatten(arr)` | Flatten one level | `.flat()` | list comprehension | `jq flatten` |
| `reverse(arr)` | Reverse order | `[...arr].reverse()` | `list(reversed(...))` | `jq reverse` |
| `slice(arr, start, end?)` | Extract sub-array | `.slice(start, end)` | `arr[start:end]` | `jq .[start:end]` |
| `count(arr)` | Same as `len` (null/undefined throw) | size helper | `len()` | `jq length` |
| `isEmpty(arr)` | Check empty (null/undefined throw, as `len`) | `size === 0` | `len() == 0` | `jq 'length == 0'` |
| `notEmpty(arr)` | Check non-empty (null/undefined throw, as `len`) | `size > 0` | `len() > 0` | `jq 'length > 0'` |

## Context Variables

Available in test bodies via `ctx.<property>`:

| Variable | Description |
|----------|-------------|
| `ctx.userId` | Test account user ID |
| `ctx.email` | Test account email |
| `ctx.name` | Test account display name |
| `ctx.password` | Test account password |
| `ctx.apiKey` | API key |
| `ctx.accessToken` | JWT access token |
| `ctx.refreshToken` | JWT refresh token |
| `ctx.jwtClient` | Client using JWT auth (for refresh-token tests) |
| `ctx.mcp` | MCP client for the server's MCP endpoint, when the consumer attaches one (see below) |

### MCP tools end to end (`ctx.mcp`)

A check on an MCP server's tool metadata cannot tell you whether a tool call
works — a tool can advertise an input it never sends, or drop the error code an
agent needs. `ikt-tools/runtime/mcp` is a small Streamable HTTP client that
connects the way an agent does. A consumer attaches one to the test context:

```js
const { createMcpClient } = require('ikt-tools/runtime/mcp');
ctx.mcp = createMcpClient({ url: `${baseUrl}/mcp`, token: apiKey, insecure: true });
```

and suites call it through `ctx.mcp` (every call is awaited):

| Call | Returns |
|------|---------|
| `ctx.mcp.tools()` | Every listed tool `{ name, description, inputSchema }` (all pages; cached) |
| `ctx.mcp.tool(name)` | One tool, or `null` |
| `ctx.mcp.toolInputs(name)` | The tool's input names, sorted |
| `ctx.mcp.call(name, args)` | `{ isError, text, data, content }` — `data` is the text parsed as JSON |
| `ctx.mcp.close()` | Ends the session |

```ikt
test "an agent's delete goes to the bin" {
  r = ctx.mcp.call("delete_item", { id: state.itemId })
  assert.strictEqual(r.isError, false)
  refused = ctx.mcp.call("delete_item", { id: state.itemId })
  assert.strictEqual(refused.data.code, "AGENT_PERMANENT_DELETE_REFUSED")
}
```

A tool's own failure comes back with `isError: true` (assert on it); a protocol
failure — an unknown tool, arguments the tool's schema rejects — throws, with
the JSON-RPC error on `err.rpcError`. The session opens on first use.

## Compilation

IKT has no compile CLI of its own: each project has a small generate script that finds its
`.ikt` files, compiles each with that project's options (action catalog, target language,
output paths) and writes the results. `ikt-tools/tools/compile` provides the loop, and
`examples/` in the IKT repository has complete generate scripts:

```javascript
const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');

const jobs = discoverIktFiles('tests/ikt').map((f) => ({
  label: f.id,
  out: `tests/generated/${f.id}.test.js`,
  run: () => ikt.compile(f.source, { lang: 'node', displayName: f.id, actions }),
}));
process.exit(runCompileJobs(jobs) ? 1 : 0);
```

### Programmatic API

```javascript
const ikt = require('ikt-tools');

const result = ikt.compile(source, {
  lang: 'node',           // 'node' | 'python' | 'bash'
  displayName: 'Items',   // Category display name
  description: '...',     // Category description
  actions: [              // Action metadata for ACTIONS/VERSIONS arrays
    { id: 'items-get', version: '1.0.0' },
  ],
});

if (result.errors.length > 0) {
  // Parse errors
} else {
  console.log(result.code);
}
```

## Scenarios & Reusable Steps

> **Full guide**: See [IKT-SCENARIOS-GUIDE.md](./IKT-SCENARIOS-GUIDE.md) for comprehensive coverage of all scenario constructs including tags, data-driven tests, cross-user `as` blocks, and stubs.

IKT supports Given/When/Then scenarios with reusable step definitions for E2E and integration testing.

### Step Definitions

Step definitions are reusable, parameterized blocks of IKT code. Place them in `tests-ikt/steps/` as `.ikt` files.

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

step "the board is cleaned up" () {
  try {
    if state.boardId {
      client.items.itemsDelete(state.boardId)
    }
  }
}
```

- **`step`** keyword defines a named, parameterized block
- Parameters listed in parentheses after the name
- Steps share `state` with the calling scenario
- Steps receive `ctx`, `state`, and `assert` automatically; user parameters follow
- Step files compile to helper functions in each target language

### Scenarios

Scenarios are sequential test flows using Given/When/Then clauses. Place them in `tests-ikt/scenarios/` as `.ikt` files.

```ikt
# scenarios/share-flow.ikt

scenario "Share a board and manage permissions" {
  state boardId, shareId

  given "a board exists" ("Share Flow Board")

  when {
    res = client.shares.sharesCreate({
      itemId: state.boardId,
      recipientEmail: "user@test.local",
      shareRoleId: "share-readonly"
    })
    state.shareId = res.id ?? res.share.id
  }

  then {
    assert.ok(state.shareId, "Share should be created")
  }

  after {
    try {
      if state.boardId { client.items.itemsDelete(state.boardId) }
    }
  }
}
```

### Clause Syntax

Each clause can either **reference a step** or have an **inline body**:

```ikt
# Step reference — calls a named step with arguments
given "a board exists" ("My Board")
when "the board is shared with {email} as {role}" ("user@test.local", "share-edit")

# Inline body — code runs directly in the scenario
then {
  assert.ok(state.shareId, "Share should exist")
}

# Inline given/when also supported for one-off setup
given {
  state.tempValue = "test"
}
```

### How Scenarios Compile

Each scenario becomes a single sequential test:
- **Node.js**: `async function` with step calls via `await steps['name'](ctx, state, assert, ...args)`
- **Python**: `def` with step calls via `steps["name"](ctx, state, assert_, ...args)`
- **Bash**: shell function with step calls via `step_name "arg1" "arg2"`

Step definition files compile to importable modules:
- **Node.js**: `module.exports = { steps }` — map of step name → async function
- **Python**: `steps = { "name": func }` — dict of step name → function
- **Bash**: shell functions sourced via `source`

### Programmatic API

```javascript
const ikt = require('ikt-tools');

// Compile step definitions
const stepResult = ikt.compileSteps(stepSource, { lang: 'node' });

// Compile scenarios with step module references
const scenarioResult = ikt.compileScenario(scenarioSource, {
  lang: 'node',
  stepModules: [{ varName: 'commonSteps', path: '../steps/common' }],
});
```

### Device Profiles

Profiles define named device configurations for functional test scenarios. Declare at the top level, before scenarios.

```ikt
profile "desktop" {
  driver: "web"
  viewport: 1280, 720
}

profile "tablet-vertical" {
  driver: "web"
  viewport: 1024, 768
}
```

- **`driver`**: `"web"` (Playwright), `"ios"` (xcrun simctl), `"android"` (adb/emulator), `"desktop"` (native desktop app), or `"mobile"`. Default: `"web"`.
  - `"mobile"` is a *polymorphic* driver for multi-platform scenarios (see below): the runner resolves it to the compiled variant's platform (`ios` or `android`) at runtime, so one profile serves both.
- **`viewport`**: `width, height` in pixels. Default: `1280, 720`.

### Multi-platform scenarios

A UI scenario may carry more than one platform tag — e.g. `@ui @ios @android`. The compiler then emits **one variant per platform**: `compileScenario` returns the primary variant as `code` (first tag in the canonical `ios → android → desktop` order, byte-identical to a single-platform file) plus a `variants` map (`{ ios: code, android: code }`) and a `platforms` array. Pass `options.platform` to emit a single named variant.

```ikt
profile "mobile-default" {
  driver: "mobile"
}

@ui @ios @android
scenario "Runs on both mobile platforms" {
  given {
    use profile "mobile-default"
    ...
  }
}
```

Small per-platform divergences use the runner-provided `config.platform` with the existing `if` support — there is no compile-time platform-guarded block grammar:

```ikt
if config.platform == "android" {
  browser.screenshot("android-only")
}
```

### `use profile`

Applies a profile inside a scenario clause body. Changes the browser viewport.

```ikt
@ui
scenario "Responsive test" {
  given {
    use profile param("profile", "desktop")
    browser.login(config.testEmail, config.testPassword)
  }
  when {
    use profile "tablet-vertical"
    browser.screenshot("tablet-view")
  }
}
```

Compiles to `await browser.applyProfile(PROFILES[expr]);`.

### Browser Helpers Reference

Inside a `@ui` scenario, the `browser` object exposes the following methods.
All are async and the IKT compiler emits `await` automatically.

| Method | Purpose |
|---|---|
| `browser.login(email, password)` | Fill the login form and submit. Waits for navigation away from `/login`. |
| `browser.logout()` | Click the Log Out button (or fall back to `/login`). |
| `browser.navigateTo(path)` | `page.goto(baseUrl + path)`. |
| `browser.reload()` | Reload the current page (`waitUntil: 'domcontentloaded'`, so it returns even when the backend is blocked). |
| `browser.applyProfile(profile)` | Resize viewport to match a `profile { ... }` block. |
| `browser.screenshot(name)` | Save `screenshots/<name>.png`. |
| `browser.waitForSelector(selector, opts?)` | Wait for a CSS selector to appear. |
| `browser.waitForText(text, opts?)` | Wait for visible text. |
| `browser.fillField(selector, value)` | `page.fill(selector, value)`. |
| `browser.clickSelector(selector, opts?)` | `page.click(selector, opts)`. |
| `browser.getUrl()` | Current page URL. |
| `browser.tapAt(x, y)` | (ios driver) HID tap at raw screen points via idb — the RN accessibility tree is empty, so coordinates are read off a screenshot (points = screenshot px / device scale). |
| `browser.swipeAt(x1, y1, x2, y2, opts?)` | (ios driver) HID swipe between two screen points via idb — scroll RN views, e.g. `browser.swipeAt(200, 700, 200, 250)` scrolls up one screenful. `opts.duration` seconds (default 0.3). |

#### On-screen elements, scrolling and the keyboard (`runtime/ui-helpers`)

A harness gives its phone / desktop drivers these verbs with
`require('ikt-tools/runtime/ui-helpers').attachUiHelpers(driver, app)`, where `app` reads the
app's own remote control: `rect(key)`, `window()`, and optionally `keyboard()` and `hideKeyboard()`.
The driver supplies `tapPoint(x, y)` and `swipePoint(x1, y1, x2, y2)` in app points
(`TouchDrag.tap` / `TouchDrag.swipe`). Everything is in **app points**, on every platform.

| Method | Purpose |
|---|---|
| `browser.tapRect(rect, {dx, dy}?)` | Tap the middle of a rect (`{x, y, width, height}`, or a remote reply whose `result.data` is one). |
| `browser.tapKey(key, opts?)` | Read an element's rect by key and tap its middle; `{ scroll: true }` scrolls it into view first. Fails naming the key when it is not on screen. |
| `browser.windowSize()` | `{width, height}` of the app window. |
| `browser.scrollIntoView(key, opts?)` | Swipe until the element is inside the visible area — above the keyboard when it is up — then wait for the fling to stop and return the element's current rect. Swipes are sized to the window (no coordinates tuned for one phone). `opts`: `margin` (40), `top` (a bar's height to keep clear), `visibleHeight` (how much of a tall element must show, 60), `maxSwipes` (8), `keyboard: false`, `x`, `soft`. |
| `browser.waitForKeyboard(opts?)` | Wait until the keyboard is up (`{ visible: false }`: down); returns its state. `timeoutMs` (5000), `settleMs` (300), `soft`. |
| `browser.dismissKeyboard()` | Put the keyboard away **only when it is up** — Android's Back with no keyboard leaves the app. Returns whether it was up. |

> **Android: typing leaves touch mode.** A harness types with `adb shell input text`, which sends
> hardware key events, and the first key event takes the app out of touch mode. From then on a view
> that loses focus hands it to the first focusable view on screen (not to nothing), and a typed space
> can click that view. Focus bugs that only show in tests, or for people with a hardware keyboard,
> come from here. A text box that keeps its focus is asserted with `waitForKeyboard` after typing.

#### Network Mocking (offline-first tests)

| Method | Purpose |
|---|---|
| `browser.blockBackend()` | Aborts all `**/api/**` and `**/health` requests with `failed`, simulating ERR_FAILED. Pair with `unblockBackend()` to restore. |
| `browser.unblockBackend()` | Removes the blocks set by `blockBackend()`. |
| `browser.evalInPage(fnString)` | Generic `page.evaluate()` wrapper. Pass the function as a string (IKT can't serialise closures): `browser.evalInPage("() => window.__authStore.getState().user?.id")`. |
| `browser.setSchemaVersion(storeGlobalName, version)` | Inject a fake `_schemaVersion` into a persisted Zustand store via its `window.__<store>` debug global, used to force the MigrationGate flow on the next reload. |
| `browser.isOffline()` | Returns true if the offline banner is currently visible (uses `[data-testid='offline-banner']`). |
| `browser.getConsoleLogs(filter?)` | Returns the captured browser console entries (timestamped `console.*` / `pageerror` / `requestfailed`, also streamed to `<outputDir>/console.log`). Optional `filter` is a case-insensitive substring, e.g. `browser.getConsoleLogs("WebGLRenderer")`. |
| `browser.consoleErrors(ignore?)` | Returns only error-level entries (`console.error` + `pageerror` + `requestfailed`) — the "assert no console errors" guard. `ignore` is a substring or array of substrings to drop known-benign noise. Example: `errs = browser.consoleErrors(); assert.strictEqual(errs.length, 0, "no console errors")`. |

These primitives exist for tests in `tests-ikt/ui/offline-cached-session.ikt`,
`offline-no-session.ikt`, and `migration-gate.ikt`. See those scenarios
for usage patterns.

### Screen text and system prompts — `screen.*` / `device.*`

Native targets show UI the app under test cannot see: iOS draws its
"Open in “App”?" prompt, permission alerts and the share sheet out of the app's
process, so they are in neither the app's remote-control state nor idb's
accessibility tree. These verbs read the **screen itself** and tap what they find.
They are async (the compiler awaits them) and, inside a UI scenario, `screen` and
`device` are reserved names.

| Verb | Returns |
|---|---|
| `screen.texts()` | Every line of text on screen: `[{ text, x, y, w, h }]` in tap units. |
| `screen.findText(text, opts?)` | The line's box `{ text, x, y, w, h, cx, cy }`, or `null`. One look unless `opts.timeout` (ms). |
| `screen.waitForText(text, opts?)` | The box; throws after `timeout` (default 10000), listing what was on screen. |
| `screen.tapText(text, opts?)` | Waits (default 10000) and taps the box's centre: `{ found: true, text, at, box }`. A miss throws, or with `optional: true` returns `{ found: false, seen }`. |
| `device.acceptSystemAlert(button?, opts?)` | Presses an alert button if an alert shows within `timeout` (default 3000): `{ found, tapped, button, at, title, dismissed }`; `{ found: false }` when none does — harmless where the OS does not prompt. Default buttons: Open, Allow, OK, Continue. |
| `device.dismissSystemAlert(button?, opts?)` | The same; default buttons Cancel, Don't Allow, Not Now, Close. |

`text` is a string or a regex literal. Options (`findText` / `waitForText` / `tapText`):

- `exact` (default `true`): the whole line; `false` for a line containing it. Curly and straight quotes match, whitespace collapses. `ignoreCase`.
- `near`: text (a line **containing** it) or a box — the candidate nearest that anchor, never the anchor itself; `null` if the anchor is not on screen. `maxDistance` caps it (tap units).
- `within`: a box (e.g. one `findText` returned) — only lines whose centre is inside.
- `index`: the n-th match (reading order, or by distance with `near`).

Alert options: `title` (a line containing it, or a regex). With a title the button must be
the one nearest it, within `maxDistance` (default 8 title-line heights), so the same word
elsewhere on screen ("Open" in the app's own toolbar) is never pressed. `button` may be a
list, tried in order. After the tap it looks again; `dismissed` says whether the alert went.

```ikt
browser.openUrl("myapp://shares/" + shareId)
device.acceptSystemAlert("Open", { title: /^Open in /, timeout: 3000 })

screen.tapText("Save to Files", { timeout: 20000 })
if screen.findText("Keep Both") { screen.tapText("Keep Both") }
folder = screen.waitForText("On My iPhone")
browser.tapAt(folder.x - 40, folder.cy)         # an icon beside a label
```

**Platforms.** The compiled call is `_iktScreen(browser, "<verb>")`: the driver's
`browser.screen` (and `browser.device`, defaulting to `browser.screen`). A driver without
one fails with "`screen.tapText` is not supported on the <platform> driver".

- **iOS simulator** — screenshot (`simctl io screenshot`) → Apple Vision OCR
  (`runtime/screen-text/ocr-text.swift`, compiled once per source with `swiftc` into the
  temp folder) → pixels ÷ the screen's scale (`idb describe` density, else screenshot
  width ÷ width in points) = points → `idb ui tap`. About 1–1.5 s per look.
- **Android** — the `uiautomator` hierarchy (system dialogs included), in pixels; `input tap`.
- **Web / desktop** — not supported (use `browser.waitForText` / selectors).

A harness wires a driver with `ikt-tools/runtime/screen-text`:

```js
const { ScreenText, iosSimulatorBackend, androidBackend } = require('ikt-tools/runtime/screen-text');
get screen() { return this._screen ??= new ScreenText(iosSimulatorBackend({ udid, tap: (x, y) => myIdbTap(x, y) })); }
get device() { return this.screen; }
// Android: new ScreenText(androidBackend({ run: (args) => adb(args), dump: () => uiautomatorXml() }))
```

The module also exports the pure pieces (`selectText`, `findAlertButton`, `textMatches`,
`pixelsToPoints`, `scaleFor`, `pngSize`, `parseUiautomatorXml`) and `ocrImage(file)` for
other tools. A backend is any `{ name, texts(), tap(x, y) }` whose boxes are in its tap units.

**`if` on an async call.** In a UI scenario an `if` whose condition is a bare async call
(`if screen.findText("Keep Both")`, `if browser.isOffline()`) is awaited; before, the
Promise was always truthy.

### `param()` Built-in

Looks up a runtime parameter: CLI `--param key=value` → env var `UI_TEST_PARAM_KEY` → default value.

```ikt
device = param("profile", "desktop")
```

CLI usage: `node run.js ui/smoke-web --param profile=tablet-vertical`

### Extended Scenario Constructs

These constructs are available in scenario files. See [IKT-SCENARIOS-GUIDE.md](./IKT-SCENARIOS-GUIDE.md) for full details.

| Construct | Syntax | Purpose |
|-----------|--------|---------|
| `and` | `and "step" (args)` or `and { ... }` | Continue previous clause kind |
| `expect` / `should` | `expect { ... }` | Aliases for `then` |
| `background` | `background { ... }` | Shared setup for all scenarios in file |
| `@tag` | `@smoke scenario "..." { ... }` | Tag for filtering |
| `with` | `scenario "..." with (p) [(v)] { ... }` | Data-driven expansion |
| `as` | `as "user" { given/when/then... }` | Cross-user context switching |
| `stub` | `stub "email" as emailStub` | Declarative test doubles |
| `persona` | `persona "name" { board/list/card... }` | Declarative data seeding |
| `seed persona` | `seed persona "name"` | Seed a persona from any block |
| `profile` | `profile "name" { driver: "web" \n viewport: W, H }` | Named device configuration |
| `use profile` | `use profile "name"` or `use profile expr` | Apply a device profile |
| `import` | `import persona/scenario "name" from "file"` | Cross-file import |
| `run scenario` | `run scenario "name"` | Inline an imported/local scenario |

## Personas

Personas declare item hierarchies that seed realistic test data via API calls. Use `given persona "name"` in a scenario, or the statement `seed persona "name"` in any block (a suite's `before`, a test, a step, a scenario body), to seed the persona's items.

### Declaration

```ikt
persona "app-creator" {
  board "Computer Project Kanban" as main-board {
    list "Backlog" {
      card "Research database options" @research @backend
      card "Design auth flow" @design @security
    }
    list "In Progress" {
      card "Implement search" @feature @frontend @backend
    }
    board "Architecture Decisions" {
      list "Frontend" {
        card "React vs Vue" @architecture @frontend
      }
    }
  }

  board "Focus" as focus-board {
    list "Today" {
      card "Fix login bug" @urgent @bug
    }
  }

  link "Focus" from main-board to focus-board
}
```

### Item Syntax

```
<type> "title" [("description")] [as refname] [@tag1 @tag2...] [with { field: value, ... }] [{ children }]
```

- **Type**: one of the compile's `personaTypes` option, default `board`, `list`, `card` — parsed contextually (not keywords). Any other type is a compile error naming the vocabulary, so a consumer seeding its own items passes its own: `compile(src, { personaTypes: ['epic', 'ticket'] })`
- **Title**: quoted string
- **Description**: optional quoted string in parentheses — if tags are present, they are used as the description instead
- **Ref**: optional `as refname` — creates a named reference accessible via `state.persona<RefName>`
- **Tags**: optional `@word` annotations — stored as the item's description (e.g., `@urgent @bug` → `"@urgent @bug"`)
- **Fields**: optional `with { ... }` object, added to the item's create call (`with { status: "Open", role: "BE" }`)
- **Children**: optional `{ ... }` block containing nested items

### Links

```
link "title" from sourceRef to targetRef
```

Creates a link item with `type: 'link'` under the source ref, pointing to the target ref via `linkedItemId`. Both refs must be declared with `as`, or the compile fails.

### Seeding from any block

`seed persona "name"` is a statement, so a persona is not tied to scenarios: a suite can seed once in its `before`, or a test can seed its own copy. `seed` is contextual — only `seed` followed by `persona` is this statement, so `seed` stays usable as a name.

```ikt
suite search {
  before {
    seed persona "app-creator"
  }

  test "finds a seeded card" [items-search] {
    res = client.search.itemsSearch({ q: "database options" })
    assert.ok(res.items.total >= 1)
  }
}
```

Bash compiles the statement to an `# unsupported in bash` comment; use `given persona` in a bash scenario.

### Who makes the items: `ctx.persona`

The seed function makes each item through the host. When the context carries a `persona` object with a `create(fields)` method, every item and link goes to it:

- an item: `{ type, title, description, tags, parentId, position, fields }` (`tags` without the `@`; `description` only when written; `fields` is the item's `with { … }`, kept apart so a field called `type` can't replace the item's type)
- a link: `{ type: 'link', title, parentId, linkedItemId }`

`create` returns the new item's id, or an object carrying `id` (or `item.id`); that is what children's `parentId` and the `state.persona<Ref>` keys hold. `persona.root()`, if present, gives the top-level items' parent (default `null`). In python the host may be a dict or an object, with plain (not async) methods.

With no `ctx.persona`, items are made through the generated client, exactly as before: `client.items.itemsGetRoot()` for the root and `client.items.itemsCreate(...)` with the tags written as the `@tag` description and the `with` fields merged in (the item's own keys win).

### Using in Scenarios

```ikt
scenario "Search items" {
  given persona "app-creator"

  when {
    res = client.search.itemsSearch({ q: "database" })
  }

  then {
    assert.ok(res.items.total >= 1, "Should find results")
  }

  after {
    try { client.items.itemsDelete(state.personaMainBoard) }
    try { client.items.itemsDelete(state.personaFocusBoard) }
  }
}
```

### State Keys

Each ref in the persona is exposed as `state.persona<RefName>` where the ref name is converted to camelCase:
- `main-board` → `state.personaMainBoard`
- `focus-board` → `state.personaFocusBoard`

The `state` variable is auto-declared when a scenario uses `given persona`, or a suite or scenario uses `seed persona`.

### Generated Output

The persona declaration compiles to a seed function that creates all items through two module-level helpers, `_iktPersonaRoot` and `_iktPersonaCreate` (the host's `ctx.persona`, else `client.items.itemsCreate`):

```javascript
// Node.js
async function _seedPersona_app_creator(ctx, state) {
  const _rootId = await _iktPersonaRoot(ctx);
  const _refs = {};

  const _p0Id = await _iktPersonaCreate(ctx, {
    title: 'Computer Project Kanban', type: 'board',
    parentId: _rootId, position: 0,
  });
  _refs['main-board'] = _p0Id;
  // ... recursively creates all children and links

  state.personaMainBoard = _refs['main-board'];
  state.personaFocusBoard = _refs['focus-board'];
}
```

## Unit Tests (compile to jest)

API suites, scenarios and UI tests all drive the *running server*. A `unit` suite
is different: it exercises a **pure module in-process** (a helper, a util, a
resolver) with no server, no HTTP, no DB. It compiles to a **jest** module so the
same IKT surface (`assert.*`, assignments, `if`/`try`/`each`, object/array
literals) covers plain-function testing too — the thing you'd otherwise reach for
a hand-written jest file to do. Keep authoring in IKT; never hand-write the jest.

```ikt
# tools/tests-ikt/unit/device-helpers.ikt
unit "deviceHelpers.createDeviceInfo — fingerprint stability" {
  # `require` imports names from a module. The path is relative to THIS .ikt file
  # (the natural mental model) — the compiler rewrites it for the generated test's
  # location. Bare npm package ids (e.g. "lodash") pass through unchanged.
  require { createDeviceInfo } from "../../../backend/src/utils/deviceHelpers"
  # Whole-module form: require helpers from "../../../backend/src/utils/x"  → helpers.foo()

  test "same X-Device-Id yields the same fingerprint across builds" {
    a = createDeviceInfo({ headers: { "x-device-id": "dev-A" }, ip: "1.1.1.1" })
    b = createDeviceInfo({ headers: { "x-device-id": "dev-A" }, ip: "2.2.2.2" })
    assert.strictEqual(a.deviceFingerprint, b.deviceFingerprint)
  }
}
```

- `unit "name" { ... }` → a jest `describe("name", ...)`.
- `require { a, b } from "path"` → `const { a, b } = require('path')` (named), or
  `require m from "path"` → `const m = require('path')` (whole module). Requires are
  collected and de-duplicated across every `unit` in the file.
- `test "name" { ... }` → `test("name", async () => { ... })`. Unlike a suite
  `test`, the `[ids]` bracket is **optional**: `test "name" [feature-a, feature-b] { ... }`
  says which catalog entries (usually features) the test covers, for
  [`ikt coverage`](IKT-COVERAGE-GUIDE.md). Native units (`swift` / `kotlin`) take it too.
  In generated code: the shared Node runtime gets `test("name", ['feature-a', …], …)`
  and an `ids` field on its result row; Python gets `test(…, ids=[…])`, `Result.ids`
  and `<property name="ikt.ids">` in JUnit; jest, XCTest and JUnit (Kotlin) get a
  `// covers: …` comment. A unit test without ids compiles as before.
- `assert.*` maps to Node's built-in `assert` (`strictEqual`, `notStrictEqual`,
  `ok`, `deepStrictEqual`, …) — not the API-suite assertion helper.
  The API-suite helper (`ikt-tools/runtime/node`) has `deepStrictEqual` and
  `notDeepStrictEqual` too, so the same assertion reads the same in either tier.
- **Every bare call in a unit body is awaited** (`r = f(x)` → `r = await f(x);`):
  the function under test may be async, and `await` on a sync result is a no-op,
  so async app code (e.g. adapter-injected utilities) unit-tests naturally.
- Identifiers may contain `$`, so MongoDB-shaped data reads naturally:
  `assert.strictEqual(update.$set.status, "completed")`.

### Shared helpers (`fn`)

```ikt
unit "menu layout" {
  require { buildMenu } from "../../src/menu"

  fn ctx(available) {
    return { item: { id: "card-1" }, available: new Set(available) }
  }

  test "debug is present" {
    assert.ok(buildMenu(ctx(["debug"])).length > 0)
  }
}
```

- `fn name(a, b) { … }` → a plain `function` inside the unit's `describe`,
  emitted before the tests. Calls inside a helper body are **not** awaited (it
  builds values); calls to a helper from a test are, like every bare call.
  A helper whose body awaits — `sleep()`, a client call, or a call to another
  such helper — is emitted `async function`, and every call to it is awaited
  wherever it sits (argument, operand, assignment).
- node output is parsed before it is returned: a module that would not load is
  a compile error (`iktCode: GENERATED_CODE_SYNTAX`, naming the generated line),
  never `errors: []` with unloadable code.
- A helper (or a parameter) may be named `state`, `before` or `after` — those
  are ordinary names in expressions. Any other reserved word (`test`, `if`, …)
  is a compile error naming the line: `Invalid helper name after "fn" 'test':
  it is a reserved word in IKT — rename it`.
- A helper named like a builtin shadows it within that unit — see
  [Built-in Functions](#built-in-functions).
- node (jest / shared-runtime) units only; swift/kotlin units reject `fn`.

### Module mocks (`mock`)

Some units can't reach their subject without replacing a collaborator — a DB
model, a config reader, a clock. `mock` is the in-process counterpart of a
scenario `stub`: it swaps a whole module for a double, for the whole test file.

```ikt
unit "sync idempotency receipts" {
  mock Receipt from "../../../backend/src/models/SyncActionReceipt" {
    findOneAndUpdate                            # → jest.fn()
    updateOne resolves { modifiedCount: 1 }     # → jest.fn().mockResolvedValue(…)
  }
  mock "../../configService" {                  # no binding — replace, don't hold
    get returns 86400000                        # → jest.fn().mockReturnValue(…)
  }
  require service from "../idempotencyService"

  test "a completed receipt is recognised as a replay" {
    Receipt.findOneAndUpdate.mockReturnValue({ lean: mockResolves(storedReceipt) })
    claimed = service.claim(action, "user-1", "device-1")
    assert.strictEqual(claimed.replay, true)
  }
}
```

- `mock <Binding> from "<path>" { … }` replaces the module **and** binds the
  double, so tests can program it (`Binding.fn.mockReturnValue(…)`) and inspect it
  (`Binding.fn.mock.calls[0]`). `mock "<path>" { … }` replaces without binding.
- Members: `name` → `jest.fn()`; `name returns <expr>` → `mockReturnValue`;
  `name resolves <expr>` → `mockResolvedValue`. A member-less `mock "<path>" {}`
  emits a bare `jest.mock('<path>')` (jest's automock).
- The emitted `jest.mock()` calls are placed **before every require**, so ordering
  is correct with or without babel-jest's hoisting.
- `beforeEach(() => jest.clearAllMocks())` is emitted automatically when a file
  declares any mock, so each test sees only its own calls. Implementations set by
  `returns`/`resolves` survive (that's `clearAllMocks`, not `resetAllMocks`).
- Value builders usable in any expression — most usefully as an object-literal
  value, which is how a chained collaborator is faked (`{ lean: mockResolves(doc) }`
  gives a `.lean()` that resolves to `doc`):

| Builder | Emits |
|---------|-------|
| `mockFn()` | `jest.fn()` |
| `mockReturns(v)` | `jest.fn().mockReturnValue(v)` |
| `mockResolves(v)` | `jest.fn().mockResolvedValue(v)` |

Mocks are a last resort, not a default: prefer testing a pure function against
real inputs. Reach for `mock` when the collaborator is I/O the unit tier can't
have (a database, the network, the system clock).

In a unit compiled for **python**, `mock` replaces the named members of the
imported module with recording doubles for the unit's duration and puts them
back afterwards (reset to the declaration before each test); a member-less mock
and `resolves` are refused. See *Mocks in python* in IKT-UNIT-GUIDE.md.

### Hooks, `patch` and `skip` in a unit

```ikt
unit "exports" {
  require helpers from "export_helpers"

  before all  { state.template = helpers.make_project() }   # once
  before each { state.dir = helpers.copy(state.template) }  # every test
  after each  { helpers.remove(state.dir) }                 # every test, pass or fail
  after all   { helpers.remove(state.template) }            # once, whatever happened

  test "a page exports" {
    pdf = helpers.pdf_reader()                 # helper: require_module("pypdf") → skip if absent
    patch(helpers.render, "draw", (x) => "<svg/>")   # undone when this test ends
    assert.ok(helpers.export(state.dir))
  }
  test "not here" { skip("needs a printer") }  # reported SKIPPED, not passed
}
```

| Construct | Meaning |
|---|---|
| `before each { … }` / `after each { … }` | around every test; `after each` runs however the test ended |
| `before all { … }` / `after all { … }` | once for the unit; `after all` always runs |
| `state.x` | the unit's shared object: how a hook hands a value to tests |
| `patch(target, "name", value[, create])` | replace an attribute (python: or dict key) until the end of the test — or of the unit, from `before all`; returns the old value; a missing name is refused unless `create` |
| `skip("reason")` | this test (from `before all`: every test of the unit) is skipped |

A bare `before { … }` / `after { … }` is a compile error inside a unit (in a
`suite` it means once-per-suite; a unit says `each` or `all`). Hooks compile for
python, jest and the node shared runtime; `patch` and `skip` for python and the
node shared runtime (under jest they are compile errors). Python helper modules
get the same functions from `ikt_unit`: `patch`, `on_cleanup`, `skip`,
`require_module`, `require_command`. Full rules: IKT-UNIT-GUIDE.md.

### Logging from a unit

`output.addLog(...)` works in a unit test as in a scenario. There is no harness log
in a unit, so it writes to the runner's console. It is only declared when a unit
uses it, and only if the unit requires nothing called `output`.

### How unit tests compile & run

```
tools/tests-ikt/unit/*.ikt  ──(IKT compiler)──▶  backend/src/__ikt_generated__/*.test.js  ──(jest)──▶  results
```

The generated tree is **fully generated and gitignored** — never edit it. From the
backend:

```bash
npm run tests:unit            # ensure prereqs (installs jest if needed) → compile → jest
npm run tests:unit:generate   # compile only (tests-ikt/unit → backend/src/__ikt_generated__)
npm run ikt:prereqs           # install/repair the IKT toolchain (jest, wiring) on its own
npm run ikt:prereqs:check     # report toolchain status without installing (CI gate)
```

`tests:unit` runs `tools/ikt-prereqs.js` first — a self-healing bootstrap that
checks each IKT dependency (jest, the generator's handlebars, Playwright + its
browser, idb) and installs any missing **required** one, then writes the jest
wiring (`backend/jest.ikt.config.cjs`, which scopes jest to the generated tree,
disables watchman, and loads the backend `.env`). So a fresh checkout needs no
manual `npm install jest` — running the tests bootstraps the toolchain.

### Programmatic API

```javascript
const ikt = require('ikt-tools');
const { code, errors } = ikt.compileUnit(source, {
  // Optional: translate `require ... from` paths for the output location.
  rewriteRequirePath: (p) => translated(p),
});
```

## Cross-File Imports

Import personas and scenarios from other `.ikt` files to reuse declarations across test files.

### Import Persona

```ikt
import persona "app-creator" from "search-persona"

scenario "Use imported persona" {
  given persona "app-creator"
  when { res = client.search.itemsSearch({ q: "test" }) }
  then { assert.ok(res.items.total >= 0) }
}
```

The compiler resolves the file by searching: same directory, parent directory, `scenarios/` subdirectory, `../scenarios/` subdirectory. The `.ikt` extension is added automatically.

### Import Scenario + Run Scenario

```ikt
import scenario "Search persona items by title" from "search-persona"

scenario "Extended search flow" {
  # Inline all clauses from the imported scenario
  run scenario "Search persona items by title"

  # Then add more steps
  when { res = client.search.itemsSearch({ q: "sprint" }) }
  then { assert.ok(res.items.total >= 1) }
}
```

- `import scenario` imports a named scenario and any personas it references
- `run scenario` inlines the target scenario's clauses (not its `after` hook) into the current scenario
- `run scenario` also works with local scenarios defined in the same file
- Circular imports are detected and reported as errors
- Duplicate persona imports are detected and reported as errors

### Programmatic API

```javascript
const ikt = require('ikt-tools');

const result = ikt.compileScenario(source, {
  lang: 'node',
  basePath: '/path/to/source/directory',  // Required for import resolution
});

// Clear cached parsed files between runs
ikt.clearImportCache();
```

## File Layout

A suggested layout for a project's IKT sources (only the generate script cares where they are):

```
tests/
├── ikt/
│   ├── *.ikt               # API suites
│   ├── steps/              # Reusable step definitions
│   ├── scenarios/          # Given/When/Then scenarios
│   ├── ui/                 # @ui scenarios (browser or device)
│   └── unit/               # unit suites
├── helpers/
│   ├── test-framework.js   # module.exports = require('ikt-tools/runtime/node')
│   └── client.js           # the API client the runner puts on ctx.client
├── generated/              # compiler output
├── generate.js             # compile step
└── run.js                  # run step
```

## Debugging and Tracing

### Compile-Time Debug Logging

Pass `debug: true` to see import resolution steps:

```javascript
const result = ikt.compileScenario(source, {
  lang: 'node',
  basePath: '/path/to/source',
  debug: true,  // Logs import resolution to console
});
```

Output shows: file searches, cache hits, persona/scenario merges, circular import detection.

### Runtime Trace (IKT_TRACE)

All generated test code includes trace instrumentation controlled by the `IKT_TRACE` environment variable:

```bash
# Run tests with trace output
IKT_TRACE=1 npm run tests:run

# Run a specific suite with trace
IKT_TRACE=1 npm run tests:run:suite -- search-persona
```

Trace output shows:
- `→ scenario "Name"` / `← scenario "Name"` — scenario entry/exit
- `→ persona "Name"` / `← persona "Name"` — persona seeding
- `→ run scenario "Name"` / `← run scenario "Name"` — inlined scenario execution
- `step "Name"` — step calls
- `given/when/then: ...` — clause execution
- `catch: error message` — suppressed errors in try blocks (normally invisible)

Trace has zero runtime cost when `IKT_TRACE` is not set.

### Debugging Tips

1. **OOM / infinite recursion**: Enable `IKT_TRACE=1` to see the call trace before the crash. Check for circular `run scenario` references.
2. **Import not found**: Use `debug: true` compile option to see which paths are searched.
3. **Wrong persona data**: Trace shows persona seeding entry/exit — check the state keys.
4. **Silent cleanup failures**: Trace reveals catch block errors that are normally suppressed.

## DRY Patterns and Reuse

### Shared Step Definitions

Common steps in `tests-ikt/steps/common.ikt` eliminate boilerplate:

```ikt
# Instead of repeating 15 lines of board/list/card creation:
given "a board with list and card" ("Test Board", "Test List", "Test Card")

# Instead of repeating cleanup:
after { given "the board is cleaned up" () }
```

Available steps:
| Step | State Keys Set |
|------|---------------|
| `"a board exists" (title)` | `state.boardId` |
| `"a list exists on the board" (title)` | `state.listId` |
| `"a card exists on the list" (title)` | `state.cardId` |
| `"a board with list and card" (board, list, card)` | `state.boardId`, `state.listId`, `state.cardId` |
| `"a second card exists on the list" (title)` | `state.card2Id` |
| `"a second list exists on the board" (title)` | `state.list2Id` |
| `"the board is cleaned up" ()` | — |
| `"clean up items" ()` | — (cleans boardId + board2Id) |
| `"an attachment is uploaded to the card" (filename, content)` | `state.attachmentId` |
| `"a card with description" (title, desc)` | `state.cardId` |

### Import for Cross-File Reuse

```ikt
# Reuse personas across files
import persona "app-creator" from "search-persona"

# Chain scenarios for E2E flows
import scenario "Setup step" from "setup-flow"
scenario "Full flow" {
  run scenario "Setup step"
  when { ... additional steps ... }
}
```

### Writing DRY Tests

1. **Use shared steps** for hierarchy creation instead of inline code
2. **Use personas** for complex data hierarchies instead of manual creation
3. **Use `run scenario`** to compose larger flows from smaller scenarios
4. **Use `background`** blocks for shared setup across scenarios in the same file
5. **Use step definition files** (`steps/`) for domain-specific reusable operations

## Test Plans

Test plans are a top-level construct for defining beta testing workflows. They compile to a TestPlan JSON document (for MongoDB) and a shell orchestration script that invokes batch actions.

### Syntax

```ikt
testplan "<name>" {
  cohort "<cohort-name>" {
    provision { email: "<email>", role: "<role>" }
    provision { email: "<email>", role: "<role>", name: "<name>" }
  }

  area "<area-name>" {
    description: "<optional description>"

    testcase "<title>" {
      priority: "<critical|high|medium|low>"
      steps: ["Step 1", "Step 2", "Step 3"]
      expected: "<expected result>"
      scenario: "<ikt-scenario-ref>"
      tags: ["tag1", "tag2"]
    }
  }

  deploy { testflight: "<internal|beta>" }
  teardown { preserveResults: true }
}
```

### Blocks

- **`cohort`** — Groups of testers to provision. Each `provision` block specifies an email and role.
- **`area`** — A testing area containing related test cases. Maps to a list in the test board.
- **`testcase`** — An individual test case. Maps to a card in the test board. Properties:
  - `priority` — `"critical"`, `"high"`, `"medium"` (default), or `"low"`
  - `steps` — Array of step description strings
  - `expected` — Expected outcome string
  - `scenario` — Reference to an IKT scenario file (optional)
  - `tags` — Array of tag strings (optional)
- **`deploy`** — Deployment configuration. `testflight: "internal"` or `testflight: "beta"`.
- **`teardown`** — Teardown configuration. `preserveResults: true` keeps test results after cycle completion.

### Compilation

Test plans compile differently from suites and scenarios:
- **JSON output** — A TestPlan document ready for insertion via the profile's plan endpoint (`admin-testplans-create` by default)
- **Shell script** — An orchestration script that calls batch actions in sequence: create plan → provision testers → provision cycle → deploy → collect → teardown

```javascript
const { compile } = require('ikt-tools');
const source = fs.readFileSync('testplans/release.ikt', 'utf8');
const { code, errors } = compile(source, { lang: 'node' });
// code contains the orchestration shell script with embedded JSON
```

### Profiles (another app's endpoints)

The endpoints, action ids, auth header, batch action names, tester defaults
and deploy lanes are a **profile**. There is a built-in default, so a compile
without one is unchanged; another app passes the keys it differs in, and the
nested maps merge key by key:

```javascript
compile(source, { lang: 'node', testplan: {
  title: 'Example Test Plan',
  apiBase: 'http://localhost:9000',                 // the ${API_BASE:-…} default
  authHeader: 'Authorization',                      // header carrying $API_KEY
  plan:    { path: '/api/plans', actionId: 'plans-create', idField: '.data.id' },
  batch:   { path: '/api/jobs/', actionId: 'jobs-run' },   // + action name
  actions: { provisionTester: 'add-tester', provisionCycle: 'start-cycle',
             collectResults: 'collect', teardownCycle: 'end-cycle', deploy: 'ship' },
  tester:  { email: 'tester@example.local', role: 'qa' },  // provision defaults
  deployLanes: { store: { play: 'play_internal' } },        // deploy { store: "play" }
} })
```

`deployLanes` maps a `deploy { <key>: "<value>" }` to the deploy action's
`lane` (an unknown value takes the key's last lane, as `testflight` falls
back to `beta`). The default profile is exported as
`DEFAULT_PROFILE` from `src/generators/gen-testplan.js`.

### File Location

Test plan `.ikt` files go in `tools/tests-ikt/testplans/`.

## Future Extensions

Potential directions for extending IKT beyond API endpoint and scenario testing.

### Unit Tests

Test individual backend functions/services directly.

```ikt
unit suite "itemService" {
  import itemService from "services/itemService"

  test "creates item with defaults" {
    item = itemService.create({ title: "Test", type: "card" })
    assert.equal(item.status, "alive")
  }
}
```

### Performance Benchmarks

```ikt
bench "item creation throughput" {
  iterations: 100
  setup { ... }
  run { client.items.itemsCreate({ title: "Bench", type: "card", parentId: rootId }) }
}
```

WebSocket tests are built in now: see *WebSockets — `ws.*` and `expect`*.

### Implementation Approach

When ready to implement any of the above:
1. Add new keywords to the tokenizer (`bench`)
2. Add new AST node types in `types.js`
3. Extend the parser with new top-level constructs
4. Create new generator modes or extend existing generators
5. Keep the same `.ikt` file format with different suite type prefixes
