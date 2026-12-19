# Plugin Testing Architecture

> See also: [Architecture](architecture.md) | [Design Decisions](design-decisions.md) | [Internals](internals.md) | [HMR](hmr.md)

This document describes the testing architecture for vanilla-extract-plugin-bun. It covers test infrastructure, file organization, fixture design, shared helpers, and the rationale behind key architectural decisions.

## Test Runner Configuration

Tests run on Bun's native test runner, configured in `bunfig.toml`:

```toml
[test]
root = "./tests"
preload = ["./tests/preload.ts", "./tests/happydom.ts"]
timeout = 3000
randomize = true
rerunEach = 3
concurrentTestGlob = "**/*.concurrent.test.ts"
coverage = true
coverageSkipTestFiles = true
coverageThreshold = { line = 0.9, function = 0.9, statement = 0.9 }
```

| Setting              | Why it matters                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `rerunEach = 3`      | Repeated runs expose leaked adapter state, module-cache assumptions, and temporary directory collisions.                      |
| `randomize = true`   | Bun selects a seed. Record the reported value and use `bun test --seed <value>` to replay that order.                         |
| `concurrentTestGlob` | Only the explicitly named concurrent suites opt into shared execution.                                                        |
| `timeout = 3000`     | A stalled worker should fail quickly. Diagnose the pending operation before increasing the limit.                             |
| 90% thresholds       | Production coverage excludes tests, fixtures, generated blob URLs, and vendored code. A focused run can miss global coverage. |

## Preload Scripts

```text
bun test
  ├── tests/preload.ts      Remove only this process’s fixture directories at exit
  ├── tests/happydom.ts     Supply the document for CSS runtime tests
  ├── tests/*.test.ts       Exercise individual modules and integrations
  └── cov/
      ├── lcov.info         Coverage data
      └── test-results.xml  JUnit results
```

### `tests/preload.ts`

Each test owns its normal cleanup. A process exit handler removes remaining `.tmp-<pid>-*` fixtures for that process only. Starting a test runner leaves concurrent browser and worker fixtures alone.

### `tests/happydom.ts`

Install the Happy DOM document used by `injectStyles`. Keep Bun's original `Response`, `Blob`, and `File` constructors. Replacing them globally can make HTML rewriting or blob module evaluation fail even when DOM assertions pass.

## Sequential vs Concurrent Tests

The test suite is split into two categories based on state safety:

### Concurrent (`*.concurrent.test.ts`)

These files test **pure, stateless functions** with no shared mutable state. Each test creates its own inputs and asserts on outputs independently. They run in parallel for speed.

| File                                  | Module Under Test                                             |
| ------------------------------------- | ------------------------------------------------------------- |
| `adapter.concurrent.test.ts`          | Adapter factory, collector, file scope serialization          |
| `serialize.concurrent.test.ts`        | CSS base64url/zstd serialization round-trips                  |
| `fileScope.concurrent.test.ts`        | File scope wrapping and path normalization                    |
| `debugIds.concurrent.test.ts`         | Oxc binding resolution and targeted argument insertion        |
| `sourceMap.concurrent.test.ts`        | Source map marker injection, extraction, v3 generation        |
| `criticalCss.concurrent.test.ts`      | SSR critical CSS extraction and HTML injection                |
| `index.concurrent.test.ts`            | Public API surface, re-exports, package constraints           |
| `macros.concurrent.test.ts`           | Compile-time macro functions (theme tokens, CSS utils)        |
| `utils.concurrent.test.ts`            | `findUp` and `findPackageName` filesystem traversal           |
| `hmr.concurrent.test.ts`              | HMR module source generator (`generateHmrModule`)             |
| `moduleSerializer.concurrent.test.ts` | Export serialization, dependency graph, composition stripping |

| Additional concurrent file               | Module under test                                        |
| ---------------------------------------- | -------------------------------------------------------- |
| `integration-dynamic.concurrent.test.ts` | Dynamic custom properties and inline variable assignment |

### Sequential (no `.concurrent` suffix)

These files manage **shared state** -- worker pools, filesystem side effects, or global adapter state -- and must run one at a time within each file.

