"""IKT python unit runtime — what `compileUnit(src, {lang: 'python'})` modules run on.

The python counterpart of runtime/node.js's shared runtime: generated modules
call `unit(name, fn)` to register, and a host runs them. No pytest, no other
dependency — the standard library only, so a consumer with no test framework
(at least one is, deliberately) can run IKT units as-is.

    python3 ikt_unit.py [--junit FILE] [-k TEXT] <generated .py files or directories>
                                                               # CLI, exit 1 on failure

    import ikt_unit
    results = ikt_unit.run_modules(paths)                      # from a host runner
    # -> [Result(unit, test, ok, detail, seconds, skipped), ...]
    ikt_unit.write_junit(results, "units.xml")                 # optional JUnit report

The assert API mirrors runtime/node.js's `assert` in snake_case, which is what
gen-python emits for `assert.<method>(...)` in an .ikt source.

Hooks, patching and skipping (also usable from a helper module the .ikt
`require`s, which is where most fixtures live):

    from ikt_unit import patch, on_cleanup, skip, require_module, require_command

    patch(target, "name", value)   # replace an attribute (or a dict key) until the
                                   # end of the current test — or of the unit, when
                                   # called in `before all`; restored even on failure
    on_cleanup(fn)                 # run fn at the same point (LIFO with patches)
    skip("why")                    # this test (or, in `before all`, the whole unit)
                                   # is SKIPPED: reported apart, never as a pass
    require_module("pypdf")        # the module, or skip("needs the python module pypdf")
    require_command("tesseract")   # its path, or skip("needs the command tesseract")

A skipped Result has ok=True (it is not a failure, so a host that predates
skips keeps passing) and skipped=True; detail is the reason. Count it apart.
"""

import contextlib
import importlib
import importlib.util
import json
import math
import shutil
import sys
import time
import traceback
from collections import namedtuple
from collections.abc import MutableMapping
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

# `skipped` is last and defaults to False, so a host that builds or unpacks
# five-field Results keeps working.
_ResultFields = namedtuple("Result", "unit test ok detail seconds skipped", defaults=(False,))


class Result(_ResultFields):
    """One test's outcome. `ids` is the test's [ids] from the .ikt source (what
    it covers, for `ikt coverage`): an attribute, not a seventh field, so a host
    that unpacks six fields keeps working. Empty when the test has none."""
    ids = ()

    def __new__(cls, *args, ids=(), **kwargs):
        r = super().__new__(cls, *args, **kwargs)
        if ids:
            r.ids = tuple(ids)
        return r

_REGISTRY = []   # [_Unit]


class IktAssertionError(AssertionError):
    pass


class IktSkip(Exception):
    """Raised by skip(): the test (or unit) did not run, on purpose.

    An Exception, not a BaseException, so it travels through helper code like
    any other error — but every runner path checks for it before counting a
    failure.
    """

    def __init__(self, reason=None):
        self.reason = str(reason) if reason else "skipped"
        super().__init__(self.reason)


def skip(reason=None):
    """Stop here and report this test as SKIPPED with `reason`.

    In a test, `before each` or a helper they call: that test is skipped. In
    `before all`: every test of the unit is. Raised at import time by a helper
    module: every test of that generated file is reported as one skip.
    """
    raise IktSkip(reason)


def require_module(name, reason=None):
    """Import and return module `name`, or skip: a precondition, not a failure."""
    try:
        return importlib.import_module(name)
    except ImportError as e:
        skip(reason or f"needs the python module {name} ({e})")


def require_command(name, reason=None):
    """The path of command `name` on PATH, or skip."""
    found = shutil.which(name)
    if not found:
        skip(reason or f"needs the command {name} on PATH")
    return found


# --- scopes: what patch() and on_cleanup() undo --------------------------------
#
# The runner opens a scope for each unit (closed after `after all`) and one for
# each test (closed after `after each`). patch()/on_cleanup() register their
# undo in the innermost open scope, so a patch made in `before all` lasts the
# unit and one made in a test or `before each` lasts that test. Undo runs
# last-in first-out, and every undo runs even when an earlier one raises.

