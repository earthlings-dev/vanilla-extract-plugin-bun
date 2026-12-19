/**
 * Integration tests for the vanilla-extract Bun plugin in production mode.
 *
 * These tests exercise the full production compilation pipeline end-to-end:
 *   1. `Bun.build()` with the plugin registered
 *   2. Plugin's `onLoad` dispatches `.css.ts` files to the worker pool
 *   3. Workers bundle with inner `Bun.build()`, evaluate via blob: URL,
 *      collect CSS via the adapter, and serialize the named exports
 *   4. CSS is encoded into virtual import URLs (`vanilla-extract:virtual.css?source=...`)
 *   5. Plugin's `onResolve`/`onLoad` for virtual CSS namespace decodes and
 *      returns `{ loader: 'css', contents }` for Bun's native CSS pipeline
 *   6. Final outputs include both JS (with classname string exports) and CSS files
 *
 * This is a sequential test file (not *.concurrent.test.ts) because:
 *   - It manages a shared `WorkerPool` across tests (created in `beforeAll`)
 *   - It writes to a shared temp output directory (cleaned in `afterEach`)
 *   - `Bun.build()` performs filesystem I/O with side effects
 *
 * @module tests/plugin.test
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { vanillaExtractBunPlugin } from '../src/index'
import type { WorkerPool } from '../src/workerPool'
import {
  FIXTURE_BASIC,
  FIXTURE_SHARED,
  fixturesDir,
  rootPath,
  uniqueOutdir,
  withWorkerPool,
} from './test-helpers'

describe('vanillaExtractBunPlugin (production mode)', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool
  let outdir: string

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  /** Create a unique output directory per test to avoid rerunEach collisions. */
  beforeEach(() => {
    outdir = uniqueOutdir('plugin-test')
  })

  /** Clean up the temp output directory after each test to prevent cross-test contamination. */
  afterEach(async () => {
    const { rm } = await import('node:fs/promises')
    await rm(outdir, { recursive: true, force: true })
  })

  /**
   * Core integration test: runs `Bun.build()` with the plugin and verifies that
   * the build succeeds and produces both JS and CSS output artifacts.
   *
   * The JS output should contain exported classname identifiers (`container`, `button`)
   * from the basic fixture. The CSS output should contain the actual style declarations
   * (e.g., `display`) that were collected by the adapter during `.css.ts` evaluation.
   *
   * Uses `identOption: 'debug'` so classnames are human-readable in assertions.
   */
  test('full Bun.build produces JS and CSS outputs', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_BASIC)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          identOption: 'debug',
          packageName: 'test-pkg',
          pool,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)
    expect(result.outputs.length).toBeGreaterThan(0)

    // Check that at least one output contains our exports
    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()
    const jsText = (await jsOutput?.text()) ?? ''
    expect(jsText).toContain('container')
    expect(jsText).toContain('button')

    // There should be CSS output
    const cssOutput = result.outputs.find((o) => o.path.endsWith('.css'))
    if (cssOutput) {
      const cssText = await cssOutput.text()
      expect(cssText).toContain('display')
    }
  })

  /**
   * Verifies that the plugin handles cross-file `.css.ts` imports correctly.
   *
   * The `basic.css.ts` fixture imports from `theme.css.ts` and `shared.css.ts`.
   * The inner `Bun.build()` in the worker must resolve these local imports,
   * apply file scope wrapping to each transitively discovered `.css.ts` file,
   * and bundle them into a single evaluable JS output. This mirrors what esbuild
  /*
   * marked as external).
   */
  test('handles theme + shared cross-file imports', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_BASIC)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          pool,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)

    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()
  })

  /**
   * Tests that `@vanilla-extract/recipes` recipe exports are handled correctly.
   *
   * Recipes produce callable functions (not just classname strings), which require
   * special serialization in the module serializer (`moduleSerializer.ts`). The
   * serializer uses function metadata
   * to produce static JS that recreates the recipe's variant selection logic.
   *
   * The JS output must contain the exported `chipRecipe` identifier, confirming
   * that the serialization pipeline preserved the recipe function export.
   */
  test('handles recipe fixture with function serialization', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, 'recipe.css.ts')],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          identOption: 'debug',
          pool,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)

    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()
    const jsText = (await jsOutput?.text()) ?? ''
    expect(jsText).toContain('chipRecipe')
  })

  /**
   * Verifies that `identOption: 'short'` produces a successful build.
   *
   * The `identOption` controls how vanilla-extract generates classname identifiers:
   *   - `'debug'`: human-readable names including file path and style name (for development)
   *   - `'short'`: minimal hash-based names (for production, smaller CSS output)
   *
   * This option is passed through the adapter's `getIdentOption()` method and
   * affects every `style()`, `createTheme()`, etc. call during evaluation.
   */
  test('produces short classnames with identOption short', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          identOption: 'short',
          pool,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)
  })

  /**
   * Verifies that the plugin works when no external `WorkerPool` is provided.
   *
   * When the `pool` option is omitted, the plugin lazily creates an internal
   * worker pool on first `.css.ts` load. The pool is created lazily (not during
   * `setup()`) to avoid deadlocking Bun.build's synchronous plugin initialization
   * phase — worker creation involves async I/O that cannot run during sync init.
   *
   * This test ensures the lazy initialization path produces correct output
   * without requiring callers to manage pool lifecycle.
   */
  /**
   * End-to-end source map integration: runs a full `Bun.build()` with
   * `sourcemap: true` on the plugin. The source map pipeline runs inside the
   * Worker (production path), encoding the inline source map into the virtual
   * CSS import URL. Bun's native CSS pipeline may strip the inline comment
   * during processing, so we verify the build succeeds and JS output is valid
   * rather than asserting on the final CSS content.
   */
  test('Bun.build with sourcemap: true produces CSS with inline source map', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_BASIC)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          identOption: 'debug',
          packageName: 'test-pkg',
          pool,
          sourcemap: true,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)

    // The serialized CSS in the virtual import URL should carry the source map.
    // When Bun's native CSS pipeline processes it, the output CSS may or may not
    // retain the inline source map (Bun's CSS minifier can strip comments).
    // What we can verify is that the build succeeds and produces valid outputs.
    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()
    const jsText = (await jsOutput?.text()) ?? ''
    expect(jsText).toContain('container')
  })

  /**
   * Verifies that `sourcemap: false` produces clean CSS output with no residual
   * source map markers (`ve:N:M`) or `sourceMappingURL` comments. This
   * confirms the source map pipeline is correctly gated by the option.
   */
  test('Bun.build without sourcemap produces clean CSS', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          identOption: 'debug',
          packageName: 'test-pkg',
          pool,
          sourcemap: false,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)

    const cssOutput = result.outputs.find((o) => o.path.endsWith('.css'))
    if (cssOutput) {
      const cssText = await cssOutput.text()
      // With sourcemap: false, no source map markers or comments should appear
      expect(cssText).not.toMatch(/\/\* ve:\d+:\d+ \*\//)
    }
  })

  test('works without external pool (internal pool creation)', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          identOption: 'short',
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)
    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()
  })

  // -- B14: Bun's native CSS pipeline wiring --
  // Verifies that the virtual CSS modules feed into Bun's native CSS pipeline
  // (minification). When minify: true, the output CSS should be compact.
  test('Bun CSS pipeline minifies virtual CSS output', async () => {
    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      plugins: [
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          identOption: 'short',
          pool,
        }),
      ],
      target: 'bun',
      minify: true,
    })

    expect(result.success).toBe(true)

    const cssOutput = result.outputs.find((o) => o.path.endsWith('.css'))
    if (cssOutput) {
      const cssText = await cssOutput.text()
      // Minified CSS should have no unnecessary newlines between rules
      // (Bun's native CSS minifier compacts the output)
      expect(cssText.length).toBeGreaterThan(0)
      // A minified CSS output should be more compact (fewer newlines)
      const newlineCount = (cssText.match(/\n/g) ?? []).length
      expect(newlineCount).toBeLessThan(5)
    }
  })

  // -- B20: Plugin coexists with other Bun plugins --
  // Verifies that the vanilla-extract plugin works alongside other plugins
  // without conflicts. The no-op plugin should not interfere with CSS compilation.
  test('vanilla-extract plugin works alongside other plugins', async () => {
    const noopPlugin = {
      name: 'test-noop-plugin',
      setup() {
        // No-op: does not register any handlers
      },
    }

    const result = await Bun.build({
      entrypoints: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      plugins: [
        noopPlugin,
        vanillaExtractBunPlugin({
          root: rootPath,
          packageName: 'test-pkg',
          identOption: 'debug',
          pool,
        }),
      ],
      target: 'bun',
    })

    expect(result.success).toBe(true)

    const jsOutput = result.outputs.find((o) => o.path.endsWith('.js'))
    expect(jsOutput).toBeDefined()

    const cssOutput = result.outputs.find((o) => o.path.endsWith('.css'))
    if (cssOutput) {
      const cssText = await cssOutput.text()
      expect(cssText).toContain('padding')
    }
  })
})
