"""Test fixtures for the Python units, in plain Python.

The ikt_unit functions used here attach to whichever test is running, so a
fixture made in a test is cleaned up when THAT test ends, pass or fail:

  on_cleanup(fn)        run fn when the current test (or unit, from before all) ends
  skip(reason)          report the current test as skipped
  require_module(name)  the module, or skip "needs the python module <name>"
  require_command(name) its path on PATH, or skip "needs the command <name> on PATH"
"""
import json
import os
import shutil
import tempfile

from ikt_unit import on_cleanup, require_command, require_module, skip


def export_folder():
    """An empty folder, removed again when the current test ends."""
    folder = tempfile.mkdtemp(prefix="todo-export-")
    on_cleanup(lambda: shutil.rmtree(folder, ignore_errors=True))
    return folder


def exists(path):
    return os.path.exists(path)


def write_todos(todos, folder):
    """Save todos as todos.json in folder; returns the file's path."""
    path = os.path.join(folder, "todos.json")
    with open(path, "w") as f:
        json.dump(todos, f)
    return path


def git_path():
    """git's path, or skip the test (require_command)."""
    return require_command("git")


def yaml_module():
    """The PyYAML module, or skip the test (require_module). PyYAML is not in
    the standard library, so on a bare Python this test is reported skipped."""
    return require_module("yaml")


def needs_reminders_service():
    skip("reminders need the TODO_REMINDERS service; set TODO_REMINDERS=1 to run")