| File                            | Why Sequential                                |
| ------------------------------- | --------------------------------------------- |
| `compiler.test.ts`              | Shared `WorkerPool` in `beforeAll`/`afterAll` |
| `plugin.test.ts`                | Shared pool + temp output directories         |
| `plugin-dev.test.ts`            | Shared pool for dev compilation               |
| `plugin-internals.test.ts`      | Shared pools for mock build testing           |
| `worker.test.ts`                | Per-test pool with crash/respawn tests        |
| `watch.test.ts`                 | Shared pool + mutable temp fixture files      |
| `cache.test.ts`                 | Temp fixture files with content mutation      |
| `precompile.test.ts`            | Temp output directories per test              |
| `hmr-integration.test.ts`       | Shared pool for HMR pipeline testing          |
| `integration-css.test.ts`       | Shared pool for CSS feature compilation       |
| `integration-recipes.test.ts`   | Shared pool for recipe feature compilation    |
| `integration-sprinkles.test.ts` | Shared pool for sprinkles feature compilation |

| Additional integration files    | What they isolate                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| `bun.test.ts`                   | Runtime registration in a child process, macros, in-memory modules, errors, and cleanup |
| `routes.test.ts`                | Multiple entries, assets, emitted CSS, source maps, and upstream duplication            |
| `rebuild.test.ts`               | A caller-owned pool reused across unrelated builds                                      |
| `integration-internals.test.ts` | Upstream adapter and file-scope state                                                   |
| `upstream-fixtures.test.ts`     | The pinned checkout and historical release fixtures                                     |
| `eslint-*.test.ts`              | Native lint subprocesses and local rule behavior                                        |

## Shared Test Helpers

`tests/test-helpers.ts` centralizes constants and factory functions used across 9+ test files:

```typescript
export const fixturesDir = resolve(import.meta.dir, 'fixtures')
export const rootPath = resolve(import.meta.dir, '..')

export function compileOpts(fixture: string, identOption: 'debug' | 'short' = 'debug') {
  return {
    filePath: resolve(fixturesDir, fixture),
    rootPath,
    packageName: 'test-pkg',
    identOption,
  } as const
}

export function uniqueOutdir(prefix: string): string {
  return join(import.meta.dir, `.tmp-${prefix}-${crypto.randomUUID().slice(0, 8)}`)
}
```

| Helper                               | Use it to                                                                          | Why it matters                                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `fixturesDir`                        | Locate `tests/fixtures/` by absolute path.                                         | A suite can change its working directory.                                                                      |
| `rootPath`                           | Compute file scopes from the project root.                                         | Server and browser builds must derive the same class names.                                                    |
| `compileOpts(fixture, identOption?)` | Construct a compiler input with readable identifiers by default.                   | A fixed package name makes the expected scope reproducible.                                                    |
| `uniqueOutdir(prefix)`               | Allocate a unique path under `tests/`.                                             | Randomized reruns can otherwise read an earlier run's artifacts.                                               |
| `importGeneratedModule<T>(...parts)` | Import generated JavaScript from a fresh blob and revoke the URL after evaluation. | Bun `1.4.5` can lose named exports from a `data:` URL. The HMR and server-rendering tests need actual exports. |

## WorkerPool Lifecycle Pattern

Use the shared helper when a suite can reuse the same pool. Access its getter after setup so the test sees the current instance.

```ts
import { afterAll, beforeAll, expect, test } from 'bun:test'

import { compileDev } from '../src/compiler'
import { compileOpts, FIXTURE_SHARED, withWorkerPool } from './test-helpers'

const workers = withWorkerPool(2)
beforeAll(workers.setup)
afterAll(workers.teardown)

test('a shared style registers its padding', async () => {
  const result = await compileDev(workers.pool, compileOpts(FIXTURE_SHARED))
  expect(result.css).toContain('padding')
})
```

Create a separate pool in tests that deliberately terminate or crash a child. Those assertions need to control the entire lifetime. A test that supplies its own pool must also prove the plugin leaves that pool reusable after `onEnd`.

## Test Fixtures

Fixture files live in `tests/fixtures/` and are real `.css.ts` modules that exercise vanilla-extract APIs. Each fixture focuses on a specific feature group:

### Core Fixtures

