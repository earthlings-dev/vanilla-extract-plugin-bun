/**
 * Tests for the dual-mode compiler orchestrator (`src/compiler.ts`).
 *
 * Validates both compilation pipelines end-to-end against real `.css.ts`
 * fixture files:
 *
 * - **compileProd**: Full production pipeline (Worker-side bundle + evaluate +
 *   serialize). Asserts the result shape (`jsSource`, `css`, `serializedCss`,
 *   `watchFiles`), verifies virtual CSS imports appear in JS output, and
 *   checks that cross-file imports produce transitive dependency tracking.
 *
 * - **compileDev**: Dev pipeline (Worker-side bundle, main-thread evaluate).
 *   Asserts live exports are returned (including functions for recipes),
 *   verifies CSS text is produced, and checks cross-file dependency tracking.
 *
 * Also tests error handling:
 * - `evaluateInMainThread` rejection for code that throws during evaluation
 * - `CompilationError` construction from Worker error payloads
 * - Worker-level errors for nonexistent files
 *
 * This is a sequential test file (not `*.concurrent.test.ts`) because it
 * manages a shared WorkerPool instance across all tests, created in
 * `beforeAll` and terminated in `afterAll`.
 *
 * @module tests/compiler.test
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { compileDev, compileProd } from '../src/compiler'
import { evaluateInMainThread } from '../src/evaluate'
import { CompilationError, type WorkerPool } from '../src/workerPool'
import { compileOpts, FIXTURE_BASIC, FIXTURE_SHARED, withWorkerPool } from './test-helpers'

const FIXTURE_ENV_VAR = 'env-var.css.ts'
const SOURCEMAP_URL_PREFIX = '/*# sourceMappingURL=data:application/json;base64,'
const COMPILE_PROD = 'compileProd'
const COMPILE_DEV = 'compileDev'

describe('compiler', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool
  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  // -- Production mode tests (full pipeline in Worker) --
  describe(COMPILE_PROD, () => {
    // Validates the complete ProdCompileResult shape and content
    test('returns jsSource, css, serializedCss, watchFiles for basic fixture', async () => {
      const result = await compileProd(pool, compileOpts(FIXTURE_SHARED))

      expect(typeof result.jsSource).toBe('string')
      expect(typeof result.css).toBe('string')
      expect(typeof result.serializedCss).toBe('string')
      expect(Array.isArray(result.watchFiles)).toBe(true)

      // jsSource should contain virtual CSS import
      expect(result.jsSource).toContain('vanilla-extract:virtual.css')
      // jsSource should have export statements
      expect(result.jsSource).toContain('export')
      // CSS should contain actual rules
      expect(result.css).toContain('padding')
    })

    // Cross-file imports: basic.css.ts imports from theme.css.ts and shared.css.ts.
    // Verifies that Bun.build resolves transitive dependencies and watchFiles
    // includes more than just the entry file.
    test('handles cross-file imports (basic imports theme + shared)', async () => {
      const result = await compileProd(pool, compileOpts(FIXTURE_BASIC))

      expect(result.css).toContain('display')
      expect(result.css).toContain('flex')
      // watchFiles should include transitive dependencies
      expect(result.watchFiles.length).toBeGreaterThan(1)
    })

    // Verifies that identOption 'short' produces valid output (minimal hashed classnames)
    test('produces short classnames with identOption short', async () => {
      const result = await compileProd(pool, compileOpts(FIXTURE_SHARED, 'short'))

      expect(result.jsSource).toBeTruthy()
      expect(result.css).toBeTruthy()
    })

    test('encodes compressed CSS in virtual import URL', async () => {
      const result = await compileProd(pool, compileOpts('large.css.ts'))

      expect(result.serializedCss.startsWith('#')).toBe(true)
      expect(result.jsSource).toContain(encodeURIComponent(result.serializedCss))
    })
  })

  // -- Dev mode tests (Worker bundles, main thread evaluates) --
  describe(COMPILE_DEV, () => {
    // Validates the DevCompileResult shape: live exports, CSS text, and watchFiles.
    // The 'sharedBox' export should be a string classname from shared.css.ts.
    test('returns live exports, css, and watchFiles', async () => {
      const result = await compileDev(pool, compileOpts(FIXTURE_SHARED))

      expect(typeof result.exports).toBe('object')
      expect(typeof result.css).toBe('string')
      expect(Array.isArray(result.watchFiles)).toBe(true)

      // Exports should contain the classname strings
      expect(typeof result.exports['sharedBox']).toBe('string')
      expect(result.css).toContain('padding')
    })

    // Recipes export runtime functions (not just string classnames).
    // This verifies that live function exports survive the dev pipeline,
    // which is the key reason dev mode evaluates on the main thread
    // rather than in a Worker (functions can't cross the IPC boundary).
    test('exports include functions for recipe fixtures', async () => {
      const result = await compileDev(pool, compileOpts('recipe.css.ts'))

      // Recipe exports a function (the recipe runtime function)
      expect(typeof result.exports['chipRecipe']).toBe('function')
      expect(result.css).toBeTruthy()
    })

    // Cross-file imports in dev mode: basic.css.ts imports theme + shared.
    // Verifies both classname exports and transitive dependency tracking.
    test('handles cross-file imports', async () => {
      const result = await compileDev(pool, compileOpts(FIXTURE_BASIC))

      expect(typeof result.exports['container']).toBe('string')
      expect(typeof result.exports['button']).toBe('string')
      expect(result.css).toContain('display')
      expect(result.watchFiles.length).toBeGreaterThan(1)
    })
  })

  // -- blob: URL evaluation with TypeScript syntax (B7) --
  describe('blob: URL TypeScript evaluation', () => {
    // Verifies that evaluateInMainThread accepts TypeScript syntax in the
    // bundled code. The File constructor uses a .ts extension which tells
    // Bun's module loader to parse as TypeScript.
    test('evaluates bundled code containing residual TS syntax', async () => {
      const tsCode = `
        const x: string = "hello";
        export default x;
      `
      const result = await evaluateInMainThread(tsCode, 'debug')
      expect(result.exports['default']).toBe('hello')
    })

    test('evaluates code with TypeScript type annotations', async () => {
      const tsCode = `
        interface Foo { bar: string }
        const obj: Foo = { bar: 'baz' };
        export const value = obj.bar;
      `
      const result = await evaluateInMainThread(tsCode, 'debug')
      expect(result.exports['value']).toBe('baz')
    })
  })

  // -- Error handling for main-thread evaluation --
  // evaluateInMainThread uses blob: URL import, which means thrown errors
  // during module evaluation surface as rejected promises.
  describe('evaluateInMainThread error path', () => {
    // Both standard Error throws and non-Error throws (bare strings) should
    // propagate with the original message text through the blob: URL import.
    test.each([
      {
        label: 'Error throw',
        code: 'throw new Error("intentional test error");',
        expected: 'intentional test error',
      },
      { label: 'non-Error throw', code: 'throw "string error";', expected: 'string error' },
    ])('rejects with message for $label', async ({ code, expected }) => {
      const err = await evaluateInMainThread(code, 'debug').catch((e: unknown) => e)
      expect((err as Error).message).toContain(expected)
    })
  })

  // -- CompilationError type tests --
  // CompilationError is a structured error type that carries file path and
  // build log metadata from Worker-side failures back to the main thread.
  describe('CompilationError', () => {
    // Full payload: all fields present including optional stack and buildLogs
    test('constructs from a WorkerErrorPayload', () => {
      const err = new CompilationError({
        message: 'Bundle failed',
        name: 'BundleError',
        stack: 'stack trace here',
        filePath: '/path/to/file.css.ts',
        buildLogs: [{ message: 'syntax error', level: 'error' }],
      })

      expect(err.message).toBe('Bundle failed')
      expect(err.name).toBe('BundleError')
      expect(err.stack).toBe('stack trace here')
      expect(err.filePath).toBe('/path/to/file.css.ts')
      expect(err.buildLogs).toEqual([{ message: 'syntax error', level: 'error' }])
    })

    // Minimal payload: only required fields (message, name, filePath)
    test('handles payload without stack or buildLogs', () => {
      const err = new CompilationError({
        message: 'Unknown error',
        name: 'Error',
        filePath: '/file.ts',
      })

      expect(err.message).toBe('Unknown error')
      expect(err.name).toBe('Error')
      expect(err.filePath).toBe('/file.ts')
      expect(err.buildLogs).toBeUndefined()
    })
  })

  describe('sourcemap option', () => {
    /**
     * Both compilation paths (Worker-side prod, main-thread dev) run the full
     * source map pipeline. Verifies the inline source map is present, valid v3
     * JSON, and lists at least one source file.
     */
    test.each([
      { label: COMPILE_PROD, compile: compileProd },
      { label: COMPILE_DEV, compile: compileDev },
    ])('$label includes inline source map when sourcemap: true', async ({ compile }) => {
      const result = await compile(pool, {
        ...compileOpts(FIXTURE_SHARED),
        sourcemap: true,
      })

      // CSS should contain inline sourceMappingURL
      expect(result.css).toContain(SOURCEMAP_URL_PREFIX)

      // Decode and validate the inline source map
      const prefix = SOURCEMAP_URL_PREFIX
      const start = result.css.indexOf(prefix) + prefix.length
      const end = result.css.indexOf(' */', start)
      const base64 = result.css.slice(start, end)

      const sourceMap = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as {
        mappings: string
        sources: string[]
        version: number
      }
      expect(sourceMap.version).toBe(3)
      expect(Array.isArray(sourceMap.sources)).toBe(true)
      expect(sourceMap.sources.length).toBeGreaterThan(0)
      expect(typeof sourceMap.mappings).toBe('string')
    })

    /** When `sourcemap: false`, no source map comment should appear in the CSS output. */
    test.each([
      { label: COMPILE_PROD, compile: compileProd },
      { label: COMPILE_DEV, compile: compileDev },
    ])('$label omits source map when sourcemap: false', async ({ compile }) => {
      const result = await compile(pool, {
        ...compileOpts(FIXTURE_SHARED),
        sourcemap: false,
      })

      expect(result.css).not.toContain('sourceMappingURL')
    })

    /**
     * When `sourcemap` is not provided at all, the default is no source map
     * (the plugin-level auto-detection from `build.config` is a separate concern).
     */
    test(`${COMPILE_PROD} omits source map when sourcemap is undefined`, async () => {
      const result = await compileProd(pool, compileOpts(FIXTURE_SHARED))

      expect(result.css).not.toContain('sourceMappingURL')
    })

    /**
     * Multi-file source map: `basic.css.ts` imports from `theme.css.ts` and
     * `shared.css.ts`. The source map's `sources` array should list all
     * contributing `.css.ts` files as relative paths, enabling DevTools to
     * attribute each CSS rule to the correct originating file.
     */
    test.each([
      { label: COMPILE_PROD, compile: compileProd },
      { label: COMPILE_DEV, compile: compileDev },
    ])('$label source map sources list originating .css.ts files', async ({ compile }) => {
      const result = await compile(pool, {
        ...compileOpts(FIXTURE_BASIC),
        sourcemap: true,
      })

      const prefix = SOURCEMAP_URL_PREFIX
      const start = result.css.indexOf(prefix) + prefix.length
      const end = result.css.indexOf(' */', start)
      const base64 = result.css.slice(start, end)

      const sourceMap = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as {
        sources: string[]
      }
      // At least the entry file should appear; transitive deps may also appear
      expect(sourceMap.sources.length).toBeGreaterThan(0)
      // Sources should be relative paths containing .css.ts
      for (const src of sourceMap.sources) {
        expect(src).toContain('.css.ts')
      }
    })

    /**
     * After the source map pipeline runs, all `ve:N:M` comment markers
     * must be stripped from the CSS output by `extractSourceMappings()`. If any
     * markers leak into the final CSS, they would be visible in browser DevTools
     * and would corrupt the CSS if Bun's native CSS pipeline tries to parse them.
     */
    test('source map CSS is clean (no comment markers)', async () => {
      const result = await compileProd(pool, {
        ...compileOpts(FIXTURE_SHARED),
        sourcemap: true,
      })

      // The final CSS (before the sourceMappingURL) should not contain any
      // residual /* ve:N:M */ comment markers
      const cssBeforeMap = result.css.split('/*# sourceMappingURL')[0] ?? ''
      expect(cssBeforeMap).not.toMatch(/\/\* ve:\d+:\d+ \*\//)
    })
  })

  // -- NODE_ENV define and custom env inlining (B9, B10) --
  describe('environment variable inlining', () => {
    test.each(['short', 'debug'] as const)(
      'keeps evaluation mode independent of %s identifiers',
      async (identOption) => {
        const options = compileOpts(FIXTURE_ENV_VAR, identOption)
        for (const compile of [compileProd, compileDev]) {
          for (const development of [true, false]) {
            const result = await compile(pool, { ...options, development })
            expect(result.css).toContain(development ? 'red' : 'black')
            expect(result.css).not.toContain(development ? 'black' : 'red')
          }
        }
        expect((await compileDev(pool, options)).css).toContain('red')
        expect((await compileProd(pool, options)).css).toContain('black')
      },
    )

    // Verifies that the custom `env` option inlines environment variables into
    // the inner Bun.build as `define` entries, replacing `process.env.CUSTOM_COLOR`.
    test('custom env option inlines environment variables', async () => {
      const result = await compileProd(pool, {
        ...compileOpts(FIXTURE_ENV_VAR),
        env: { CUSTOM_COLOR: 'green' },
      })

      // The customEnvBox style uses process.env.CUSTOM_COLOR ?? 'blue'.
      // With env: { CUSTOM_COLOR: 'green' }, it should produce color: green.
      expect(result.css).toContain('green')
    })

    // Verifies that without the custom env option, the fallback value is used.
    test('custom env box uses fallback when env option is not set', async () => {
      const result = await compileProd(pool, compileOpts(FIXTURE_ENV_VAR))

      // Without env option, process.env.CUSTOM_COLOR is undefined → ?? 'blue'
      expect(result.css).toContain('blue')
    })
  })

  // -- Debug ID injection skip for identOption: 'short' --
  describe('identOption short skips debug IDs', () => {
    // Verifies that identOption 'short' skips the debug ID transform entirely --
    // the bundled output should not contain the variable name as a debug ID string.
    test('short identOption bundle does not contain debug ID strings', async () => {
      const result = await pool.bundle(compileOpts(FIXTURE_SHARED, 'short'))

      // In debug mode, the bundled code would contain "sharedBox" as a debug ID string.
      // In short mode, the debug ID transform is skipped entirely.
      expect(result.bundledCode).not.toContain('"sharedBox"')
    })
  })

  // -- Worker-level compilation errors --
  // When the Worker subprocess encounters a build failure (e.g., missing file),
  // it sends a structured error payload back via IPC which gets rethrown as
  // a CompilationError on the main thread.
  describe('compilation error from worker', () => {
    // Attempting to compile a nonexistent file should produce a CompilationError
    // with the file path preserved for diagnostic purposes.
    test('rejects with CompilationError for invalid file', async () => {
      try {
        await compileProd(pool, compileOpts('nonexistent.css.ts'))
        expect(true).toBe(false) // should not reach here
      } catch (err) {
        expect(err).toBeInstanceOf(CompilationError)
        expect((err as CompilationError).filePath).toContain('nonexistent.css.ts')
      }
    })
  })
})
