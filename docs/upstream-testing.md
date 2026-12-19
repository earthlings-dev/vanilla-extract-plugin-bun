# Upstream Fixture Testing

> See also: [Architecture](architecture.md) | [Design Decisions](design-decisions.md) | [Internals](internals.md) | [HMR](hmr.md) | [Testing](plugin-testing.md)

This document describes how the Bun plugin is tested against the canonical vanilla-extract upstream fixtures — the same fixtures used by the esbuild, vite, webpack, and parcel integrations.

## Overview

The upstream vanilla-extract repository is vendored as a git submodule at `vendor/vanilla-extract/`. A management script creates git worktrees for each `@vanilla-extract/*` package version listed in `package.json`, so the plugin is tested against multiple historical releases simultaneously.

Tests dynamically discover available versions at runtime and compile each upstream fixture through both `compileProd` and `compileDev` pipelines.

| Suite                               | Runs through this plugin                                     | What the result means                                                                             |
| ----------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Local fixture matrix                | `compileDev` and `compileProd` on real source files          | The installed libraries work with the tested fixture revisions.                                   |
| Upstream Vitest under Bun           | A pre-load hook delegates stylesheet imports to `Bun.build`. | Upstream library assertions pass with the Bun loader configured. Some cases have no style import. |
| Two upstream Node integration files | No                                                           | The original Node VM evaluator and Rollup integration pass on their own runtime.                  |
| Standalone HTML                     | Yes, including the CSS and JS loaders                        | Browser rendering matches the upstream images in both minification modes.                         |
| React page components               | Yes, on server and client builds                             | The selected upstream pages render against the reference images outside the Next.js router.       |
| HTML dev server                     | Yes, with a mutable local fixture                            | A live browser receives updates and retains its state.                                            |

## Directory layout

```
vendor/
├── vanilla-extract/                     # git submodule (pinned upstream commit)
├── vanilla-extract--css-1.21.3/         # worktree @ @vanilla-extract/css@1.21.3
├── vanilla-extract--css-utils-0.1.6/    # worktree @ @vanilla-extract/css-utils@0.1.6
├── vanilla-extract--dynamic-2.1.5/      # worktree @ @vanilla-extract/dynamic@2.1.5
├── vanilla-extract--recipes-0.5.7/      # worktree @ @vanilla-extract/recipes@0.5.7
└── vanilla-extract--sprinkles-1.7.1/    # worktree @ @vanilla-extract/sprinkles@1.7.1
```

Worktree directories are gitignored (`vendor/vanilla-extract--*/` in `.gitignore`). Only the submodule itself is committed.

## Setup

### Initial clone

Install the plugin's dependencies, initialize the pinned checkout, and verify the release worktrees.

```sh
bun install --frozen-lockfile
bun run setup:solid
bun tests/bump-upstream.ts
bun test tests/upstream-fixtures.test.ts
```

Prepare the vendored workspace for the Vitest and browser suites with Node 24 and pnpm `12.26.0`. Use the upstream manifest's package manager version and run its commands inside the submodule.

```sh
cd vendor/vanilla-extract
pnpm install --frozen-lockfile
pnpm run build
cd ../..
bun --bun run playwright install chromium
```

### Subsequent runs

| Operation                                                     | Command                                              |
| ------------------------------------------------------------- | ---------------------------------------------------- |
| Restore the pinned revision and verify installed package tags | `bun tests/bump-upstream.ts`                         |
| Explicitly advance the submodule and fetch tags               | `bun tests/bump-upstream.ts --refresh`               |
| Inspect the parent pointer change                             | `git diff --submodule=log -- vendor/vanilla-extract` |
| Check for upstream source or snapshot edits                   | `git -C vendor/vanilla-extract status --short`       |

After a refresh, record the new gitlink in the parent repository before using the default sync again. The default checkout follows the index.

### Teardown

Remove all worktrees (the submodule stays):

```bash
bun tests/bump-upstream.ts --teardown
```

## `tests/bump-upstream.ts`

### What it does

```mermaid
flowchart TD
  Start["Read the installed packages"] --> Check{"Version satisfies the manifest?"}
  Check -->|No| Stop["Report the unresolved package"]
  Check -->|Yes| Tag["Resolve the package release tag"]
  Tag --> Present{"Worktree exists?"}
  Present -->|No| Create["Add a detached relative worktree"]
  Present -->|Yes| Verify["Verify its HEAD against the tag"]
  Create --> Verify
  Verify --> Cleanup["Remove obsolete worktrees through Git"]
```

The default sync initializes the submodule at the pinned revision. The refresh option requests a remote merge and fetches tags. The script reads installed manifests for `@vanilla-extract/*` dependencies and dev dependencies, then validates their exact versions against the declared ranges. A range alone cannot identify a release tag.

Each worktree has relative Git metadata. A mismatched checkout fails verification. Git refuses to remove a dirty worktree without force, protecting local changes.

