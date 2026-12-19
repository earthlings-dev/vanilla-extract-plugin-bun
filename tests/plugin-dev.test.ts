/**
 * @file Dev mode plugin tests.
 *
 * Tests the dev-mode compilation pipeline (`compileDev`) end-to-end by driving
 * it with a real {@link WorkerPool}. Dev mode differs from production mode in
 * that it:
 *   1. Bundles `.css.ts` files in a worker subprocess via `Bun.build`.
 *   2. Evaluates the bundled code in the **main thread** (not the worker) via
 *      blob: URL import, so that live JS values -- including callable functions
 *      like recipe variants -- are returned directly.
 *   3. Returns `{ exports, css }` instead of serialized JS source.
 *
 * We call `compileDev` directly rather than going through the Bun plugin's
 * `onLoad` handler because `Bun.plugin` runtime mode cannot be exercised inside
 * a `Bun.build` test context. This approach validates the core dev pipeline
 * (worker bundling + main-thread evaluation + CSS collection) in isolation.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { compileDev } from '../src/compiler'
import type { WorkerPool } from '../src/workerPool'
import { compileOpts, FIXTURE_SHARED, withWorkerPool } from './test-helpers'

describe('dev mode pipeline', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  /** Verifies that dev mode returns live string-typed class name exports (not serialized JS source). */
  test('returns object exports with string classnames', async () => {
    const result = await compileDev(pool, compileOpts(FIXTURE_SHARED))

    expect(typeof result.exports['sharedBox']).toBe('string')
    expect((result.exports['sharedBox'] as string).length).toBeGreaterThan(0)
  })

  /** Confirms that CSS is captured by the adapter during evaluation and returned in the result. */
  test('CSS is collected and available', async () => {
    const result = await compileDev(pool, compileOpts(FIXTURE_SHARED))

    expect(result.css).toContain('padding')
    expect(result.css).toContain('box-sizing')
  })

  /**
   * Validates the createThemeContract/createTheme pattern in dev mode:
   * - `vars` should be a nested object of CSS variable references (`var(--...)`).
   * - `lightTheme` and `darkTheme` should be string class names that, when applied
   *   to a DOM element, set the CSS custom properties defined by the contract.
   */
  test('theme fixture exports theme contract and theme classnames', async () => {
    const result = await compileDev(pool, compileOpts('theme.css.ts'))

    // vars should be an object with CSS variable references
    expect(typeof result.exports['vars']).toBe('object')
    const vars = result.exports['vars'] as Record<string, Record<string, string>>
    const color = vars['color']
    expect(color).toBeDefined()
    if (!color) return

    expect(typeof color['primary']).toBe('string')
    expect(color['primary']).toMatch(/^var\(--/)

    // Theme classnames should be strings
    expect(typeof result.exports['lightTheme']).toBe('string')
    expect(typeof result.exports['darkTheme']).toBe('string')
  })

  /**
   * Validates that @vanilla-extract/recipes `recipe()` exports are returned as
   * callable functions in dev mode -- not serialized strings. This is a key
   * advantage of dev mode over production: recipe functions remain live and can
   * be invoked with variant arguments to resolve compound class names at runtime.
   */
  test('recipe fixture exports a callable function', async () => {
    const result = await compileDev(pool, compileOpts('recipe.css.ts'))

    const chipRecipe = result.exports['chipRecipe'] as (...args: unknown[]) => string
    expect(typeof chipRecipe).toBe('function')

    // Calling the recipe should return a classname string
    const className = chipRecipe({ color: 'primary', size: 'md' })
    expect(typeof className).toBe('string')
    expect(className.length).toBeGreaterThan(0)
  })

  /**
   * Validates that concurrent compileDev calls produce correctly isolated results.
   * Even though main-thread evaluation is serialized behind a queue (to protect
   * the vanilla-extract adapter's global state), the final exports and CSS for
   * each file must be independent -- no cross-contamination between evaluations.
   */
  test('sequential evaluations produce correct isolated results', async () => {
    const [r1, r2] = await Promise.all([
      compileDev(pool, compileOpts(FIXTURE_SHARED)),
      compileDev(pool, compileOpts('theme.css.ts')),
    ])

    // Each result should have its own exports
    expect(r1.exports['sharedBox']).toBeDefined()
    expect(r2.exports['vars']).toBeDefined()

    // CSS should be different
    expect(r1.css).not.toBe(r2.css)
  })
})