_SCOPES = []
_MISSING = object()


def _scope(what):
    if not _SCOPES:
        raise RuntimeError(
            f"{what}() called outside a test or hook — nothing would ever undo it. "
            "Call it from a test, a before/after hook, or a helper they call.")
    return _SCOPES[-1]


@contextlib.contextmanager
def scope():
    """A scope of one's own for patch() and on_cleanup(), for a host running
    its own (non-IKT) Python tests: everything registered inside is undone
    on leaving it, newest first, however the block ended. The first undo
    error is raised after all have run (unless the block itself raised).

        with ikt_unit.scope():
            ikt_unit.patch(mod, "fn", fake)
            run_my_test()
    """
    mine = []
    _SCOPES.append(mine)
    failed = False
    try:
        yield
    except BaseException:
        failed = True
        raise
    finally:
        if mine in _SCOPES:
            _SCOPES.remove(mine)
        errors = _close_scope(mine)
        if errors and not failed:
            raise errors[0]


def on_cleanup(fn):
    """Run `fn()` when the current test (or, from `before all`, the unit) ends."""
    _scope("on_cleanup").append(fn)
    return fn


def _close_scope(scope):
    """Undo a scope's registrations, newest first. Returns the errors raised."""
    errors = []
    while scope:
        undo = scope.pop()
        try:
            undo()
        except BaseException as e:
            if isinstance(e, (KeyboardInterrupt, SystemExit)):
                raise
            errors.append(e)
    return errors


def patch(target, name, value, create=False):
    """Set `target.name` (or `target[name]` for a dict such as os.environ) to
    `value` until the current test ends — or the unit, from `before all`.

    `target` may be an object, a class, a module, or a module NAME
    ("pkg.mod"). Returns the value it replaced, so a fake can call through.
    An attribute that does not exist is refused unless `create=True`: a
    misspelt name would otherwise patch nothing and the test would pass
    against the real code.

    Patch where the name is LOOKED UP. A module that did `from mod import fn`
    holds its own `fn`; patching `mod.fn` does not reach it.
    """
    scope = _scope("patch")
    if isinstance(target, str):
        target = importlib.import_module(target)

    if isinstance(target, MutableMapping):
        old = target[name] if name in target else _MISSING
        if old is _MISSING and not create:
            raise KeyError(f"patch: {name!r} is not in the mapping (pass create=True to add it)")
        target[name] = value

        def undo():
            if old is _MISSING:
                target.pop(name, None)
            else:
                target[name] = old
        scope.append(undo)
        return None if old is _MISSING else old

    if not create and not hasattr(target, name):
        raise AttributeError(f"patch: {_describe(target)} has no attribute {name!r} "
                             "(pass create=True to add one)")
    # Keep the RAW entry when the target owns it: a class's staticmethod or
    # classmethod read back through getattr() is the bare function, and
    # setting that back would change what the class holds.
    try:
        own = vars(target)
        raw = own[name] if name in own else _MISSING
    except TypeError:            # no __dict__ (slots, builtins)
        raw = getattr(target, name, _MISSING)
    before = getattr(target, name, None)
    setattr(target, name, value)

    def undo():
        if raw is _MISSING:      # inherited, or created: drop ours
            try:
                delattr(target, name)
            except AttributeError:
                pass
        else:
            setattr(target, name, raw)
    scope.append(undo)
    return before


def _describe(target):
    if isinstance(target, type(sys)):
        return f"module {target.__name__}"
    if isinstance(target, type):
        return f"class {target.__name__}"
    return f"{type(target).__name__} object"


# --- mock: `mock X from "mod" { member returns v }` in a python unit -------------