### Version-to-tag mapping

| Package                      | Version  | Git tag                            | Worktree directory                 |
| ---------------------------- | -------- | ---------------------------------- | ---------------------------------- |
| `@vanilla-extract/css`       | `1.21.3` | `@vanilla-extract/css@1.21.3`      | `vanilla-extract--css-1.21.3`      |
| `@vanilla-extract/css-utils` | `0.1.6`  | `@vanilla-extract/css-utils@0.1.6` | `vanilla-extract--css-utils-0.1.6` |
| `@vanilla-extract/dynamic`   | `2.1.5`  | `@vanilla-extract/dynamic@2.1.5`   | `vanilla-extract--dynamic-2.1.5`   |
| `@vanilla-extract/recipes`   | `0.5.7`  | `@vanilla-extract/recipes@0.5.7`   | `vanilla-extract--recipes-0.5.7`   |
| `@vanilla-extract/sprinkles` | `1.7.1`  | `@vanilla-extract/sprinkles@1.7.1` | `vanilla-extract--sprinkles-1.7.1` |

## `tests/upstream-fixtures.test.ts`

A sequential test file that compiles upstream fixtures across all discovered version directories.

### Version discovery

At test startup, the file scans `vendor/` for the main submodule directory plus any `vanilla-extract--*` worktree directories. If no versions are found, the test throws immediately with instructions to run `bump-upstream.ts`.

### Fixture definitions

Each fixture specifies a relative path from the version root and two assertion callbacks — one for `compileDev` results and one for `compileProd` results.

#### Upstream fixtures

| Fixture                   | Entry file(s)                                              | Key features tested                                                                                    |
| ------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **features**              | `fixtures/features/src/features.css.ts`                    | `style` composition, `styleVariants`, `globalStyle`, `@starting-style`                                 |
| **layers**                | `fixtures/layers/src/styles.css.ts`                        | `layer()`, `globalLayer()`, nested layers, `@layer` inside `@media`                                    |
| **low-level**             | `fixtures/low-level/src/styles.css.ts`                     | `createVar`, `createContainer`, `@container` inside `@media`                                           |
| **recipes**               | `fixtures/recipes/src/styles.css.ts`                       | `recipe()` with variants, compound variants, default variants                                          |
| **sprinkles**             | `fixtures/sprinkles/src/styles.css.ts`                     | `defineProperties`, `createSprinkles`, responsive arrays, `@container`/`@supports`/`@layer` conditions |
| **themed**                | 3 files: `themes.css.ts`, `shared.css.ts`, `styles.css.ts` | `createGlobalTheme`, `createTheme`, `fontFace`, `@property`, cross-file imports                        |
| **unused-modules**        | Global, used, and unused style entries                     | Side effects, default exports, and transitive imports                                                  |
| **template-string-paths** | 6 files in bracket-named dirs                              | `style()` with unusual path characters (e.g. `[id]`, `[...slug]`)                                      |
| **react-library-example** | Variables, reset, utility, button, checkbox, and radio     | Theme contracts, exports, and cross-file variables                                                     |
| **dynamic**               | `assignInlineVars.css.ts` and `setElementVarts.css.ts`     | Variable shape and support for the historic `.test.css.ts` paths                                       |
| **thirdparty**            | `fixtures/thirdparty/src/styles.css.ts`                    | Aliased packages and two nested `.css.mjs` files                                                       |

The third-party case maps both workspace package names to files in the selected checkout. It checks the resolved dependencies so a passing top-level export alone cannot conceal a missing nested package.

#### Local fixture (1)

| Fixture       | File                              | Features                                                                                                                                                                           |
| ------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **css-utils** | `tests/fixtures/css-utils.css.ts` | `calc.add()`, `calc.subtract()`, `calc.multiply()`, `calc.divide()`, `calc.negate()`, chained `calc()` API — no upstream `.css.ts` fixture exists for `@vanilla-extract/css-utils` |

### Skipped tests

Only a historical release that predates the entire React library fixture is eligible for the corresponding skips. Missing expected files in the main checkout fail the suite. A renamed dynamic fixture falls back to its historical name.

| Missing source            | Releases | Modes | Runs | Skipped cases |
| ------------------------- | -------: | ----: | ---: | ------------: |
| Six React library entries |        3 |     2 |    3 |           108 |

These three tags currently resolve to the same older commit. The matrix compares historical sources using the plugin's installed libraries. It does not install a different dependency graph at every tag.

### Assertion strategy

Assertions are structural, not snapshot-based, so they remain stable across upstream versions:

- **`compileDev`**: Verifies export types (`string` for styles/vars, `function` for recipes/sprinkles, `object` for theme contracts/styleVariants), checks CSS output for expected at-rules and declarations
- **`compileProd`**: Verifies `jsSource` contains `export` statements and expected export names, checks `css` is non-empty with expected at-rules
- **Cross-file fixtures**: Verifies `watchFiles` includes transitive dependencies
- **Version-conditional assertions**: Features that don't exist at all versions are guarded with `if (result.exports['...'] !== undefined)` checks

