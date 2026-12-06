# Python unit tests with IKT

Tests for [`src/invoice.py`](src/invoice.py), a tiny invoicing module, written in
[`ikt/invoice.ikt`](ikt/invoice.ikt) and compiled to Python. They run on IKT's own runner
(`runtime/python/ikt_unit.py`, standard library only: no pytest needed).

```bash
node generate.js     # ikt/invoice.ikt -> generated/invoice.py
node run.js          # runs it; the same as:
                     # PYTHONPATH=src:helpers python3 <ikt>/runtime/python/ikt_unit.py generated/
```

```console
  ok   invoice totals › adds up price times quantity
  ...
  skip printing › an invoice goes to the printer — set INVOICE_PRINTER to test printing

9 passed, 0 failed, 1 skipped
```

## What is in it

| File | Role |
|---|---|
| `src/invoice.py` | The code being tested |
| `src/rates.py` | An "outside service" the tests must never call: it raises if they do |
| `helpers/invoice_helpers.py` | Test fixtures in plain Python (a temporary folder, a printer check) |
| `ikt/invoice.ikt` | The tests, in five units, one per technique |
| `generate.js`, `run.js` | Compile, then run |

## The five techniques, in the order the file uses them

1. **A plain test.** `require invoice from "invoice"` is `import invoice`. Call the code and
   assert on the answer.
2. **`patch(target, "name", value)`** replaces something for **one test only**:
   `patch(rates, "fetch_rate", (currency) => 1.25)` makes the rate service answer 1.25. When the
   test ends, pass or fail, the real `fetch_rate` is back, which the next test checks. It also
   works on a dictionary such as `os.environ` (pass `true` as a fourth argument to add a key that
   isn't there).
3. **Hooks.** `before each { … }` runs before every test of the unit, `after each` after every
   one, `before all` / `after all` once. A hook hands values to the tests through `state`:
   `state.folder = …` in the hook, `state.folder` in the test.
4. **`mock`** turns named functions into recording stand-ins for the whole unit:
   `fetch_rate returns 2`, then `rates.fetch_rate.mock.calls` lists each call's arguments. The
   record is cleared before each test.
5. **`skip("why")`** reports a test as skipped, not passed, when it can't run here. The helper
   calls it when `INVOICE_PRINTER` isn't set. Set it to see the test run:
   `INVOICE_PRINTER=office node run.js`.

The helper module uses `on_cleanup` and `skip` from `ikt_unit`. They attach to whichever test is
running, so `temp_folder()` removes its folder when *that* test ends, whatever happened in it.

The full rules (what is refused, where a patch is undone, how skips are reported) are in the
[unit guide](../../docs/IKT-UNIT-GUIDE.md).