| Fixture          | APIs Exercised                                                     |
| ---------------- | ------------------------------------------------------------------ |
| `basic.css.ts`   | `style()`, `globalStyle()`, cross-file imports from theme + shared |
| `shared.css.ts`  | `style()` with common CSS properties (padding, box-sizing)         |
| `theme.css.ts`   | `createThemeContract()`, `createTheme()` (2-arg overload)          |
| `recipe.css.ts`  | `recipe()` with basic variants and `defaultVariants`               |
| `env-var.css.ts` | `NODE_ENV` branching and custom `process.env` variable inlining    |

### Feature-Group Fixtures

| Fixture                      | APIs Exercised                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyframes-fontface.css.ts`  | `keyframes()`, `globalKeyframes()`, `fontFace()` (single + array), `globalFontFace()`                                                                             |
| `style-variants.css.ts`      | `styleVariants()` (map overload, mapFn overload), composition patterns                                                                                            |
| `layers.css.ts`              | `layer()`, `layer({ parent })`, `globalLayer()`, `globalLayer({ parent })`, `@layer` in style/globalStyle/createGlobalTheme                                       |
| `complex-selectors.css.ts`   | Pseudo-classes, pseudo-elements, `selectors` key, `@media`, `@supports`, `@container`, `createContainer()`                                                        |
| `vars-advanced.css.ts`       | `createVar(@property)`, `createGlobalVar()`, `assignVars()`, `fallbackVar()`, `generateIdentifier()`, `createTheme()` 1-arg overload                              |
| `global-theme.css.ts`        | `createGlobalTheme()` (3-arg), `createGlobalThemeContract()` (direct + mapFn), 2-arg auto-contract overload                                                       |
| `view-transition.css.ts`     | `createViewTransition()`, usage in `style()`                                                                                                                      |
| `recipe-advanced.css.ts`     | `compoundVariants`, boolean variants, string/array base, `.variants()`, `.classNames`                                                                             |
| `sprinkles.css.ts`           | `defineProperties()` (unconditional, conditional, responsive arrays, shorthands, `@layer`), `createSprinkles()`, `createMapValueFn()`, `createNormalizeValueFn()` |
| `function-serializer.css.ts` | `addFunctionSerializer()` direct usage with custom serialization metadata                                                                                         |
| `css-utils.css.ts`           | Additional CSS utility patterns                                                                                                                                   |

## Test File Details

### Unit Tests (Concurrent)

#### `adapter.concurrent.test.ts`

Tests the adapter module's core responsibilities: file scope serialization round-trips (`stringifyFileScope`/`parseFileScope` with the `$$$` separator format), collector factory (empty initial state), and all adapter interface methods (`appendCss`, `registerClassName`, `registerComposition`, `markCompositionUsed`, `getIdentOption`). Includes a critical isolation test verifying that different file scopes produce separate CSS entries.

#### `serialize.concurrent.test.ts`

Validates `serializeCss`/`deserializeCss` round-trips for both compressed (zstd + base64url, CSS > 1000 bytes) and uncompressed (plain base64url) paths. Tests cover small CSS, large CSS, empty strings, unicode content, URL safety (no `+`, `/`, `=` characters), and boundary cases at exactly 1000 and 1001 bytes.

#### `fileScope.concurrent.test.ts`

Tests `normalizePath` (Windows backslash conversion) and `addFileScope` (wrapping source code with `setFileScope`/`endFileScope` calls). Verifies path relativization, empty package name handling, and correct ordering (set before source, end after source).

#### `debugIds.concurrent.test.ts`

Parse the result with Oxc and inspect call arguments by binding. Swap which package owns an alias while retaining identical syntax. Exercise Unicode, CRLF, comments, reordered imports, namespace members, nested object properties, theme tuples, default exports, type-only imports, and JSX. Check explicit IDs, ambiguous inputs, and a second pass that inserts nothing. A bare function named `style` is a negative case.

#### `sourceMap.concurrent.test.ts`

Tests all three stages of the source map pipeline: `injectSourceMarkers` (embedding `/* ve:N:M */` comments into selectors), `extractSourceMappings` (parsing markers back out and stripping them), and `generateCssSourceMap` (v3 source map with VLQ encoding). Tests cover multi-file sources, empty mappings, unsorted mappings, negative VLQ values, and `appendInlineSourceMap` base64 round-trips.

#### `criticalCss.concurrent.test.ts`

Tests SSR critical CSS utilities. `extractCriticalCss` tests cover single/multi-chunk extraction from bundle strings, deduplication of identical CSS imports, multi-bundle scanning, and empty bundles. `injectCriticalCss` tests cover three input types (string, Response, BunFile) across five HTML structural variants (full document, headless fragment, rich head, empty head, deeply nested). A streaming case reads the first chunk before writing the closing body. It also checks the original response status, a custom header, and delivery of the final chunk.

#### `index.concurrent.test.ts`

Tests the public API surface: `getCss`/`getCssForFile` behavior without a running plugin, `serializeCss`/`deserializeCss` re-exports, and package-level constraints (no esbuild dependency, no Babel dependency, `bun` export condition pointing to `.ts` source). Also tests the `CSS_TS_FILTER` regex via a mock build pattern, verifying it matches `.css.ts/.tsx/.js/.jsx` and rejects plain `.ts`, `.css`, `.module.css`, and macro files.

#### `macros.concurrent.test.ts`

Tests compile-time macro functions as regular function calls. Theme macros: `token()` dot-path resolution (simple, nested, error on invalid path, error on non-primitive), `tokens()` batch resolution. CSS macros: `typeScale()` modular scale generation, `spacingScale()` multiplier-based spacing, `mixColors()` hex color interpolation at weights 0, 0.5, and 1.

#### `utils.concurrent.test.ts`

Tests `findUp` (parent directory traversal for file discovery) and `findPackageName` (nearest `package.json` name resolution). Tests use real filesystem traversal from the project structure and temp directories for edge cases (missing name field, invalid JSON).

#### `hmr.concurrent.test.ts`

Execute the generated module against a local hot-event source. Bun removes its own hot calls under the test runner, so the test substitutes the receiver for this generated fixture. The assertions cover initial exports, self-replacement, undefined updates, single and sparse dependency payloads, relative paths, batching, invalidation, pruning, and disposal. A separate production bundle must execute without a hot host. Only the browser test below establishes live delivery.

#### `moduleSerializer.concurrent.test.ts`

Tests `DependencyGraph` (direct/transitive dependency tracking), `isPlainObject`, `hasSerializationMeta` (detecting `__function_serializer__`/`__recipe__` metadata), and `serializeExports` with mock data. Covers string/primitive/object/array exports, default export aliasing, function serialization metadata (import generation, call expression), topology-sorted export ordering for shared object references, recursive function arg serialization, nested decorated functions, unused composition stripping, and `generateModuleSource` (CSS import, watch dep filtering, function imports).

### Integration Tests (Sequential)

#### `compiler.test.ts`

The core compiler orchestrator test. Tests both pipelines end-to-end:

- **`compileProd`**: Validates `ProdCompileResult` shape (`jsSource`, `css`, `serializedCss`, `watchFiles`), virtual CSS imports in JS output, cross-file imports with transitive dependency tracking, short classnames with `identOption: 'short'`.
- **`compileDev`**: Validates live exports (string classnames, function exports for recipes), CSS text production, cross-file dependency tracking.
- **`evaluateInMainThread`**: TypeScript syntax handling in blob URL evaluation, error propagation for thrown errors and non-Error throws.
- **`CompilationError`**: Construction from worker error payloads (full and minimal).
- **Source maps**: Inline source map presence/absence for both `compileProd` and `compileDev`, multi-file source attribution, marker cleanup verification.
- Run both identifier formats through production and development branches. Explicit environment values override defaults.
- **Debug ID skipping**: `identOption: 'short'` suppresses debug ID injection.
- **Error handling**: `CompilationError` for nonexistent files.

#### `plugin.test.ts`

Full `Bun.build()` integration tests in production mode. Each test runs a real `Bun.build()` with the plugin registered and verifies output artifacts:

- JS output contains exported classname identifiers.
- CSS output contains style declarations.
- Cross-file imports resolve correctly.
- Recipe function serialization preserves exports.
- `identOption: 'short'` produces valid builds.
- Internal pool creation works when no external pool is provided.
- Source map integration through the full bundler pipeline.
- CSS minification via Bun's native CSS pipeline (`minify: true`).
- Plugin coexistence with other Bun plugins.

Uses `beforeEach`/`afterEach` for unique output directories per test.

#### `plugin-dev.test.ts`

Call `compileDev` directly to examine live exports. Use the child process in `bun.test.ts` to exercise actual `Bun.plugin` registration without affecting the rest of the suite.

- Live string-typed classname exports (not serialized JS source).
- CSS collection and availability.
- Theme contract and theme classname exports from `theme.css.ts`.
- Recipe callable function exports from `recipe.css.ts` (invocation with variant args).
- Concurrent evaluation isolation (parallel `compileDev` calls produce correctly independent results).

The recipe and theme fixtures have different result shapes. Call the returned recipe and inspect the nested theme variables so a change that preserves only the export names still fails.

#### `plugin-internals.test.ts`

Tests internal plugin mechanisms that are not reachable through full `Bun.build()` integration. Uses a **mock build object** pattern that captures `onLoad`/`onResolve` handler registrations:

```ts
const { build, loadHandlers, endHandlers } = createMockBuild({ entrypoints: ['client.ts'] })
const plugin = vanillaExtractBunPlugin()
await plugin.setup(build as never)
const virtualCss = findHandler(loadHandlers, 've-css')
try {
  const result = await virtualCss.callback({ path: specifier })
  expect(result).toHaveProperty('loader', 'css')
} finally {
  for (const end of endHandlers) await end()
}
```

Tests cover:

- Dev mode handler registration and filter regex verification.
- Dev mode `onLoad` returning `{ exports, loader: 'object' }`.
- Dev mode `CssStore` population for `getCss`/`getCssForFile`.
- Dev mode HMR returning `{ contents, loader: 'js' }` with `import.meta.hot` code.
- Production mode `onLoad` returning compiled JS source.
- Production mode `onResolve` for watch dependency tracking.
- Virtual CSS namespace routing (`ve-css`).
- `StyleRegistry` error paths (no query string, missing `source` param) and happy path (serialize/deserialize round-trip, source map preservation).
- Internal pool creation without external pool option.
- `build.config` auto-detection (minify -> short classnames, sourcemap propagation).
- CSS file filter regex correctness across all `.css.ts/.tsx/.js/.jsx` extensions.

#### `worker.test.ts`

Tests the `WorkerPool` subprocess management layer:

- **Bundle path** (`'bundle'` request): Returns bundled JS code and `watchFiles`.
- A `compile` response contains the structured module, per-scope styles, source-line maps, and resolved inputs. Only `compileProd` assembles the portable encoded module.
- **Concurrent requests**: Two simultaneous requests to different workers produce different results.
- **Queue overflow**: 3 concurrent requests with 1 worker (queuing and sequential dispatch).
- **Termination**: Clean shutdown and idempotent `terminate()`.
- **Crash recovery**: Worker SIGKILL during active task rejects with `CompilationError`; auto-respawn handles subsequent requests.
- **Idle crash**: Worker killed while idle is detected and respawned.
- **Debug logging**: `VE_DEBUG=1` produces `[vanilla-extract]` output (tested via subprocess with env override).
- **`proc.unref()`**: Idle workers do not block process exit (tested via subprocess without `terminate()`).
- **Main thread guard**: Direct execution of `worker.ts` on main thread produces a descriptive error.

Each test creates its own pool instance, terminated in `afterEach`.

#### `watch.test.ts`

Tests watch mode mechanisms using temp fixture files (a `theme.css.ts` -> `button.css.ts` dependency chain):

- **Synthetic dependency imports**: Production JS output contains `ve-watch-dep` import statements for transitive `.css.ts` dependencies.
- **`watchFiles` tracking**: Compilation result includes both entry and transitive dependency paths.
- **Cache hash-based staleness**: `CompilationCache` detects dependency content changes and triggers recompilation.
- **Cache cascade invalidation**: `cache.invalidate(dep)` cascades to evict files that depend on the invalidated path.

#### `cache.test.ts`

Tests `CompilationCache` core contract with real files on disk:

- Cold cache (first access triggers compile).
- Warm cache (unchanged content returns cached result).
- Source content change triggers recompile (hash mismatch).
- Dependency content change triggers recompile (transitive staleness).
- `invalidate()` cascades to dependent files.
- `clear()` evicts all entries unconditionally.

#### `precompile.test.ts`

Tests the precompiled design system generation pipeline:

- Generate standalone ESM directly from the structured declarations and emit a shared stylesheet.
- Auto-discovery via `Bun.Glob` when no entries are specified.
- Output consumability (exported classname strings, no VE dependencies).
- Output naming conventions (`.css.js`, not `.module.css`).
- Empty directory handling (warn + early return).
- Glob ignores dotfiles (`dot: false`).
- Check the emitted bytecode file, duplicate inputs, CSS ordering, and rejection of output paths that escape the destination.

#### `hmr-integration.test.ts`

Tests the full dev+HMR pipeline through the plugin's `setup()` with a mock build object:

- `hmr: true` returns `{ contents, loader: 'js' }` with HMR lifecycle code.
- `hmr: false` returns standard `{ exports, loader: 'object' }`.
- Default (no hmr option) behaves as standard dev mode.
- HMR output includes CSS content as `__ve_css` export.
- Theme fixture serializes contract objects correctly in HMR mode.

#### `integration-css.test.ts`

Comprehensive vanilla-extract CSS feature coverage. Compiles feature-group fixture files through both `compileProd` and `compileDev`, asserting on exports and CSS output. Covers keyframes/fontface, style variants, cascade layers, complex selectors, advanced CSS variables, global themes, view transitions, and function serializer patterns. Uses `compileOpts(fixture, 'short')` for fixtures that require production-mode identifiers.

#### `integration-recipes.test.ts`

Tests `@vanilla-extract/recipes` advanced features through the `recipe-advanced.css.ts` fixture. Dev mode tests verify callable functions, default variants, specific variant application, boolean variants, `.variants()` method, and `.classNames` property. Prod mode verifies successful compilation and serialization.

#### `integration-sprinkles.test.ts`

Tests `@vanilla-extract/sprinkles` through the `sprinkles.css.ts` fixture. Covers `createSprinkles` (callable function, unconditional/conditional/responsive array/shorthand properties, `.properties` Set), pre-composed exports, utility functions (`normalizeResponsiveValue`, `mapResponsiveValue`), and CSS output (`@media` rules, `@layer` declarations, property values) in both dev and prod modes.

### End-to-end and integration evidence

| Question                                  | Test                  | Observable evidence                                                                                                            |
| ----------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Does the runtime keep functions callable? | `bun.test.ts`         | A child imports a recipe, invokes it, and observes an isolated store.                                                          |
| Does failed evaluation leak state?        | `bun.test.ts`         | A throwing file leaves no scope. A valid file still compiles.                                                                  |
| Does route selection work after linking?  | `routes.test.ts`      | In-memory and disk builds deliver the selected entry's actual CSS to an HTML response.                                         |
| Is a shared theme emitted twice?          | `routes.test.ts`      | A combined entry contains one shared rule and preserves local rule order.                                                      |
| Which repeated rule wins?                 | `routes.test.ts`      | A declaration repeated after a competing color wins. Two files using the same relative image name still load different images. |
| Do source lines survive?                  | `routes.test.ts`      | Decoded theme, style, and variant locations match the original file in both naming modes.                                      |
| Can other builds reuse a child?           | `rebuild.test.ts`     | After unrelated styles and a large fixture, the original entry produces identical CSS.                                         |
| Can an edit reach a running page?         | `server.browser.ts`   | Chromium keeps user input through updates, a syntax error, recovery, and stylesheet removal.                                   |
| Does a real component render correctly?   | `upstream.browser.ts` | Reference images cover standalone pages, server-rendered React, and browser-rendered React.                                    |

The Playwright tests and explicit WebKit tests share [style edits](../tests/styleEdits.ts), [asset navigation](../tests/routeBrowser.ts), and [Solid deployment behavior](../tests/browser.ts). Browser processes do not contribute to unit coverage. See [upstream testing](upstream-testing.md) for setup and coverage limits.

### Documentation and packed-package checks

The documentation tests read the fenced examples with Bun's Markdown parser. They compile the HTML quick start and macro example and resolve links against files and heading IDs. These checks catch differences between the instructions a reader copies and the smaller fixtures used by compiler tests.

Run `bun run test:consumer` to inspect the package archive, install it in two projects outside this checkout, and type-check and execute their imports. The first uses Bun declarations `1.4.5`. The second uses `1.5.0` and imports the Solid plugin. Both enable `exactOptionalPropertyTypes`. To reproduce a consumer manually, start outside this checkout. Use an empty project with Bun's isolated linker. Package the plugin with `bun pm pack`, copy the archive, `tests/fixtures/consumer.ts`, and `tests/fixtures/shared.css.ts` into that project, and run the following commands there.

```sh
bun add ./earthlings-vanilla-extract-plugin-bun-0.1.0.tgz @vanilla-extract/css@1.21.3
bun run ./consumer.ts
```

| Consumer assertion                     | Regression it detects                                                 |
| -------------------------------------- | --------------------------------------------------------------------- |
| Read the route CSS from a real build   | The adapter lives in a different package instance from the style API. |
| Load the public rule plugin            | The package omits a subpath or its supporting source.                 |
| Import the generated precompile output | A worker path, factory import, or stylesheet is missing.              |
| Import a style at runtime              | The application store never receives the registered rule.             |

The CSS engine is a required peer. Each optional vanilla-extract peer has the same declared range as its local development dependency. The package test enforces that alignment.

## Mock Build Pattern

Several test files use a "mock build" pattern to test plugin internals without running `Bun.build()`. The mock build object captures `onLoad`/`onResolve` handler registrations, allowing tests to:

1. Call `plugin.setup(mockBuild)` to register handlers.
2. Inspect the registered filters and namespaces.
3. Invoke callbacks directly with controlled inputs.

This pattern is used in `plugin-internals.test.ts`, `hmr-integration.test.ts`, and `index.concurrent.test.ts`.

## Temporary Directory Management

Tests that write to the filesystem follow a consistent pattern:

1. **Creation**: UUID-suffixed paths via `uniqueOutdir(prefix)` or inline `crypto.randomUUID().slice(0, 8)`.
2. **Cleanup**: `afterEach` or `finally` blocks with `rm(dir, { recursive: true, force: true })`.
3. **Process cleanup** removes only the current runner's directories at exit.

The UUID suffix is critical because `rerunEach = 3` runs each test three times. Without unique paths, the second and third runs would collide with artifacts from the first.

## Coverage Approach

Run `bun run test:coverage` for a full suite followed by an independent LCOV inventory check. The second process requires an exact match with all `src/**/*.ts` files and enforces 90% for functions and lines. Bun's test configuration also sets the statement threshold. The reporter includes neither test lines nor evaluated `blob:` sources.

[Lifecycle tests](../tests/lifecycle.test.ts) run the real worker request processor and development graph in process. The IPC and browser suites verify actual delivery separately. [Visitor tests](../tests/rule-visitors.test.ts) run local rules on Oxc syntax trees. Keep the CLI rule tests because they supply Bun's actual scope resolution and fixes.

The test suite covers the following layers.

1. **Unit tests** (concurrent) cover individual module functions with fast, isolated assertions.
2. **Integration tests** compile real `.css.ts` fixtures through the full pipeline, verifying that modules work together correctly.
3. **End-to-end tests** (`plugin.test.ts`) run actual `Bun.build()` calls with the plugin registered, verifying the complete production build flow.
4. **Error path tests** verify that failures produce structured errors (`CompilationError`) with diagnostic metadata, not crashes or hangs.
5. **Edge case tests** cover boundary conditions (empty inputs, missing files, invalid JSON, concurrent crashes, idle worker deaths).

### Choosing the right assertion

```mermaid
flowchart TD
  Q["What can break?"] -->|Binding identity| AST["Parse the transformed call"]
  Q -->|Runtime values| Live["Import and invoke the function"]
  Q -->|Output assets| Build["Inspect the real Bun build"]
  Q -->|Rendered selectors| Browser["Compare computed styles in Chromium and WebKit"]
  Q -->|Resource lifetime| Crash["Observe failure and the next task"]
```

## Running Tests

```bash
# Full suite with coverage
bun test

# Single file
bun test tests/compiler.test.ts

# Pattern match
bun test --test-name-pattern "compileProd"

# Type check
bun typecheck

# Lint
bun lint
```

Run `bun run setup:solid` before checking or testing the Solid application. Run `bun run test:upstream` and `bun run test:browser` separately. On Bun `1.4.5`, pass the path to a lint-capable Bun executable as `BUN_LINT` to run the local rule cases. A skipped lint suite does not establish rule compatibility.

See [packed-package checks](#documentation-and-packed-package-checks) for declaration version coverage, the [application guide](applications.md#try-solid-with-the-plugin) for the browser suite and the [native checks](performance.md#optional-rust-labels) for the optional compiler.
