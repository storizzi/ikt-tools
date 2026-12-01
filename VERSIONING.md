# Versioning and releases

`ikt-tools` follows [Semantic Versioning](https://semver.org/). Every release is a git tag
`v<major>.<minor>.<patch>` that matches `version` in `package.json`, and every release has an
entry in [CHANGELOG.md](CHANGELOG.md).

Check which version you have:

```bash
npx ikt --version
node -p "require('ikt-tools').version"
```

## What counts as a breaking change

IKT is a compiler, so a version is a promise about two things: the **`.ikt` language** your sources
are written in, and the **generated code** your test runners execute.

| Change | Before 1.0 | From 1.0 |
|---|---|---|
| A valid `.ikt` source stops compiling, or means something different | minor | **major** |
| A runtime export (`runtime/*`, `tools/*`) is removed or changes its contract | minor | **major** |
| Generated output changes shape (different requires, helper names, hook signatures) | minor | **major** |
| Generated output changes in a way that is behaviour-preserving (added parentheses or awaits, formatting) | patch or minor | minor |
| A new language construct, builtin, assert, runtime module or compile option | minor | minor |
| Something that silently compiled wrong now compiles right, or is now a compile error | patch | patch |
| Docs, tests, internal refactors with byte-identical output | patch | patch |

While the version is `0.x`, **minor versions may break**, as semver allows. Pin a minor range
(`~0.3.0`), not a caret range on `0.x` alone, and read the changelog before you move.

A compile that used to succeed silently on wrong input and now refuses it is treated as a **fix**,
not a break: that output was already incorrect. The changelog lists these under "Compile errors
(new)" so you can find them before upgrading.

### If you commit generated output

Regenerate it whenever you upgrade, and review the diff. The changelog marks every entry that
changes generated output with **Generated output**. If regenerating an unchanged `.ikt` source
gives byte-identical output, the upgrade cannot have changed what your tests do.

## Making a release

1. Make sure `npm test` passes.
2. Move the `[Unreleased]` entries in `CHANGELOG.md` under a new heading
   `## [x.y.z] — YYYY-MM-DD`, update the compare links at the bottom, and commit it
   (`npm version` refuses to run with uncommitted changes).
3. Bump the version and tag it in one step (this commits `package.json`):

   ```bash
   npm version minor   # or patch / major — creates commit + tag v<version>
   git push --follow-tags
   ```

4. Pushing a `v*` tag runs `.github/workflows/publish.yml`, which checks that the tag matches
   `package.json`, runs `npm test`, and publishes the package.
