/**
 * @file Concurrent tests for the vanilla-extract adapter implementation.
 *
 * The adapter (`src/adapter.ts`) implements the vanilla-extract `Adapter`
 * interface, which is the bridge between vanilla-extract's CSS generation
 * functions (`style()`, `createTheme()`, etc.) and the plugin's CSS collection
 * layer. During evaluation of `.css.ts` files, vanilla-extract calls adapter
 * methods to register CSS rules, class names, and compositions.
 *
 * These tests validate:
 * - File scope serialization/deserialization (the `$$$` separator format)
 * - Collector factory (empty initial state)
 * - All adapter interface methods: appendCss, registerClassName,
 *   registerComposition, markCompositionUsed, getIdentOption
 * - Isolation between different file scopes in the same collector
 *
 * This file uses the `*.concurrent.test.ts` naming convention because the
 * adapter is a pure, stateless module -- each test creates its own collector
 * and adapter instance, so tests can safely run in parallel.
 *
 * @see src/adapter.ts for the implementation
 * @see architecture.md section 7.3 "Custom Adapter"
 */

import { describe, expect, test } from 'bun:test'

import type { CSS } from '../src/adapter'
import { createCollector, createCSSAdapter, parseFileScope, stringifyFileScope } from '../src/adapter'
import { FIXTURE_TEST } from './test-helpers'

const SRC_BUTTON_CSS_TS = 'src/button.css.ts'

/**
 * Tests for file scope serialization round-tripping.
 *
 * File scopes identify which `.css.ts` file a CSS rule belongs to. They are
 * serialized as `filePath$$$packageName` (or just `filePath` when there is no
 * package name) and used as keys in the `cssByFileScope` map. Correct
 * round-tripping is critical for CSS to be attributed to the right source file.
 */
describe('stringifyFileScope / parseFileScope', () => {
  test('round-trips with package name', () => {
    const fileScope = { filePath: SRC_BUTTON_CSS_TS, packageName: 'my-app' }
    const serialized = stringifyFileScope(fileScope)
    expect(serialized).toBe('src/button.css.ts$$$my-app')
    const parsed = parseFileScope(serialized)
    expect(parsed.filePath).toBe(SRC_BUTTON_CSS_TS)
    expect(parsed.packageName).toBe('my-app')
  })

  test('round-trips without package name', () => {
    const fileScope: { filePath: string } = { filePath: SRC_BUTTON_CSS_TS }
    const serialized = stringifyFileScope(fileScope)
    expect(serialized).toBe(SRC_BUTTON_CSS_TS)
    const parsed = parseFileScope(serialized)
    expect(parsed.filePath).toBe(SRC_BUTTON_CSS_TS)
  })
})

/**
 * Tests for the collector factory function. The collector is the shared
 * mutable state container that the adapter writes into during `.css.ts`
 * evaluation. It must start with empty collections so that CSS from
 * different compilation runs does not leak across invocations.
 */
describe('createCollector', () => {
  test('creates empty collector', () => {
    const collector = createCollector()
    expect(collector.cssByFileScope.size).toBe(0)
    expect(collector.localClassNames.size).toBe(0)
    expect(collector.composedClassLists.length).toBe(0)
    expect(collector.usedCompositions.size).toBe(0)
  })
})

/**
 * Tests for the CSS adapter created by `createCSSAdapter`.
 *
 * The adapter conforms to vanilla-extract's `Adapter` interface and is
 * installed via `setAdapter()` before evaluating `.css.ts` files. Each
 * method corresponds to a vanilla-extract API call:
 * - `appendCss` -- called by `style()`, `globalStyle()`, `createTheme()`, etc.
 * - `registerClassName` -- called when a new class name is generated
 * - `registerComposition` -- called by `composeStyles()` to track merged classes
 * - `markCompositionUsed` -- called when a composed class is actually referenced
 * - `getIdentOption` -- controls class name generation style ('debug' vs 'short')
 */