class MockFn:
    """A recording stand-in function, with the jest-style names a node source
    already uses (`fn.mock.calls`, `mockReturnValue`, `mockImplementation`).

    Each call is recorded as its list of positional arguments (keyword
    arguments, when there are any, are appended as one dict).
    """

    def __init__(self, returns=None):
        self._declared = returns
        self.mock = _MockState()
        self._reset()

    def _reset(self):
        self._returns = self._declared
        self._impl = None
        del self.mock.calls[:]

    def __call__(self, *args, **kwargs):
        self.mock.calls.append(list(args) + ([kwargs] if kwargs else []))
        if self._impl is not None:
            return self._impl(*args, **kwargs)
        return self._returns

    def mockReturnValue(self, value):
        self._returns = value
        self._impl = None
        return self

    def mockImplementation(self, fn):
        self._impl = fn
        return self

    @property
    def calls(self):
        return self.mock.calls

    def __repr__(self):
        return f"MockFn(calls={len(self.mock.calls)})"


class _MockState:
    def __init__(self):
        self.calls = []


def _install_mock(target, members):
    """Put a unit's declared doubles on `target` (unit scope) — see _Unit."""
    for name, double in members.items():
        if not hasattr(target, name):
            raise AttributeError(f"mock: {_describe(target)} has no attribute {name!r} — "
                                 "a double for something the code never calls proves nothing")
        original = getattr(target, name)
        holders = _bound_elsewhere(target, name, original)
        if holders:
            raise RuntimeError(
                f"mock: {_describe(target)}.{name} is also bound by name in "
                f"{', '.join(holders)} (`from … import {name}`), so the double would not "
                f"reach it there. Patch that module instead: patch(<module>, \"{name}\", …)")
        patch(target, name, double)


def _bound_elsewhere(target, name, original):
    """Modules other than `target` holding `original` under `name`."""
    if not callable(original):
        return []
    out = []
    for key, mod in list(sys.modules.items()):
        if mod is None or mod is target or key.startswith("_ikt_unit_"):
            continue
        try:
            if getattr(mod, name, None) is original:
                out.append(getattr(mod, "__file__", None) or key)
        except Exception:
            continue
    return out


def _fail(msg, fallback):
    raise IktAssertionError(msg or fallback)


def _short(v, limit=200):
    s = repr(v)
    return s if len(s) <= limit else s[:limit] + "…"


class _Assert:
    def fail(self, msg=None):
        _fail(msg, "assert.fail")

    def ok(self, value, msg=None):
        if not value:
            _fail(msg, f"expected a truthy value, got {_short(value)}")

    def equal(self, actual, expected, msg=None):
        if not _eq(actual, expected):
            _fail(msg, f"expected {_short(expected)}, got {_short(actual)}")

    def not_equal(self, actual, expected, msg=None):
        if _eq(actual, expected):
            _fail(msg, f"expected anything but {_short(expected)}")

    # Python's == is already structural for lists/dicts, so the node runtime's
    # strict/deep variants collapse onto it here. Kept as names so a source
    # written against node compiles and means the same thing.
    strict_equal = equal
    deep_equal = equal
    deep_strict_equal = equal
    not_strict_equal = not_equal
    not_deep_strict_equal = not_equal

    def includes(self, haystack, needle, msg=None):
        if needle not in haystack:
            _fail(msg, f"expected {_short(haystack)} to include {_short(needle)}")

    def not_includes(self, haystack, needle, msg=None):
        if needle in haystack:
            _fail(msg, f"expected {_short(haystack)} not to include {_short(needle)}")

    def is_dict(self, value, msg=None):
        if not isinstance(value, dict):
            _fail(msg, f"expected a dict, got {type(value).__name__}")

    is_object = is_dict

    def is_list(self, value, msg=None):
        if not isinstance(value, (list, tuple)):
            _fail(msg, f"expected a list, got {type(value).__name__}")

    is_array = is_list

    def is_string(self, value, msg=None):
        if not isinstance(value, str):
            _fail(msg, f"expected a string, got {type(value).__name__}")

    def is_number(self, value, msg=None):
        if isinstance(value, bool) or not isinstance(value, (int, float)) \
                or (isinstance(value, float) and math.isnan(value)):
            _fail(msg, f"expected a number, got {_short(value)}")

    def is_function(self, value, msg=None):
        if not callable(value):
            _fail(msg, f"expected a function, got {type(value).__name__}")

    def has_key(self, obj, key, msg=None):
        has = key in obj if isinstance(obj, dict) else hasattr(obj, key)
        if not has:
            _fail(msg, f"expected {_short(obj)} to have {key!r}")

    has_property = has_key

    def greater_than(self, a, b, msg=None):
        if not a > b:
            _fail(msg, f"expected {_short(a)} > {_short(b)}")

    def not_empty(self, value, msg=None):
        if value is None or len(value) == 0:
            _fail(msg, "expected a non-empty value")

    def every(self, items, prop, msg=None):
        bad = [x for x in items if not _get(x, prop)]
        if bad:
            _fail(msg, f"{len(bad)} item(s) lack a truthy {prop!r}")

    def some(self, items, prop, msg=None):
        if not any(_get(x, prop) for x in items):
            _fail(msg, f"no item has a truthy {prop!r}")

    # assert.shape / assert.shapeExact - the same rules and the same failure
    # text as runtime/assert-shape.js (gen-python emits these names; the python
    # runtimes used to lack them, so a compiled shape assertion raised
    # AttributeError).
    def shape(self, value, spec, msg=None):
        _check_shape(value, spec, msg, False)

    def shape_exact(self, value, spec, msg=None):
        _check_shape(value, spec, msg, True)


