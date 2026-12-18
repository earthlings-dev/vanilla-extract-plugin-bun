/**
 * Tests for compile-time macro functions (theme token resolution and CSS computation).
 *
 * These tests validate the macro implementations directly by calling them as
 * regular functions. In production, macros execute at bundle time via Bun's
 * `with { type: 'macro' }` import attribute (or the plugin's `macros` option),
 * and their return values are inlined as static literals in the output. Since
 * macros are pure functions that return JSON-compatible values, they can be
 * tested without any bundler infrastructure.
 *
 * This is a concurrent test file (*.concurrent.test.ts) because all macro
 * functions are stateless and pure -- no shared mutable state or filesystem
 * side effects.
 *
 * @see src/macros/theme.ts — token() and tokens() implementations
 * @see src/macros/css.ts — typeScale(), spacingScale(), and mixColors() implementations
 */

import { describe, expect, test } from 'bun:test'

import { mixColors, spacingScale, typeScale } from '../src/macros/css'
import { token, tokens } from '../src/macros/theme'

const OKLCH_BRAND_PRIMARY = 'oklch(0.7 0.15 250)'

describe('macros/theme', () => {
  // Simulates a design token JSON file. In real usage, this would be imported
  // from a JSON file (e.g., `import designTokens from './tokens.json'`).
  // The macro receives it as a plain object at bundle time.
  const designTokens = {
    color: {
      brand: {
        primary: OKLCH_BRAND_PRIMARY,
        secondary: '#10b981',
      },
      surface: {
        base: '#ffffff',
      },
    },
    spacing: {
      sm: '4px',
      md: '8px',
      lg: '16px',
    },
  }

  describe('token', () => {
    test('resolves a simple path', () => {
      // Single-level dot path into the token object
      expect(token(designTokens, 'spacing.sm')).toBe('4px')
    })

    test('resolves a nested path', () => {
      // Multi-level dot path traversal (3 levels deep)
      expect(token(designTokens, 'color.brand.primary')).toBe(OKLCH_BRAND_PRIMARY)
    })

    test('throws on invalid path', () => {
      // Build-time validation: catches missing tokens during bundling, not at runtime
      expect(() => token(designTokens, 'color.nonexistent.value')).toThrow('Token not found')
    })

    test('throws on non-primitive result', () => {
      // Macros must return JSON-compatible primitives. Resolving to an object
      // (the entire 'color.brand' subtree) is an error because it can't be
      // meaningfully inlined as a CSS value.
      expect(() => token(designTokens, 'color.brand')).toThrow('non-primitive')
    })

    test('converts numbers to strings', () => {
      // Numeric token values are coerced to strings so they can be used
      // directly as CSS values (e.g., font-size, z-index)
      const tokens = { size: 16 }
      expect(token(tokens, 'size')).toBe('16')
    })
  })

  describe('tokens', () => {
    test('resolves multiple tokens at once', () => {
      // Batch resolution: maps output keys to dot-paths, returns a flat object.
      // Useful for passing multiple resolved tokens to style() or createTheme().
      const result = tokens(designTokens, {
        primary: 'color.brand.primary',
        bg: 'color.surface.base',
      })

      expect(result).toEqual({
        primary: OKLCH_BRAND_PRIMARY,
        bg: '#ffffff',
      })
    })

    test('resolves empty mapping', () => {
      // Edge case: no tokens requested should return an empty object, not throw
      const result = tokens(designTokens, {})
      expect(result).toEqual({})
    })
  })
})

describe('macros/css', () => {
  describe('typeScale', () => {
    test('generates a modular type scale', () => {
      // With ratio=2 and midpoint at index 1 (floor(3/2)):
      //   sm: 16 * 2^(0-1) = 8px   (one step below base)
      //   md: 16 * 2^(1-1) = 16px  (midpoint = base size)
      //   lg: 16 * 2^(2-1) = 32px  (one step above base)
      const scale = typeScale({
        base: 16,
        ratio: 2,
        steps: ['sm', 'md', 'lg'],
      })

      expect(scale['sm']).toBe('8px')
      expect(scale['md']).toBe('16px')
      expect(scale['lg']).toBe('32px')
    })

    test('handles non-integer results', () => {
      // Non-power-of-2 ratios produce fractional pixel values.
      // The macro rounds to 2 decimal places for clean CSS output.
      const scale = typeScale({
        base: 16,
        ratio: 1.25,
        steps: ['sm', 'md', 'lg'],
      })

      // Fractional values should still produce valid CSS pixel values
      expect(scale['sm']).toMatch(/^\d+(\.\d+)?px$/)
      expect(scale['md']).toBe('16px')
      expect(scale['lg']).toMatch(/^\d+(\.\d+)?px$/)
    })
  })

  describe('spacingScale', () => {
    test('generates a spacing scale', () => {
      // Each multiplier is multiplied by the base unit (4px) to produce
      // a consistent spacing system: 4, 8, 12, 16, 24, 32
      const space = spacingScale({
        base: 4,
        multipliers: [1, 2, 3, 4, 6, 8],
      })

      expect(space).toEqual(['4px', '8px', '12px', '16px', '24px', '32px'])
    })

    test('handles empty multipliers', () => {
      // Edge case: no multipliers should return an empty array, not throw
      const space = spacingScale({ base: 4, multipliers: [] })
      expect(space).toEqual([])
    })
  })

  describe('mixColors', () => {
    test('returns first color at weight 0', () => {
      // weight=0 means 100% color1, 0% color2 -- should return color1 unchanged
      const result = mixColors('#ff0000', '#0000ff', 0)
      expect(result).toBe('#ff0000')
    })

    test('returns second color at weight 1', () => {
      // weight=1 means 0% color1, 100% color2 -- should return color2 unchanged
      const result = mixColors('#ff0000', '#0000ff', 1)
      expect(result).toBe('#0000ff')
    })

    test('mixes colors at weight 0.5', () => {
      // weight=0.5 is a 50/50 mix. Red (#ff0000) + Blue (#0000ff) at 50%
      // should produce a purple: R=128, G=0, B=128 → #800080
      const result = mixColors('#ff0000', '#0000ff', 0.5)
      expect(result).toMatch(/^#[0-9a-f]{6}$/)
      expect(result).toBe('#800080')
    })

    test('mixes black and white', () => {
      // 50/50 mix of black and white should produce medium gray (#808080).
      // This validates that all three channels (R, G, B) are interpolated
      // independently and correctly.
      const result = mixColors('#000000', '#ffffff', 0.5)
      expect(result).toBe('#808080')
    })
  })
})
