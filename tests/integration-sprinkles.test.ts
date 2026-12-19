/**
 * @file Integration tests for @vanilla-extract/sprinkles feature coverage.
 *
 * Verifies that the plugin correctly compiles `.css.ts` files using
 * `defineProperties`, `createSprinkles`, `createMapValueFn`, and
 * `createNormalizeValueFn` through both compilation pipelines.
 *
 * Sequential test file — manages a shared WorkerPool instance.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { compileDev, compileProd } from '../src/compiler'
import type { WorkerPool } from '../src/workerPool'
import { compileOpts, withWorkerPool } from './test-helpers'

const SPRINKLES_FIXTURE = 'sprinkles.css.ts'

describe('integration: @vanilla-extract/sprinkles', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  describe('createSprinkles function', () => {
    test('compileDev: sprinkles is a callable function', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(typeof result.exports['sprinkles']).toBe('function')
    })

    test('compileDev: unconditional property returns classname', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))
      const sprinkles = result.exports['sprinkles'] as (props: Record<string, unknown>) => string

      const className = sprinkles({ textAlign: 'center' })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: conditional property with object syntax returns classname', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))
      const sprinkles = result.exports['sprinkles'] as (props: Record<string, unknown>) => string

      const className = sprinkles({ display: { mobile: 'block', desktop: 'flex' } })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: responsive array syntax returns classname', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))
      const sprinkles = result.exports['sprinkles'] as (props: Record<string, unknown>) => string

      const className = sprinkles({ display: ['block', 'flex', 'grid'] })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: shorthand property returns classname', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))
      const sprinkles = result.exports['sprinkles'] as (props: Record<string, unknown>) => string

      const className = sprinkles({ paddingY: 'medium' })
      expect(typeof className).toBe('string')
      expect(className.length).toBeGreaterThan(0)
    })

    test('compileDev: sprinkles.properties is a Set with expected entries', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))
      const sprinkles = result.exports['sprinkles'] as { properties: Set<string> }

      expect(sprinkles.properties).toBeInstanceOf(Set)
      expect(sprinkles.properties.has('textAlign')).toBe(true)
      expect(sprinkles.properties.has('fontWeight')).toBe(true)
      expect(sprinkles.properties.has('display')).toBe(true)
      expect(sprinkles.properties.has('paddingTop')).toBe(true)
      expect(sprinkles.properties.has('paddingBottom')).toBe(true)
      expect(sprinkles.properties.has('paddingY')).toBe(true)
      expect(sprinkles.properties.has('cursor')).toBe(true)
    })
  })

  describe('pre-composed sprinkle exports', () => {
    test('compileDev: pre-composed exports are strings', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(typeof result.exports['preComposed']).toBe('string')
      expect(typeof result.exports['withShorthand']).toBe('string')
      expect(typeof result.exports['responsiveArray']).toBe('string')
    })
  })

  describe('utility functions', () => {
    test('compileDev: normalizeResponsiveValue is a function', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(typeof result.exports['normalizeResponsiveValue']).toBe('function')
    })

    test('compileDev: mapResponsiveValue is a function', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(typeof result.exports['mapResponsiveValue']).toBe('function')
    })
  })

  describe('CSS output', () => {
    test('compileDev: CSS contains @media rules from responsive conditions', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(result.css).toContain('@media')
      expect(result.css).toContain('min-width: 768px')
      expect(result.css).toContain('min-width: 1024px')
    })

    test('compileDev: CSS contains @layer from layered properties', async () => {
      const result = await compileDev(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(result.css).toContain('@layer')
      expect(result.css).toContain('sprinkles-layer')
    })

    test('compileProd: CSS contains expected property declarations', async () => {
      const result = await compileProd(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(result.css).toContain('text-align')
      expect(result.css).toContain('font-weight')
      expect(result.css).toContain('display')
      expect(result.css).toContain('@media')
      expect(result.css).toContain('@layer')
    })

    test('compileProd: sprinkles fixture serializes successfully', async () => {
      const result = await compileProd(pool, compileOpts(SPRINKLES_FIXTURE))

      expect(result.jsSource).toContain('export')
      expect(result.jsSource).toContain('sprinkles')
      expect(result.css).toBeTruthy()
    })
  })
})
