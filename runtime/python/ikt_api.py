"""IKT python API-suite runtime — what `compile(src, {lang: 'python'})` suites run on.

The python counterpart of runtime/node.js for `suite` files (ikt_unit.py is the
one for `unit` files). gen-python emits a module that does

    sys.path.insert(0, <generated file>/../..)
    from helpers.test_framework import suite, assert_ as a
    def _run(ctx, test, before, after, assert_): ...
    suite(name, ACTIONS, VERSIONS, _run)

so a consumer's `helpers/test_framework.py` is a re-export of this module (as
each node consumer's helpers/test-framework.js re-exports runtime/node.js):

    sys.path.insert(0, "<ikt>/runtime/python")
    from ikt_api import *  # noqa

Semantics follow runtime/node.js's `run`: before hooks run once per suite, in
order, and a failing one skips that suite's tests; every after hook runs
whatever happened. The context is the host's: `run_modules(paths, context)`
takes a `context(suite_name)` context manager yielding the ctx dict, so a host
can give each suite a fresh server (one consumer does) and is sure to tear it down.

A JSON response reaches the suite as `Obj`, a dict whose keys also read as
attributes, because gen-python compiles `res.ok` to attribute access.
`JsonClient` is a standard-library HTTP client returning such values and
raising `HttpError` (with `.status` and `.body`) for a 4xx/5xx, which is what
`assert.statusError(err, 404)` inspects. Standard library only.
"""

import contextlib
import json
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ikt_unit  # noqa: E402
from ikt_unit import IktAssertionError, Result, _Assert, _expand, _fail, _import_generated  # noqa: E402,F401
import ikt_ws  # noqa: E402
from ikt_ws import ws  # noqa: E402  - the client behind `ws.*` / `expect` when ctx has none

_REGISTRY = []   # [(suite name, actions, versions, run)]


class _ApiAssert(_Assert):
    def status_error(self, err, status, msg=None):
        got = getattr(err, "status", None)
        if got is None:
            _fail(msg, f"expected an error with a status, got {err!r}")
        if got != status:
            _fail(msg, f"expected status {status}, got {got}")


assert_ = _ApiAssert()


class Obj(dict):
    """A dict whose keys read as attributes too; a missing one reads as None,
    as a missing property does in the node runtime. A key named like a dict
    method (`items`, `values`, `keys`, …) can't read as an attribute - the
    method wins - so the python generator writes those members as `x["items"]`."""

    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError:
            return None

    def __setattr__(self, name, value):
        self[name] = value


class Arr(list):
    """A JSON array with the array methods a suite writes as in node:
    `rows.map(r => r.id)`, `filter`, `find` (None when nothing matches),
    `some`, `every`, `includes`, `indexOf`, `join`. Still a list: len(),
    indexing, `in` and iteration are unchanged."""

    def map(self, fn):
        return Arr(fn(v) for v in self)

    def filter(self, fn):
        return Arr(v for v in self if fn(v))

    def find(self, fn):
        return next((v for v in self if fn(v)), None)

    def some(self, fn):
        return any(fn(v) for v in self)

    def every(self, fn):
        return all(fn(v) for v in self)

    def includes(self, value):
        return value in self

    def indexOf(self, value):
        return self.index(value) if value in self else -1

    def join(self, sep=","):
        return sep.join(str(v) for v in self)


def wrap(value):
    """Turn decoded JSON into Obj and Arr all the way down."""
    if isinstance(value, dict):
        return Obj({k: wrap(v) for k, v in value.items()})
    if isinstance(value, list):
        return Arr(wrap(v) for v in value)
    return value


ikt_ws._value = wrap   # a WebSocket message reads like a JSON response


class HttpError(Exception):
    def __init__(self, method, path, status, body):
        self.status, self.body = status, body
        detail = body.get("error") if isinstance(body, dict) else str(body)[:200]
        super().__init__(f"{method} {path} -> {status}: {detail}")