describe('createCSSAdapter', () => {
  /** Verifies that appendCss stores CSS rules keyed by the serialized file scope. */
  test('appendCss adds CSS to collector by file scope', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)
    const fileScope = { filePath: FIXTURE_TEST, packageName: 'pkg' }

    adapter.appendCss({ type: 'local', selector: '.foo', rule: { color: 'red' } }, fileScope)

    const key = stringifyFileScope(fileScope)
    expect(collector.cssByFileScope.has(key)).toBe(true)
    const entries = collector.cssByFileScope.get(key)
    expect(entries).toBeDefined()
    expect(entries?.length).toBe(1)
  })

  /** Multiple appendCss calls for the same file scope should accumulate, not overwrite. */
  test('appendCss accumulates multiple CSS entries', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)
    const fileScope = { filePath: FIXTURE_TEST, packageName: 'pkg' }

    adapter.appendCss({ rule: { color: 'red' } } as CSS, fileScope)
    adapter.appendCss({ rule: { color: 'blue' } } as CSS, fileScope)

    const key = stringifyFileScope(fileScope)
    const entries = collector.cssByFileScope.get(key)
    expect(entries?.length).toBe(2)
  })

  /** Class names registered via style() should be tracked for composition validation. */
  test('registerClassName adds to localClassNames', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)
    const fileScope = { filePath: FIXTURE_TEST, packageName: 'pkg' }

    adapter.registerClassName('my-class', fileScope)
    adapter.registerClassName('my-other-class', fileScope)

    expect(collector.localClassNames.has('my-class')).toBe(true)
    expect(collector.localClassNames.has('my-other-class')).toBe(true)
    expect(collector.localClassNames.size).toBe(2)
  })

  /** Compositions (from composeStyles()) should be recorded for later validation. */
  test('registerComposition adds to composedClassLists', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)
    const fileScope = { filePath: FIXTURE_TEST, packageName: 'pkg' }
    const composition = { identifier: 'comp1', classList: 'a b c' }

    adapter.registerComposition(composition, fileScope)

    expect(collector.composedClassLists.length).toBe(1)
    expect(collector.composedClassLists[0]).toBe(composition)
  })

  /** Tracks which compositions are actually consumed, enabling dead-code warnings. */
  test('markCompositionUsed adds to usedCompositions', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)

    adapter.markCompositionUsed('comp1')
    adapter.markCompositionUsed('comp2')

    expect(collector.usedCompositions.has('comp1')).toBe(true)
    expect(collector.usedCompositions.has('comp2')).toBe(true)
  })

  /** The ident option controls class name style ('debug' for dev, 'short' for prod). */
  test('getIdentOption returns configured option', () => {
    const collector = createCollector()

    const debugAdapter = createCSSAdapter(collector, 'debug')
    expect(debugAdapter.getIdentOption()).toBe('debug')

    const shortAdapter = createCSSAdapter(collector, 'short')
    expect(shortAdapter.getIdentOption()).toBe('short')
  })

  /** Default ident option should be 'debug' for developer-friendly class names. */
  test('getIdentOption defaults to debug', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)
    expect(adapter.getIdentOption()).toBe('debug')
  })

  /**
   * Critical isolation test: CSS appended under different file scopes must
   * be stored in separate map entries. This ensures that when multiple
   * `.css.ts` files are evaluated in sequence, their CSS rules do not get
   * mixed together -- each file's CSS is keyed by its own file scope string.
   */
  test('separate file scopes produce separate entries', () => {
    const collector = createCollector()
    const adapter = createCSSAdapter(collector)

    const fs1 = { filePath: 'a.css.ts', packageName: 'pkg' }
    const fs2 = { filePath: 'b.css.ts', packageName: 'pkg' }

    adapter.appendCss({ rule: { color: 'red' } } as CSS, fs1)
    adapter.appendCss({ rule: { color: 'blue' } } as CSS, fs2)

    expect(collector.cssByFileScope.size).toBe(2)
  })
})
