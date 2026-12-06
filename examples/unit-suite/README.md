# Node unit tests with IKT

Tests for two small modules in [`src/`](src), written in [`ikt/`](ikt) and compiled to
JavaScript that runs on IKT's own runner (`runtime: 'shared'`, so jest isn't needed).

```bash
node generate.js     # ikt/*.ikt -> generated/*.test.js
node run.js          # runs them
```

| File | Shows |
|---|---|
| [`ikt/cart.ikt`](ikt/cart.ikt) | The basics: `require` your code, call it, `assert.equal`, and `assert.throws` for an error you expect |
| [`ikt/basket.ikt`](ikt/basket.ikt) | `before each` (a fresh basket for every test, handed over in `state`) and `patch()`, which replaces the catalogue's `priceOf` for one test and puts it back afterwards |

`require` paths are relative to the `.ikt` file. To get a jest test file instead, leave
`runtime: 'shared'` out of `generate.js` (note that `patch()` and `skip()` are only
available on IKT's own runner).

The [Python example](../python-unit) shows the same techniques plus mocks and `skip()`.