class JsonClient:
    """get/post/put/patch/delete and the generic http(method, path, body).
    A JSON body comes back as Obj; anything else as text."""

    def __init__(self, base_url, headers=None, timeout=60):
        self.base = base_url.rstrip("/")
        self.headers = dict(headers or {})
        self.timeout = timeout

    def http(self, method, path, body=None):
        data = None
        headers = dict(self.headers)
        if body is not None and method.upper() not in ("GET", "HEAD"):
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, method=method.upper(),
                                     headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return self._decode(r.read(), r.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as e:
            raise HttpError(method.upper(), path, e.code,
                            self._decode(e.read(), e.headers.get("Content-Type", "")))

    @staticmethod
    def _decode(raw, ctype):
        text = raw.decode("utf-8", "replace")
        if "json" in ctype or text[:1] in ("{", "["):
            try:
                return wrap(json.loads(text))
            except ValueError:
                pass
        return text

    def get(self, path):
        return self.http("GET", path)

    def post(self, path, body=None):
        return self.http("POST", path, {} if body is None else body)

    def put(self, path, body=None):
        return self.http("PUT", path, {} if body is None else body)

    def patch(self, path, body=None):
        return self.http("PATCH", path, {} if body is None else body)

    def delete(self, path, body=None):
        return self.http("DELETE", path, body)


def suite(name, actions, versions, run):
    """Called by generated modules."""
    _REGISTRY.append((name, list(actions or []), dict(versions or {}), run))


def _register(run, ctx):
    tests, befores, afters = [], [], []
    run(ctx, lambda name, ids, fn=None: tests.append(
            (name, ids if fn else [], fn or ids)),
        befores.append, afters.append, assert_)
    return tests, befores, afters


@contextlib.contextmanager
def _plain(_name):
    yield {}


def _detail(e):
    return str(e) if isinstance(e, (IktAssertionError, HttpError)) else traceback.format_exc()


def run_modules(paths, context=None, pattern=None):
    """Import each generated suite module and run its suites, each inside
    `context(suite_name)` (default: an empty ctx). Returns ikt_unit.Result
    values with `unit` = the suite's name; a failed before hook is a
    `(before)` result and its suite's tests are not run. A module that fails
    to import is one failed `[import]` result; the others still run."""
    context = context or _plain
    results = []
    for path in _expand(paths):
        del _REGISTRY[:]
        t0 = time.time()
        try:
            _import_generated(path)
        except BaseException:
            results.append(Result(path.name, "[import]", False, traceback.format_exc(),
                                  time.time() - t0))
            continue
        for name, _actions, _versions, run in list(_REGISTRY):
            t0 = time.time()
            try:
                with context(name) as given:
                    # ctx.x reads compile to ctx["x"], but ctx.f() calls to
                    # attribute access: the ctx must be both.
                    ctx = given if isinstance(given, Obj) else Obj(given or {})
                    tests, befores, afters = _register(run, ctx)
                    tests = [t for t in tests if not pattern or pattern in f"{name}.{t[0]}"]
                    if not tests:
                        continue
                    failed_before = None
                    for b in befores:
                        try:
                            b(ctx)
                        except Exception as e:
                            failed_before = e
                            results.append(Result(name, "(before)", False, _detail(e),
                                                  time.time() - t0))
                            break
                    if failed_before is None:
                        for test_name, ids, fn in tests:
                            t1 = time.time()
                            try:
                                fn(ctx, assert_)
                                results.append(Result(name, test_name, True, "", time.time() - t1,
                                                      ids=ids or ()))
                            except Exception as e:
                                results.append(Result(name, test_name, False, _detail(e),
                                                      time.time() - t1, ids=ids or ()))
                    for a in afters:
                        try:
                            a(ctx)
                        except Exception as e:
                            results.append(Result(name, "(after)", False, _detail(e), 0))
            except Exception:
                results.append(Result(name, "[context]", False, traceback.format_exc(),
                                      time.time() - t0))
    return results


def main(argv):
    if not argv:
        print("usage: ikt_api.py <generated suite .py files or directories>", file=sys.stderr)
        return 2
    results = run_modules(argv)
    for r in results:
        print(f"  {'ok  ' if r.ok else 'FAIL'} {r.unit} › {r.test}")
        if not r.ok:
            print("       " + r.detail.replace("\n", "\n       "))
    failed = sum(not r.ok for r in results)
    print(f"\n{len(results) - failed} passed, {failed} failed")
    return 1 if failed else 0


__all__ = ["suite", "assert_", "Obj", "wrap", "HttpError", "JsonClient", "run_modules",
           "Result", "IktAssertionError", "ws"]

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
