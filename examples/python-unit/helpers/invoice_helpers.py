"""Test fixtures, in plain Python. The ikt_unit functions here (on_cleanup,
skip) attach to whichever test is running, so a fixture cleans up after
the test that made it, whatever happened in it."""
import shutil
import tempfile

from ikt_unit import on_cleanup, skip


def temp_folder():
    """An empty folder, removed again when the current test ends."""
    folder = tempfile.mkdtemp(prefix="invoice-")
    on_cleanup(lambda: shutil.rmtree(folder, ignore_errors=True))
    return folder


def printer(env):
    """The printer named by INVOICE_PRINTER, or skip the test."""
    name = env.get("INVOICE_PRINTER")
    if not name:
        skip("set INVOICE_PRINTER to test printing")
    return name
