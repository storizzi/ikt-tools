"""IKT python unit runtime — what `compileUnit(src, {lang: 'python'})` modules run on.

The python counterpart of runtime/node.js's shared runtime: generated modules
call `unit(name, fn)` to register, and a host runs them. No pytest, no other
dependency — the standard library only, so a consumer with no test framework
(at least one is, deliberately) can run IKT units as-is.

    python3 ikt_unit.py <generated .py files or directories>   # CLI, exit 1 on failure

    import ikt_unit
    results = ikt_unit.run_modules(paths)                      # from a host runner
    # -> [Result(unit, test, ok, detail, seconds), ...]

The assert API mirrors runtime/node.js's `assert` in snake_case, which is what
gen-python emits for `assert.<method>(...)` in an .ikt source.
"""

import importlib.util
import math
import sys
import time
import traceback
from collections import namedtuple
from pathlib import Path

Result = namedtuple("Result", "unit test ok detail seconds")

_REGISTRY = []   # [(unit name, tags, [(test name, fn)])]


class IktAssertionError(AssertionError):
    pass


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


def unit(name, register, tags=None):
    """Called by generated modules: `register(test)` declares the unit's tests."""
    tests = []
    register(lambda test_name, fn: tests.append((test_name, fn)))
    _REGISTRY.append((name, list(tags or []), tests))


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


def run_modules(paths, pattern=None):
    """Import each generated module, run every registered test, return Results.

    A module that fails to IMPORT is reported as one failed result naming the
    file, rather than aborting the run — the other files' tests still run.
    """
    results = []
    for path in _expand(paths):
        del _REGISTRY[:]
        t0 = time.time()
        try:
            _import_generated(path)
        except BaseException:
            results.append(Result(path.name, "[import]", False,
                                  traceback.format_exc(), time.time() - t0))
            continue
        for unit_name, _tags, tests in list(_REGISTRY):
            for test_name, fn in tests:
                if pattern and pattern not in f"{unit_name}.{test_name}":
                    continue
                t0 = time.time()
                try:
                    fn()
                    results.append(Result(unit_name, test_name, True, "", time.time() - t0))
                except BaseException as e:
                    if isinstance(e, (KeyboardInterrupt, SystemExit)):
                        raise
                    detail = (str(e) if isinstance(e, IktAssertionError)
                              else traceback.format_exc())
                    results.append(Result(unit_name, test_name, False, detail,
                                          time.time() - t0))
    return results


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    results = run_modules(argv)
    for r in results:
        print(f"  {'ok  ' if r.ok else 'FAIL'} {r.unit} › {r.test}")
        if not r.ok:
            print("\n".join("       " + l for l in r.detail.rstrip().splitlines()))
    failed = sum(1 for r in results if not r.ok)
    print(f"\n{len(results) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    # Run as a script this module is `__main__`, but generated modules
    # `from ikt_unit import unit` — a SECOND copy with its own registry, so
    # their tests would register where main() never looks. Go through the
    # importable copy instead.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import ikt_unit
    sys.exit(ikt_unit.main(sys.argv[1:]))
