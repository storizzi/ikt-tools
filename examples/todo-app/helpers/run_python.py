"""Runs generated Python tests and prints their results as JSON (for run.js).

    python3 helpers/run_python.py units  generated/python/units
    python3 helpers/run_python.py api    generated/python/api generated/python/scenarios

`units` runs on ikt_unit (IKT's Python unit runner). `api` runs on ikt_api
with a context that gives every suite a client for the server at $TODO_API_URL.
The IKT runtime folder comes in on PYTHONPATH (run.js sets it).
"""
import contextlib
import json
import os
import sys

import ikt_api
import ikt_unit
from todo_client import create_client

HERE = os.path.dirname(os.path.abspath(__file__))


@contextlib.contextmanager
def context(_suite_name):
    yield {"client": create_client(os.environ["TODO_API_URL"], os.path.join(HERE, "..", "actions.json"))}


def main(kind, paths):
    if kind == "units":
        results = ikt_unit.run_modules(paths)
    else:
        results = ikt_api.run_modules(paths, context)
    out = []
    for r in results:
        skipped = getattr(r, "skipped", False)
        status = "skip" if skipped else ("pass" if r.ok else "fail")
        row = {"suite": r.unit, "name": r.test, "status": status, "reason": r.detail if status != "pass" else ""}
        if getattr(r, "ids", ()):
            row["ids"] = list(r.ids)     # the test's [ids] (what ikt coverage matches on)
        out.append(row)
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
