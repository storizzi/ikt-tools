# Examples

Each folder is a complete, small project: some code, its tests written in IKT, a script that
compiles them and a script that runs them. `npm test` runs every one, so they always work.

| Folder | What it shows | Language the tests compile to |
|---|---|---|
| [`unit-suite/`](unit-suite) | Testing your own functions: plain tests, `assert.throws`, then setup hooks and `patch()` | Node (IKT's own runner, no jest) |
| [`python-unit/`](python-unit) | The same for Python code: hooks, `patch()`, mocks, `skip()` and fixtures written in plain Python | Python (IKT's own runner, no pytest) |
| [`api-suite/`](api-suite) | Testing a running web service through its API | Node |
| [`todo-app/`](todo-app) | **The tour:** one to-do app tested every way IKT can: its rules as functions, its API, its user stories, its web page. It also checks that every IKT feature it lists works | Node, Python, Bash, Swift, Kotlin |

Start with whichever matches the language of the code you want to test, or with `todo-app/` to see everything on one app. In each folder:

```bash
node generate.js     # ikt/*.ikt  ->  generated/   (the compiled tests, plain code you can read)
node run.js          # run what was generated
```

## The idea in one picture

```
ikt/invoice.ikt   --generate.js-->   generated/invoice.py   --run.js-->   ok / FAIL / skip
 (you write this)                    (IKT writes this;                    (IKT's runner, or
                                      read it to see exactly              your own)
                                      what a test does)
```

You write the test once in IKT. The compiler turns it into ordinary test code in the language
you ask for. Open the file in `generated/` next to its `.ikt` source to see how each line
translates: that is the quickest way to understand what IKT does.
