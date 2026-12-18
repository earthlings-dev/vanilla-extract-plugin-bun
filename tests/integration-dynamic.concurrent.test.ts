/**
 * @file Integration tests for @vanilla-extract/dynamic.
 *
 * `@vanilla-extract/dynamic` provides runtime utilities for assigning CSS
 * variable values. These functions do not go through the plugin's compilation
 * pipeline — they operate on the CSS variable references produced at build
 * time. This file tests them as pure functions.
 *
 * Concurrent test file — all tests are stateless and safe to run in parallel.
 */

import { describe, expect, test } from 'bun:test'

import { assertVarName } from '@vanilla-extract/css'
import { assignInlineVars, setElementVars } from '@vanilla-extract/dynamic'

import { document } from './happydom'

const COLOR_PRIMARY = '--color-primary'
const INVALID_VAR_NAME = 'Invalid variable name'

describe('integration: @vanilla-extract/dynamic', () => {
  describe('assignInlineVars — flat record overload', () => {
    test('returns style object with CSS variable assignments', () => {
      const result = assignInlineVars({
        [COLOR_PRIMARY]: 'blue',
        '--spacing': '8px',
      })

      expect(result[COLOR_PRIMARY]).toBe('blue')
      expect(result['--spacing']).toBe('8px')
    })

    test('omits null and undefined values', () => {
      const result = assignInlineVars({
        '--defined': 'red',
        '--empty': null,
        '--undef': undefined,
      })

      expect(result['--defined']).toBe('red')
      expect('--empty' in result).toBe(false)
      expect('--undef' in result).toBe(false)
    })
  })

  describe('assignInlineVars — contract overload', () => {
    test('maps contract leaf paths to CSS variable assignments', () => {
      // Simulate a theme contract shape (what createThemeContract returns).
      // Contract leaf values must match the `var(--${string})` template literal type.
      const contract = {
        color: { primary: 'var(--color-primary)' as `var(--${string})` },
        spacing: { small: 'var(--spacing-small)' as `var(--${string})` },
      }

      const result = assignInlineVars(contract, {
        color: { primary: 'blue' },
        spacing: { small: '4px' },
      })

      expect(result[COLOR_PRIMARY]).toBe('blue')
      expect(result['--spacing-small']).toBe('4px')
    })
  })

  describe('setElementVars', () => {
    test('sets CSS custom properties on a DOM element', () => {
      const el = document.createElement('div')

      setElementVars(el, {
        [COLOR_PRIMARY]: 'blue',
        '--spacing': '8px',
      })

      expect(el.style.getPropertyValue(COLOR_PRIMARY)).toBe('blue')
      expect(el.style.getPropertyValue('--spacing')).toBe('8px')
    })

    test('sets CSS custom properties via contract overload', () => {
      const el = document.createElement('div')

      const contract = {
        color: { primary: 'var(--color-primary)' as `var(--${string})` },
      }

      setElementVars(el, contract, {
        color: { primary: 'red' },
      })

      expect(el.style.getPropertyValue(COLOR_PRIMARY)).toBe('red')
    })

    test('clears properties when value is null or empty string', () => {
      const el = document.createElement('div')

      setElementVars(el, {
        '--color': 'blue',
      })
      expect(el.style.getPropertyValue('--color')).toBe('blue')

      setElementVars(el, {
        '--color': '',
      })
      expect(el.style.getPropertyValue('--color')).toBe('')
    })
  })
})

// ── assertVarName (A4) ─────────────────────────────────────────────

describe('integration: assertVarName', () => {
  test('does not throw for valid CSS variable references', () => {
    expect(() => {
      assertVarName('var(--my-color)')
    }).not.toThrow()
    expect(() => {
      assertVarName('var(--a)')
    }).not.toThrow()
    expect(() => {
      assertVarName('var(--spacing-small)')
    }).not.toThrow()
  })

  test('throws for invalid CSS variable references', () => {
    expect(() => {
      assertVarName('not-a-var')
    }).toThrow(INVALID_VAR_NAME)
    expect(() => {
      assertVarName('--just-a-name')
    }).toThrow(INVALID_VAR_NAME)
    expect(() => {
      assertVarName('')
    }).toThrow(INVALID_VAR_NAME)
    expect(() => {
      assertVarName(42)
    }).toThrow(INVALID_VAR_NAME)
    expect(() => {
      assertVarName(null)
    }).toThrow(INVALID_VAR_NAME)
  })
})