_SHAPE_TYPES = {
    "string": lambda v: isinstance(v, str),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    and not (isinstance(v, float) and math.isnan(v)),
    "boolean": lambda v: isinstance(v, bool),
    "object": lambda v: isinstance(v, dict),
    "array": lambda v: isinstance(v, (list, tuple)),
    "null": lambda v: v is None,
    "function": callable,
    "any": lambda v: True,
}


def _shape_type_name(v):
    if v is None:
        return "null"
    for name in ("boolean", "number", "string", "array", "object", "function"):
        if _SHAPE_TYPES[name](v):
            return name
    return type(v).__name__


def _is_type_spec(s):
    return all(t.strip() in _SHAPE_TYPES for t in str(s).rstrip("?").split("|"))


def _shape_walk(value, spec, path, exact, out):
    if isinstance(spec, dict):
        if not isinstance(value, dict):
            out["wrong"].append((path, "object", _shape_type_name(value), value))
            return
        _shape_compare(value, spec, path, exact, out)
        return
    if isinstance(spec, (list, tuple)):
        if not isinstance(value, (list, tuple)):
            out["wrong"].append((path, "array", _shape_type_name(value), value))
            return
        if spec:
            for i, item in enumerate(value):
                _shape_walk(item, spec[0], f"{path}[{i}]", exact, out)
        return
    if isinstance(spec, str) and _is_type_spec(spec):
        optional = spec.endswith("?")
        alts = [t.strip() for t in spec.rstrip("?").split("|")]
        if optional and value is None:
            return
        if any(_SHAPE_TYPES[t](value) for t in alts):
            return
        out["wrong"].append((path, "|".join(alts) + ("?" if optional else ""), _shape_type_name(value), value))
        return
    if not _eq(value, spec) or isinstance(value, bool) != isinstance(spec, bool):
        out["wrong"].append((path, "= " + json.dumps(spec), _shape_type_name(value), value))


def _shape_compare(value, spec, prefix, exact, out):
    for key, sub in spec.items():
        path = f"{prefix}.{key}" if prefix else key
        optional = isinstance(sub, str) and sub.endswith("?")
        if key not in value:
            if not optional:
                expected = sub if isinstance(sub, str) else ("array" if isinstance(sub, (list, tuple)) else "object")
                out["missing"].append((path, expected))
            continue
        _shape_walk(value[key], sub, path, exact, out)
    if exact:
        for key in value:
            if key not in spec:
                path = f"{prefix}.{key}" if prefix else key
                out["unexpected"].append((path, _shape_type_name(value[key])))


