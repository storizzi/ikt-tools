# API tests with IKT

Tests for a tiny to-do web service ([`server.js`](server.js)), written in
[`ikt/todos.ikt`](ikt/todos.ikt). `run.js` starts the server, runs the tests against it and
stops it.

```bash
node generate.js
node run.js
```

An API test needs to know what the service offers and how to call it, so this kind of project
has three extra pieces:

| File | What it is |
|---|---|
| [`actions.js`](actions.js) | The **action catalog**: one line per endpoint (method, path, parameters). Each test names the actions it covers in `[...]`, and a name that isn't in the catalog is a compile error |
| [`helpers/client.js`](helpers/client.js) | The **client** the tests call, `client.todos.todosCreate(...)`, built from the catalog with `fetch` (about twenty lines). It throws an error carrying `.status` when a request fails, which `assert.statusError` checks |
| [`helpers/test-framework.js`](helpers/test-framework.js) | One line that re-exports IKT's runner, which the generated tests load |

A suite's `before { … }` runs once, before its first test, and `state` carries values (here the
new to-do's id) from it into the tests.
