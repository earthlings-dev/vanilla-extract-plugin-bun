/**
 * @file Integration tests for @vanilla-extract/recipes advanced features.
 *
 * Verifies that the plugin correctly compiles `.css.ts` files using the full
 * `recipe()` API surface: compoundVariants, boolean variants, string/array
 * base classes, `.variants()`, and `.classNames`.
 *
 * Sequential test file — manages a shared WorkerPool instance.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { compileDev, compileProd } from '../src/compiler'
import type { WorkerPool } from '../src/workerPool'
import { compileOpts, withWorkerPool } from './test-helpers'

const RECIPE_ADVANCED = 'recipe-advanced.css.ts'
const BUTTON_RECIPE = 'buttonRecipe'
const CARD_RECIPE = 'cardRecipe'

describe('integration: @vanilla-extract/recipes advanced features', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  describe('buttonRecipe with compoundVariants and boolean variants', () => {
    test('compileDev: buttonRecipe is a callable function', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as (...args: unknown[]) => string

      expect(typeof buttonRecipe).toBe('function')
    })

    test('compileDev: calling with no args applies defaultVariants', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as (opts?: Record<string, unknown>) => string

      const className = buttonRecipe()
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: calling with specific variants returns classname', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as (opts?: Record<string, unknown>) => string

      const className = buttonRecipe({ size: 'small', variant: 'primary' })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: boolean variant with true key works', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as (opts?: Record<string, unknown>) => string

      const className = buttonRecipe({ rounded: true })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: .variants() returns variant group names', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as { variants: () => string[] }

      const variantNames = buttonRecipe.variants()
      expect(Array.isArray(variantNames)).toBe(true)
      expect(variantNames).toContain('size')
      expect(variantNames).toContain('variant')
      expect(variantNames).toContain('rounded')
    })

    test('compileDev: .classNames exposes base and variant classnames', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const buttonRecipe = result.exports[BUTTON_RECIPE] as {
        classNames: {
          base: string
          variants: Record<string, Record<string, string>>
        }
      }

      expect(typeof buttonRecipe.classNames.base).toBe('string')
      expect(typeof buttonRecipe.classNames.variants['size']?.['small']).toBe('string')
      expect(typeof buttonRecipe.classNames.variants['rounded']?.['true']).toBe('string')
    })
  })

  describe('cardRecipe with array base', () => {
    test('compileDev: cardRecipe is callable and returns classname', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const cardRecipe = result.exports[CARD_RECIPE] as (opts?: Record<string, unknown>) => string

      expect(typeof cardRecipe).toBe('function')
      const className = cardRecipe()
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: cardRecipe accepts elevation variant', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))
      const cardRecipe = result.exports[CARD_RECIPE] as (opts?: Record<string, unknown>) => string

      const className = cardRecipe({ elevation: 'high' })
      expect(typeof className).toBe('string')
    })
  })

  describe('CSS output', () => {
    test('compileDev: CSS contains compound variant styles', async () => {
      const result = await compileDev(pool, compileOpts(RECIPE_ADVANCED))

      expect(result.css).toContain('text-transform')
    })

    test('compileProd: recipe fixture compiles and serializes successfully', async () => {
      const result = await compileProd(pool, compileOpts(RECIPE_ADVANCED))

      expect(result.jsSource).toContain(BUTTON_RECIPE)
      expect(result.jsSource).toContain(CARD_RECIPE)
      expect(result.css).toBeTruthy()
      expect(result.jsSource).toContain('export')
    })
  })
})