def _shape_json(v):
    # The value as node's diagnostic shows it (JSON), so both read the same.
    try:
        return json.dumps(v, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return _short(v)


def _check_shape(value, spec, msg, exact):
    label = "assert.shapeExact" if exact else "assert.shape"
    if not isinstance(spec, dict):
        _fail(msg, f"{label}: the expected shape must be an object literal, got {_shape_type_name(spec)}")
    if not isinstance(value, dict):
        _fail(msg, f"{label}: expected an object to match the shape, got {_shape_type_name(value)} {_shape_json(value)}")
    out = {"missing": [], "wrong": [], "unexpected": []}
    _shape_compare(value, spec, "", exact, out)
    if not (out["missing"] or out["wrong"] or out["unexpected"]):
        return
    counts = [f"{len(out[k])} {word}" for k, word in
              (("missing", "missing"), ("wrong", "wrong type"), ("unexpected", "unexpected")) if out[k]]
    lines = [f"Shape mismatch ({', '.join(counts)}):"]
    lines += [f'  missing:    "{p}" (expected {e})' for p, e in out["missing"]]
    lines += [f'  wrong type: "{p}" — expected {e}, got {g} ({_shape_json(v)})' for p, e, g, v in out["wrong"]]
    lines += [f'  unexpected: "{p}" ({g}) — not in the expected shape' for p, g in out["unexpected"]]
    text = "\n".join(lines)
    _fail(f"{msg}\n{text}" if msg else text, text)


def _eq(a, b):
    """Structural equality as an .ikt author means it.

    IKT has one sequence literal, `[...]`, which gen-python emits as a list —
    so a function returning a TUPLE could never equal any expected value the
    source can write (("A", "B") != ["A", "B"] in Python). Tuples and lists
    therefore compare element-wise, recursively, as arrays do in JS.
    1 == 1.0 as in JS; True == 1 is NOT equal, because an .ikt source comparing
    a flag to a count is almost always a mistake.
    """
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(_eq(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_eq(a[k], b[k]) for k in a)
    return a == b


def _get(x, prop):
    return x.get(prop) if isinstance(x, dict) else getattr(x, prop, None)


assert_ = _Assert()


def as_error(value):
    """`throw <expr>` — raise it if it is an exception, else wrap it."""
    if isinstance(value, BaseException):
        return value
    return IktAssertionError(str(value))


def load_file(generated_file, rel_path):
    """Import a module by FILE path, relative to the generated module.

    The module's own directory goes on sys.path first, so its sibling imports
    resolve as they would when it runs for real. Cached on the resolved path,
    so two generated files loading one module share it.
    """
    path = (Path(generated_file).resolve().parent / rel_path).resolve()
    if not path.is_file():
        raise ImportError(f"ikt_unit.load_file: no such file {path} "
                          f"(required as {rel_path!r} from {generated_file})")
    key = f"_ikt_file_{abs(hash(str(path)))}"
    if key in sys.modules:
        return sys.modules[key]
    if str(path.parent) not in sys.path:
        sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location(key, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[key] = mod
    try:
        spec.loader.exec_module(mod)
    except BaseException:
        del sys.modules[key]
        raise
    return mod


class _Unit:
    """One registered unit: its tests, hooks and declared mocks.

    Passed to the generated `_unit_N(test)` as `test`: calling it adds a test
    (the only thing modules generated before hooks existed do), and its
    methods add the rest.
    """

    def __init__(self, name, tags):
        self.name = name
        self.tags = list(tags or [])
        self.tests = []
        self.before_all_hooks, self.after_all_hooks = [], []
        self.before_each_hooks, self.after_each_hooks = [], []
        self.mocks = []          # [(target, {name: MockFn})]
        self.ids = {}            # {fn: (ids…)} — a test's [ids], when it has any

    def __call__(self, test_name, fn, ids=None):
        self.tests.append((test_name, fn))
        if ids:
            self.ids[fn] = tuple(ids)

    def before_all(self, fn):
        self.before_all_hooks.append(fn)

    def after_all(self, fn):
        self.after_all_hooks.append(fn)

    def before_each(self, fn):
        self.before_each_hooks.append(fn)

    def after_each(self, fn):
        self.after_each_hooks.append(fn)

    def mock(self, target, members):
        self.mocks.append((target, members))


def unit(name, register, tags=None):
    """Called by generated modules: `register(test)` declares the unit's tests."""
    u = _Unit(name, tags)
    register(u)
    _REGISTRY.append(u)


def _import_generated(path):
    path = Path(path).resolve()
    key = f"_ikt_unit_{abs(hash(str(path)))}"
    spec = importlib.util.spec_from_file_location(key, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)


def _expand(paths):
    out = []
    for p in map(Path, paths):
        if p.is_dir():
            out.extend(sorted(p.rglob("*.py")))
        else:
            out.append(p)
    return out


def _detail(e):
    return str(e) if isinstance(e, IktAssertionError) else traceback.format_exc()


def _interrupt(e):
    return isinstance(e, (KeyboardInterrupt, SystemExit))


def _run_test(u, test_name, fn):
    """One test inside its own scope: before each → body → after each → undo.

    Returns (ok, skipped, detail). The after-each hooks and the scope's undo
    run however the body ended. The first failure is the one reported; later
    ones (a teardown failing after the test failed) are appended to it.
    """
    scope = []
    _SCOPES.append(scope)
    failures, skipped = [], None
    try:
        try:
            for hook in u.before_each_hooks:
                hook()
            fn()
        except IktSkip as e:
            skipped = e.reason
        except BaseException as e:
            if _interrupt(e):
                raise
            failures.append(_detail(e))
        finally:
            for hook in u.after_each_hooks:
                try:
                    hook()
                except IktSkip:
                    pass        # nothing left to skip
                except BaseException as e:
                    if _interrupt(e):
                        raise
                    failures.append("after each: " + _detail(e))
    finally:
        _SCOPES.pop()
        for e in _close_scope(scope):
            failures.append(f"undoing a patch/cleanup: {type(e).__name__}: {e}")
    if failures:
        return False, False, "\n".join(failures)
    if skipped is not None:
        return True, True, skipped
    return True, False, ""


def _run_unit(u, pattern, results):
    tests = [(n, fn) for n, fn in u.tests
             if not pattern or pattern in f"{u.name}.{n}"]
    if not tests:
        return
    scope = []
    _SCOPES.append(scope)
    setup_skip = setup_fail = None
    try:
        t0 = time.time()
        try:
            for target, members in u.mocks:
                _install_mock(target, members)
            for hook in u.before_all_hooks:
                hook()
        except IktSkip as e:
            setup_skip = e.reason
        except BaseException as e:
            if _interrupt(e):
                raise
            setup_fail = "before all: " + _detail(e)
        setup_seconds = time.time() - t0

        for test_name, fn in tests:
            ids = u.ids.get(fn, ())
            if setup_skip is not None:
                results.append(Result(u.name, test_name, True, setup_skip, 0.0, True, ids=ids))
                continue
            if setup_fail is not None:
                results.append(Result(u.name, test_name, False, setup_fail, setup_seconds, ids=ids))
                continue
            for _target, members in u.mocks:
                for double in members.values():
                    double._reset()
            t0 = time.time()
            ok, skipped, detail = _run_test(u, test_name, fn)
            results.append(Result(u.name, test_name, ok, detail, time.time() - t0, skipped, ids=ids))
    finally:
        teardown = []
        t0 = time.time()
        for hook in u.after_all_hooks:
            try:
                hook()
            except IktSkip:
                pass
            except BaseException as e:
                if _interrupt(e):
                    raise
                teardown.append("after all: " + _detail(e))
        _SCOPES.pop()
        for e in _close_scope(scope):
            teardown.append(f"undoing a patch/cleanup: {type(e).__name__}: {e}")
        if teardown:
            results.append(Result(u.name, "[after all]", False, "\n".join(teardown),
                                  time.time() - t0))


def run_modules(paths, pattern=None):
    """Import each generated module, run every registered test, return Results.

    A module that fails to IMPORT is reported as one failed result naming the
    file, rather than aborting the run — the other files' tests still run. One
    whose import calls skip() (a helper module checking a precondition) is
    reported as one skipped result.
    """
    results = []
    for path in _expand(paths):
        del _REGISTRY[:]
        t0 = time.time()
        try:
            _import_generated(path)
        except IktSkip as e:
            results.append(Result(path.name, "[import]", True, e.reason, time.time() - t0, True))
            continue
        except BaseException:
            results.append(Result(path.name, "[import]", False,
                                  traceback.format_exc(), time.time() - t0))
            continue
        for u in list(_REGISTRY):
            _run_unit(u, pattern, results)
    return results


def counts(results):
    """(passed, failed, skipped)."""
    skipped = sum(1 for r in results if r.skipped)
    failed = sum(1 for r in results if not r.ok)
    return len(results) - failed - skipped, failed, skipped


def write_junit(results, path, name="ikt-unit"):
    """Write `results` as JUnit XML: one <testsuite> per unit, a skipped test
    as <skipped message="reason"/>, a failure as <failure message=…>detail</failure>.
    A test with [ids] carries them as <property name="ikt.ids" value="a,b"/>
    (what `ikt coverage --results` reads)."""
    by_unit = {}
    for r in results:
        by_unit.setdefault(r.unit, []).append(r)
    passed, failed, skipped = counts(results)
    total = sum(r.seconds for r in results)
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           f'<testsuites name={quoteattr(name)} tests="{len(results)}" failures="{failed}" '
           f'errors="0" skipped="{skipped}" time="{total:.3f}">']
    for unit_name, rs in by_unit.items():
        _p, f, s = counts(rs)
        out.append(f'  <testsuite name={quoteattr(unit_name)} tests="{len(rs)}" failures="{f}" '
                   f'errors="0" skipped="{s}" time="{sum(r.seconds for r in rs):.3f}">')
        for r in rs:
            head = (f'    <testcase classname={quoteattr(unit_name)} name={quoteattr(r.test)} '
                    f'time="{r.seconds:.3f}"')
            props = (f'<properties><property name="ikt.ids" value={quoteattr(",".join(r.ids))}/></properties>'
                     if getattr(r, "ids", ()) else '')
            if r.skipped:
                out.append(f'{head}>{props}<skipped message={quoteattr(r.detail)}/></testcase>')
            elif not r.ok:
                first = (r.detail.strip().splitlines() or ["failed"])[-1]
                out.append(f'{head}>{props}<failure message={quoteattr(first)}>{escape(r.detail)}</failure></testcase>')
            elif props:
                out.append(f'{head}>{props}</testcase>')
            else:
                out.append(f'{head}/>')
        out.append('  </testsuite>')
    out.append('</testsuites>')
    Path(path).write_text("\n".join(out) + "\n", encoding="utf-8")


def main(argv):
    junit = pattern = None
    paths = []
    args = list(argv)
    while args:
        a = args.pop(0)
        if a == "--junit" and args:
            junit = args.pop(0)
        elif a == "-k" and args:
            pattern = args.pop(0)
        else:
            paths.append(a)
    if not paths:
        print(__doc__)
        return 2
    results = run_modules(paths, pattern)
    for r in results:
        mark = "skip" if r.skipped else ("ok  " if r.ok else "FAIL")
        print(f"  {mark} {r.unit} › {r.test}" + (f" — {r.detail}" if r.skipped else ""))
        if not r.ok:
            print("\n".join("       " + l for l in r.detail.rstrip().splitlines()))
    passed, failed, skipped = counts(results)
    print(f"\n{passed} passed, {failed} failed" + (f", {skipped} skipped" if skipped else ""))
    if junit:
        write_junit(results, junit)
    return 1 if failed else 0


if __name__ == "__main__":
    # Run as a script this module is `__main__`, but generated modules
    # `from ikt_unit import unit` — a SECOND copy with its own registry, so
    # their tests would register where main() never looks. Go through the
    # importable copy instead.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import ikt_unit
    sys.exit(ikt_unit.main(sys.argv[1:]))
