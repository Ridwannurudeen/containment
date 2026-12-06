# LINT: forge lint with generated backend handlers

## Measured failure (owner, 6 Dec, cloud `forge lint` from `forge/`)

1. With `forge/src/generated` present, lint aborts: ESLint was configured to
   run on `src\generated\shared\units.js` using `parserOptions.project:
tsconfig.json`, but that TSConfig does not include the file.
2. With `forge/src/generated` removed, the cloud part passes (only the
   expected `SYSTEM_USER_CHANGE_RULE` approval), but `valid-module-required`
   fails for the five manifest handlers, which point to
   `generated/forge/src/index.*`.

`forge deploy` runs the same lint, so it is blocked too.

## How the installed CLI lints (global `@forge/cli` 14.2.0, `@forge/lint` 6.3.1)

- **File selection** (`@forge/cli/out/service/lint-service.js`; the deploy
  pre-bundle lint in `@forge/bundler/out/lint.js` is the same):
  `recursiveReadDir('./src', [...listGitIgnoreFiles(), '.git', 'node_modules'])`.
  `listGitIgnoreFiles` reads `.gitignore` from the current directory only
  (`forge/`, which has none). The repository root `.gitignore` is never read,
  so the whole of `src/generated` is selected.
- **Per-file filter** (`@forge/lint/out/lint/lint.js`): every `.js`/`.jsx`
  file is parsed. A `.ts`/`.tsx` file is parsed only if its resolved path is
  in the set returned by `listTSConfigIncludeExclude`, which globs the
  `include` entries literally. Our entries are directory names (`src`, ...),
  so they resolve to directories, never to files, and the real CLI parses
  **no** `.ts` file. The generated JavaScript is the only source code cloud
  lint inspects. Measured locally: 42 files selected, 15 parsed, 0 of them
  TypeScript.
- **Parser** (`@forge/lint/out/parse/parser.js`): `tsParser` always passes
  `project: './tsconfig.json'` and `tsconfigRootDir: process.cwd()`, with
  `errorOnTypeScriptSyntacticAndSemanticIssues: true`. There is no hook to
  choose another tsconfig and no Forge-specific ignore file. A file outside
  that program aborts the whole run (the measured failure).
- **Handlers**: `valid-module-required` (`@forge/manifest`
  `functionHandlerValidation`) checks that `src/<handler file>.{tsx,jsx,ts,js,cjs}`
  exists on disk. The handler linter checks exported names only in handler
  files that are in the parsed set.
- **Bundling** (`@forge/bundler/out/config/common.js`): `.js` goes through
  `babel-loader`; `tsconfig.json` is used only by `ts-loader` for `.ts`. The
  generated entry imports only `.js`, so the tsconfig change below does not
  affect the deployed bundle.

## Root cause

The Forge lint program is `forge/tsconfig.json`, and that program excluded the
very files the manifest deploys. The handlers must live under `src` (the
handlers directory is fixed to `src` unless the app opts into the
`manual@2026` packager), and they must be JavaScript (the installed
NodeBundler cannot resolve the TypeScript sources' rewritten `.ts` imports,
see `docs/m2-data-model.md`). So the program has to cover them.

## Fix

`forge/tsconfig.json`:

- `allowJs: true`, so the program can contain the generated JavaScript
  (`checkJs` stays off: tsc output is not re-type-checked; the TypeScript
  sources are type-checked as before).
- `exclude` no longer lists `src/generated`; it lists the two front-end build
  outputs, `static/build` and `static/lookback`, so `allowJs` does not pull
  the minified Vite and esbuild bundles into the test compile.
- `tsconfig.backend.json` keeps its own `exclude: ["src/generated"]` (it
  writes there and must not read its own output).

`forge/scripts/check-manifest.mjs`: the generated handler was parsed with
`{ project: null }`, which bypassed exactly the code path that failed in the
cloud. It now selects files the way the CLI does (`listGitIgnoreFiles` and
`recursiveReadDir('src', ...)` from the installed `@forge/cli-shared`), parses
every selected JavaScript file with the installed `tsParser` and its default
options (the `forge/tsconfig.json` program), asserts that the generated
handler file is among them, and runs all 16 client-side linters on them
together with the TypeScript sources it already checked. Paths are passed with
forward slashes so the handler linter's manifest-derived pattern matches on
Windows too (the CLI on Windows yields backslash paths, which that pattern
does not match, so there the CLI silently skips the export check; on Linux and
macOS it runs).

Side effect: `npm test`'s `tsc` now also emits the generated JavaScript under
`dist/forge/src/generated`. Test globs (`dist/forge/test`, `dist/forge/ui/test`)
do not pick it up.

## Rejected options

- **`forge/.gitignore` listing `src/generated`.** It stops the abort and
  `valid-module-required` still passes (the files exist on disk), but because
  the CLI parses no `.ts` file, lint would then inspect zero source files: a
  hollow pass, with no permission, storage, endpoint or handler checks.
- **Moving the build output outside `src`.** The handlers directory is fixed
  to `src`; the `manual@2026` packager would change deployment packaging,
  which cannot be verified offline.
- **Pointing handlers at the TypeScript sources.** The installed NodeBundler
  cannot resolve the rewritten `.ts` imports (the reason the generated layout
  exists).
- **Turning the `include` entries into file globs.** That would make the CLI
  start parsing every `.ts` file with semantic errors on, an unmeasured change
  in cloud behaviour; not needed for this fix.

## Proof (local, offline)

After `npm run build`, with `src/generated` present, the installed `lint()`
from `@forge/lint` 6.3.1 is called exactly as the CLI's `LintService` calls it
(same file selection, `client-side` mode, local Jira OpenAPI snapshot, network
stubbed):

- before: `ESLint was configured to run on <tsconfigRootDir>/src\generated\shared\sample-lab.js
using parserOptions.project: <tsconfigRootDir>/tsconfig.json` (abort);
- after: 15 generated files parsed, `{ errors: 0, warnings: 0, approvals: 0 }`.

`npm run check:manifest` passes with the new CLI-equivalent selection.

## Cloud result

The owner ran cloud `forge lint` from `forge/` as the app owner on 6 Dec after
`npm run build`: 0 errors, 0 warnings, 1 approval (`SYSTEM_USER_CHANGE_RULE`,
expected).

## Review fix: handler exports fail the local check

The handler linter reports a missing handler export as a warning, and the
CLI on Windows does not run that check at all (backslash paths). So
`check-manifest.mjs` now fails on any warning, as well as on errors and
approvals, and it self-checks: it renames every manifest handler export in a
copy of the generated `index.js` and asserts that the installed linters
report each one. Before this fix, renaming `releaseValidator` in the built
output printed the warning and still exited 0; now it exits 1.
