/**
 * @file Integration tests for @vanilla-extract/css feature coverage.
 *
 * Verifies that the plugin correctly compiles `.css.ts` files using every
 * public API from `@vanilla-extract/css` through both the production
 * (`compileProd`) and dev (`compileDev`) pipelines.
 *
 * Sequential test file — manages a shared WorkerPool instance.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { compileDev, compileProd } from '../src/compiler'
import type { WorkerPool } from '../src/workerPool'
import { compileOpts, withWorkerPool } from './test-helpers'

describe('integration: @vanilla-extract/css features', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  // ── keyframes & fontFace ──────────────────────────────────────────

  describe('keyframes and fontFace', () => {
    test('compileDev: exports and CSS for keyframes/fontFace fixture', async () => {
      const result = await compileDev(pool, compileOpts('keyframes-fontface.css.ts'))

      // Exports: keyframes, fontFace, and animated style are string classnames
      expect(typeof result.exports['fadeIn']).toBe('string')
      expect(typeof result.exports['myFont']).toBe('string')
      expect(typeof result.exports['myFontMulti']).toBe('string')
      expect(typeof result.exports['animated']).toBe('string')

      // CSS contains @keyframes and @font-face rules
      expect(result.css).toContain('@keyframes')
      expect(result.css).toContain('opacity')
      expect(result.css).toContain('globalSpin')
      expect(result.css).toContain('rotate')
      expect(result.css).toContain('@font-face')
      expect(result.css).toContain('Arial')
      expect(result.css).toContain('GlobalCustomFont')
    })

    test('compileProd: CSS output contains keyframes and font-face at-rules', async () => {
      const result = await compileProd(pool, compileOpts('keyframes-fontface.css.ts'))

      expect(result.css).toContain('@keyframes')
      expect(result.css).toContain('@font-face')
      expect(result.css).toContain('animation-name')
      expect(result.jsSource).toContain('export')
    })
  })

  // ── styleVariants & composeStyles ─────────────────────────────────

  describe('styleVariants and composeStyles', () => {
    test('compileDev: exports for styleVariants (map + mapFn) and composeStyles', async () => {
      const result = await compileDev(pool, compileOpts('style-variants.css.ts'))

      // styleVariants map overload: returns object of string classnames
      const colorVariants = result.exports['colorVariants'] as Record<string, string>
      expect(typeof colorVariants).toBe('object')
      expect(typeof colorVariants['red']).toBe('string')
      expect(typeof colorVariants['blue']).toBe('string')
      expect(typeof colorVariants['green']).toBe('string')

      // styleVariants mapFn overload: returns object of string classnames
      const sizeVariants = result.exports['sizeVariants'] as Record<string, string>
      expect(typeof sizeVariants).toBe('object')
      expect(typeof sizeVariants['small']).toBe('string')
      expect(typeof sizeVariants['medium']).toBe('string')
      expect(typeof sizeVariants['large']).toBe('string')

      // styleVariants with composition and composeStyles
      const composedVariants = result.exports['composedVariants'] as Record<string, string>
      expect(typeof composedVariants['primary']).toBe('string')
      expect(typeof composedVariants['secondary']).toBe('string')
      expect(typeof result.exports['composed']).toBe('string')
    })

    test('compileProd: CSS contains color and font-size declarations', async () => {
      const result = await compileProd(pool, compileOpts('style-variants.css.ts'))

      expect(result.css).toContain('color')
      expect(result.css).toContain('font-size')
      expect(result.css).toContain('padding')
      expect(result.jsSource).toContain('colorVariants')
      expect(result.jsSource).toContain('sizeVariants')
    })
  })

  // ── layers ────────────────────────────────────────────────────────

  describe('layers', () => {
    test('compileDev: exports and CSS for layers fixture', async () => {
      const result = await compileDev(pool, compileOpts('layers.css.ts'))

      // Exports: layer names and layered styles as strings
      expect(typeof result.exports['baseLayer']).toBe('string')
      expect(typeof result.exports['childLayer']).toBe('string')
      expect(typeof result.exports['layeredStyle']).toBe('string')
      expect(typeof result.exports['childLayeredStyle']).toBe('string')

      // A3: globalLayer({ parent }, name) overload
      const buttonsLayer = result.exports['buttonsLayer'] as string
      expect(typeof buttonsLayer).toBe('string')
      expect(buttonsLayer).toContain('components.buttons')

      // CSS contains @layer declarations
      expect(result.css).toContain('@layer')
      expect(result.css).toContain('components')
      expect(result.css).toContain('utilities')
      // A3: globalLayer with parent produces dot-separated layer name
      expect(result.css).toContain('components.buttons')

      // A5: createGlobalTheme tokens wrapped in @layer
      const layeredVars = result.exports['layeredThemeVars'] as Record<string, string>
      expect(typeof layeredVars).toBe('object')
      expect(layeredVars['primary']).toMatch(/^var\(--/)
      // CSS should contain #0066cc within a @layer context
      expect(result.css).toContain('#0066cc')
    })

    test('compileProd: CSS contains @layer rules', async () => {
      const result = await compileProd(pool, compileOpts('layers.css.ts'))

      expect(result.css).toContain('@layer')
      expect(result.jsSource).toContain('export')
    })
  })

  // ── complex selectors, @media, @supports, @container ──────────────

  describe('complex selectors, @media, @supports, @container', () => {
    test('compileDev: exports and CSS for complex selectors fixture', async () => {
      const result = await compileDev(pool, compileOpts('complex-selectors.css.ts'))

      // Exports: all selector-related styles as strings
      expect(typeof result.exports['interactive']).toBe('string')
      expect(typeof result.exports['withPseudo']).toBe('string')
      expect(typeof result.exports['complex']).toBe('string')
      expect(typeof result.exports['mediaQuery']).toBe('string')
      expect(typeof result.exports['supportsGrid']).toBe('string')
      expect(typeof result.exports['myContainer']).toBe('string')
      expect(typeof result.exports['containerEl']).toBe('string')
      expect(typeof result.exports['containerQuery']).toBe('string')

      // CSS: pseudo-classes and pseudo-elements
      expect(result.css).toContain(':hover')
      expect(result.css).toContain(':focus')
      expect(result.css).toContain(':active')
      expect(result.css).toContain(':first-child')
      expect(result.css).toContain('::before')
      expect(result.css).toContain('::after')

      // CSS: @media, @supports, and @container rules
      expect(result.css).toContain('@media')
      expect(result.css).toContain('min-width: 768px')
      expect(result.css).toContain('@supports')
      expect(result.css).toContain('display: grid')
      expect(result.css).toContain('@container')
      expect(result.css).toContain('container-type')

      // CSS: custom selectors
      expect(result.css).toContain('data-theme')
    })

    test('compileProd: CSS contains all at-rules and selectors', async () => {
      const result = await compileProd(pool, compileOpts('complex-selectors.css.ts'))

      expect(result.css).toContain('@media')
      expect(result.css).toContain('@supports')
      expect(result.css).toContain('@container')
      expect(result.css).toContain(':hover')
      expect(result.css).toContain('::before')
    })
  })

  // ── advanced vars (assignVars, fallbackVar, createGlobalVar, @property) ──

  describe('advanced vars', () => {
    test('compileDev: exports and CSS for vars-advanced fixture', async () => {
      const result = await compileDev(pool, compileOpts('vars-advanced.css.ts'))

      // Exports: CSS variable references and styled classes
      const opacityVar = result.exports['opacityVar'] as string
      expect(typeof opacityVar).toBe('string')
      expect(opacityVar).toMatch(/^var\(--/)

      const globalColor = result.exports['globalColor'] as string
      expect(typeof globalColor).toBe('string')
      expect(globalColor).toContain('--my-global-color')

      const vars = result.exports['vars'] as Record<string, string>
      expect(typeof vars).toBe('object')
      expect(typeof vars['fg']).toBe('string')
      expect(vars['fg']).toMatch(/^var\(--/)

      expect(typeof result.exports['themeClass']).toBe('string')
      expect(typeof result.exports['overridden']).toBe('string')
      expect(typeof result.exports['withFallback']).toBe('string')
      expect(typeof result.exports['withChainedFallback']).toBe('string')
      expect(typeof result.exports['customId']).toBe('string')
      expect(typeof result.exports['propertyStyled']).toBe('string')

      // A6: generateIdentifier options object overload
      const optsId = result.exports['optsId'] as string
      expect(typeof optsId).toBe('string')
      expect(optsId).toContain('opts-test')

      // A2: createGlobalVar with @property declaration
      const globalLength = result.exports['globalLength'] as string
      expect(typeof globalLength).toBe('string')
      expect(globalLength).toContain('--my-global-length')

      // A1: createTheme 1-arg overload returns [className, vars]
      expect(typeof result.exports['autoThemeClass']).toBe('string')
      const autoThemeVars = result.exports['autoThemeVars'] as Record<string, string>
      expect(typeof autoThemeVars).toBe('object')
      expect(autoThemeVars['accent']).toMatch(/^var\(--/)
      expect(autoThemeVars['muted']).toMatch(/^var\(--/)

      // CSS: @property rules from createVar and createGlobalVar
      expect(result.css).toContain('@property')
      expect(result.css).toContain('<number>')
      expect(result.css).toContain('@property --my-global-length')
      expect(result.css).toContain('<length>')

      // CSS: createTheme 1-arg overload theme values (A1)
      expect(result.css).toContain('#ff0000')
      expect(result.css).toContain('#999999')

      // CSS: fallbackVar produces nested var() references with fallbacks
      expect(result.css).toContain('blue')
      expect(result.css).toContain('green')
    })

    test('compileProd: CSS contains @property and var references', async () => {
      const result = await compileProd(pool, compileOpts('vars-advanced.css.ts'))

      expect(result.css).toContain('@property')
      expect(result.jsSource).toContain('export')
    })
  })

  // ── createGlobalTheme & createGlobalThemeContract ─────────────────

  describe('createGlobalTheme and createGlobalThemeContract', () => {
    test('compileDev: exports and CSS for global-theme fixture', async () => {
      const result = await compileDev(pool, compileOpts('global-theme.css.ts'))

      // Exports: theme contract vars as nested objects of var() references
      const globalVars = result.exports['globalVars'] as Record<string, Record<string, string>>
      expect(typeof globalVars).toBe('object')
      expect(globalVars['color']?.['brand']).toMatch(/^var\(--/)
      expect(globalVars['color']?.['text']).toMatch(/^var\(--/)
      expect(globalVars['font']?.['body']).toMatch(/^var\(--/)

      // createGlobalThemeContract with mapFn produces expected var names
      const mappedVars = result.exports['mappedVars'] as Record<string, Record<string, string>>
      expect(typeof mappedVars).toBe('object')
      expect(mappedVars['color']?.['primary']).toContain('prefix-color-primary')
      expect(mappedVars['color']?.['secondary']).toContain('prefix-color-secondary')

      // createGlobalTheme auto-generates vars
      const autoVars = result.exports['autoVars'] as Record<string, Record<string, string>>
      expect(typeof autoVars).toBe('object')
      expect(autoVars['size']?.['small']).toMatch(/^var\(--/)

      // CSS contains :root and .my-theme selectors with values
      expect(result.css).toContain(':root')
      expect(result.css).toContain('.my-theme')
      expect(result.css).toContain('#0066cc')
    })

    test('compileProd: CSS contains global theme rules', async () => {
      const result = await compileProd(pool, compileOpts('global-theme.css.ts'))

      expect(result.css).toContain(':root')
      expect(result.css).toContain('.my-theme')
      expect(result.jsSource).toContain('export')
    })
  })

  // ── addFunctionSerializer (B1) ───────────────────────────────────

  describe('addFunctionSerializer', () => {
    test('compileDev: function with serialization metadata is callable', async () => {
      const result = await compileDev(pool, compileOpts('function-serializer.css.ts'))

      const myCustomFn = result.exports['myCustomFn'] as (...args: unknown[]) => unknown
      expect(typeof myCustomFn).toBe('function')
      const className = myCustomFn('test')
      expect(typeof className).toBe('string')
    })

    test('compileProd: jsSource contains serialization import path', async () => {
      const result = await compileProd(pool, compileOpts('function-serializer.css.ts'))

      // addFunctionSerializer attaches __recipe__ metadata that compileProd
      // serializes as an import from the specified importPath
      expect(result.jsSource).toContain('my-custom-lib')
      expect(result.jsSource).toContain('myCustomFn')
    })
  })

  // ── createGlobalTheme 2-arg overload (D1) ──────────────────────

  describe.each(['short', 'debug'] as const)(
    'createGlobalTheme with two arguments and %s identifiers',
    (identOption) => {
      test('compileDev: exports and CSS for 2-arg createGlobalTheme', async () => {
        const result = await compileDev(pool, compileOpts('global-theme-auto.css.ts', identOption))

        // Exports: auto-generated vars
        const autoVars = result.exports['autoVars'] as Record<string, Record<string, string>>
        expect(typeof autoVars).toBe('object')
        expect(autoVars['spacing']?.['small']).toMatch(/^var\(--/)
        expect(autoVars['color']?.['fg']).toMatch(/^var\(--/)
        expect(typeof result.exports['autoStyled']).toBe('string')

        // CSS: contains token values on :root
        expect(result.css).toContain(':root')
        expect(result.css).toContain('4px')
        expect(result.css).toContain('#000')
      })

      test('compileProd: 2-arg createGlobalTheme compiles in production mode', async () => {
        const result = await compileProd(pool, compileOpts('global-theme-auto.css.ts', identOption))

        expect(result.css).toContain(':root')
        expect(result.jsSource).toContain('export')
      })
    },
  )

  // ── createViewTransition ──────────────────────────────────────────

  describe('createViewTransition', () => {
    test('compileDev: exports and CSS for view-transition fixture', async () => {
      const result = await compileDev(pool, compileOpts('view-transition.css.ts'))

      // Exports: view transition name and styled class
      expect(typeof result.exports['fadeTransition']).toBe('string')
      expect((result.exports['fadeTransition'] as string).length).toBeGreaterThan(0)
      expect(typeof result.exports['transitioned']).toBe('string')

      // CSS contains view-transition-name
      expect(result.css).toContain('view-transition-name')
    })

    test('compileProd: compiles view transition fixture successfully', async () => {
      const result = await compileProd(pool, compileOpts('view-transition.css.ts'))

      expect(result.css).toContain('view-transition-name')
      expect(result.jsSource).toContain('export')
    })
  })
})