## Run the upstream unit tests

```sh
bun run test:upstream
```

`tests/upstream.vitest.ts` loads the upstream tests with a pre-load hook for matching style imports. Each import builds with `vanillaExtractBunPlugin`, returns the emitted JavaScript, and attaches the emitted stylesheet when a document is present. It disables the filesystem module cache because Vitest cannot see dependencies discovered in a subprocess.

Two files exercise upstream's own Node VM and Rollup implementation. Run them with Node and pnpm in the built submodule.

```sh
cd vendor/vanilla-extract
pnpm exec vitest run packages/rollup-plugin/test/rollup-plugin.test.ts packages/integration/src/processVanillaFile.test.ts --no-fsModuleCache
```

| Runtime                        | Files | Reference result for this revision     |
| ------------------------------ | ----: | -------------------------------------- |
| Bun with stylesheet adapter    |    27 | 420 passed and one upstream jsdom skip |
| Node with original integration |     2 | 27 passed                              |

Report these two results separately. Node's integration tests cannot establish that the Bun plugin handled those evaluations.

## Run the browser comparisons

The [WebKit backend](https://bun.com/docs/runtime/webview#backends) requires macOS. The two engine jobs run in parallel and both must pass. Use `bun run test:chromium` on Linux for the Playwright tests. A Chrome WebView would run Chromium again.

```sh
bun run setup:solid
bun run typecheck:integration
bun run test:browser
```

| Workload                                       | Applications |                    Variants | Viewports |              Screenshot comparisons |
| ---------------------------------------------- | -----------: | --------------------------: | --------: | ----------------------------------: |
| Standalone HTML                                |            8 |     Minified and unminified |         2 |                                  32 |
| React components from the upstream application |            8 | Server and client rendering |         2 |                                  32 |
| Live development server                        |            1 |  Edit and recovery sequence |         2 | Computed-style and state assertions |

The table lists the upstream image checks and the original HTML server workload. Each Chromium viewport also exercises a nested asset route and four Solid scenarios. WebKit runs the six shared behavior cases independently. `bun run test:engines` runs those local cases in parallel without rendering the upstream image matrix. The macOS CI job initializes the upstream source for the font fixture. `bun run test:webview` runs only the WebKit cases.

The standalone fixtures cover features, layers, low-level primitives, recipes, sprinkles, template-string paths, themed styles, and third-party dependencies. The React cases use both router directories for features, recipes, and sprinkles, plus the function serializer and duplication pages. Each React case makes two screenshot assertions.

```text
Upstream sources
  ├── HTML → standalone Bun build ────────────┐
  ├── React → server render + route CSS ─────┤
  └── React → browser render + route CSS ────┤
                                             ▼
                                  Chromium + upstream fonts
                                             │
                            ┌────────────────┴────────────────┐
                            ▼                                 ▼
                   Desktop 1200 × 1080                Mobile 414 × 896
```

The browser suite uses the upstream fonts, image names, and comparison thresholds. It allows a maximum differing-pixel ratio of 0.02 at a pixel threshold of 0.2. Snapshot updates are disabled. Investigate failures in `cov/browser/` rather than replacing expected images.

The local route suite also compiles the actual upstream duplication page and checks for one production background rule. The Bun runs do not launch Next.js, webpack, or Turbopack. Framework-managed font and image transforms, router navigation, and other bundlers' CSS text snapshots remain separate integration contracts.

## Bumping dependency versions

Raise the matching peer and development requirements together in `package.json`. Check both the previous minimum and the installed version in `bun.lock` before choosing the new range. Keep older source fixtures in their own worktrees. Reproducing an issue with an older package belongs in a separate consumer project.

```bash
# 1. Install the upgraded versions and inspect the result
bun install
bun outdated
git diff HEAD -- package.json bun.lock

# 2. Re-run the script — reads package.json, creates the new worktree, removes the old one
bun tests/bump-upstream.ts

# 3. Run the upstream tests
bun test tests/upstream-fixtures.test.ts
```

Update the [version table](#version-to-tag-mapping) and the [packed consumer example](plugin-testing.md#documentation-and-packed-package-checks) when their versions change. The fixture matrix discovers its versions from the worktree directories.

## Config changes for upstream testing

The following config files were updated to support the vendored submodule:

- **`.gitignore`** — `vendor/vanilla-extract--*/` ignores worktree directories
- **`.gitmodules`** — Submodule definition for `vendor/vanilla-extract`
- **`tsconfig.json`** — `"vendor"` added to `exclude` to skip type-checking the submodule
- **`bunfig.toml`** — `coveragePathIgnorePatterns` updated to exclude vendor internals
- **`bunfig.toml`** also keeps `vendor/` outside the project lint and formatter scopes.
