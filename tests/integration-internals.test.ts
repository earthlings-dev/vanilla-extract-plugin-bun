/**
 * @file Integration tests for @vanilla-extract/css sub-path exports.
 *
 * Tests the build-tool integration APIs: adapter lifecycle, file scope
 * management, CSS object transformation, runtime style injection, and
 * the disableRuntimeStyles side-effect module.
 *
 * Sequential test file — adapter, fileScope, and injectStyles tests
 * modify global state.
 */

import { describe, expect, test } from 'bun:test'

import type { Adapter, FileScope } from '@vanilla-extract/css'
import {
  appendCss,
  getIdentOption,
  markCompositionUsed,
  mockAdapter,
  onBeginFileScope,
  onEndFileScope,
  registerClassName,
  registerComposition,
  removeAdapter,
  setAdapter,
} from '@vanilla-extract/css/adapter'
import {
  endFileScope,
  getAndIncrementRefCounter,
  getFileScope,
  hasFileScope,
  setFileScope,
} from '@vanilla-extract/css/fileScope'
import { injectStyles } from '@vanilla-extract/css/injectStyles'
import { transformCss } from '@vanilla-extract/css/transformCss'
import type { HTMLStyleElement } from 'happy-dom'

import { document } from './happydom'
import { FIXTURE_TEST } from './test-helpers'

// Creates a fully-tracked adapter — every method records its call.
// Tests that need custom behavior for specific methods pass overrides.
function createTrackedAdapter(overrides: Partial<Adapter> = {}): { adapter: Adapter; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    adapter: {
      appendCss() {
        calls.push('appendCss')
      },
      registerClassName() {
        calls.push('registerClassName')
      },
      registerComposition() {
        calls.push('registerComposition')
      },
      markCompositionUsed() {
        calls.push('markCompositionUsed')
      },
      onEndFileScope() {
        calls.push('onEndFileScope')
      },
      getIdentOption() {
        calls.push('getIdentOption')
        return 'debug'
      },
      ...overrides,
    },
  }
}

// ── C1: @vanilla-extract/css/adapter ──────────────────────────────

describe('integration: @vanilla-extract/css/adapter', () => {
  test('mockAdapter is a valid Adapter with all required methods', () => {
    expect(typeof mockAdapter.appendCss).toBe('function')
    expect(typeof mockAdapter.registerClassName).toBe('function')
    expect(typeof mockAdapter.registerComposition).toBe('function')
    expect(typeof mockAdapter.markCompositionUsed).toBe('function')
    expect(typeof mockAdapter.onEndFileScope).toBe('function')
    expect(typeof mockAdapter.getIdentOption).toBe('function')
  })

  test('setAdapter routes delegate functions to the custom adapter', () => {
    const scope: FileScope = { filePath: FIXTURE_TEST }
    const { adapter, calls } = createTrackedAdapter()

    setAdapter(adapter)

    appendCss({ type: 'layer', name: 'test' }, scope)
    registerClassName('test-class', scope)
    registerComposition({ identifier: 'comp', classList: 'a b' }, scope)
    markCompositionUsed('comp')
    onEndFileScope(scope)
    getIdentOption()

    expect(calls).toEqual([
      'appendCss',
      'registerClassName',
      'registerComposition',
      'markCompositionUsed',
      'onEndFileScope',
      'getIdentOption',
    ])

    removeAdapter()
  })

  test('removeAdapter falls back to previous adapter', () => {
    const outerCalls: string[] = []
    const innerCalls: string[] = []
    const scope: FileScope = { filePath: FIXTURE_TEST }

    const { adapter: outer } = createTrackedAdapter({
      appendCss() {
        outerCalls.push('outer')
      },
    })

    const { adapter: inner } = createTrackedAdapter({
      appendCss() {
        innerCalls.push('inner')
      },
    })

    setAdapter(outer)
    setAdapter(inner)

    appendCss({ type: 'layer', name: 'test' }, scope)
    expect(innerCalls).toEqual(['inner'])

    removeAdapter()
    appendCss({ type: 'layer', name: 'test' }, scope)
    expect(outerCalls).toEqual(['outer'])

    removeAdapter()
  })

  test('getIdentOption returns the adapter configured option', () => {
    const { adapter } = createTrackedAdapter({
      getIdentOption: () => 'short',
    })

    setAdapter(adapter)
    expect(getIdentOption()).toBe('short')
    removeAdapter()
  })

  test('onBeginFileScope calls adapter hook when present', () => {
    const beginCalls: string[] = []

    const { adapter } = createTrackedAdapter({
      onBeginFileScope() {
        beginCalls.push('beginFileScope')
      },
    })

    setAdapter(adapter)
    onBeginFileScope({ filePath: FIXTURE_TEST })
    expect(beginCalls).toEqual(['beginFileScope'])
    removeAdapter()
  })
})

// ── C2: @vanilla-extract/css/fileScope ────────────────────────────

describe('integration: @vanilla-extract/css/fileScope', () => {
  test('setFileScope/getFileScope/hasFileScope lifecycle', () => {
    expect(hasFileScope()).toBe(false)

    setFileScope('my-file.css.ts', 'my-pkg')
    expect(hasFileScope()).toBe(true)

    const scope = getFileScope()
    expect(scope.filePath).toBe('my-file.css.ts')
    expect(scope.packageName).toBe('my-pkg')

    endFileScope()
    expect(hasFileScope()).toBe(false)
  })

  test('getFileScope throws when no scope is set', () => {
    expect(hasFileScope()).toBe(false)
    expect(() => getFileScope()).toThrow()
  })

  test('getAndIncrementRefCounter increments and resets on setFileScope', () => {
    setFileScope('counter.css.ts')

    expect(getAndIncrementRefCounter()).toBe(0)
    expect(getAndIncrementRefCounter()).toBe(1)
    expect(getAndIncrementRefCounter()).toBe(2)

    // Setting a new file scope resets the counter
    endFileScope()
    setFileScope('counter2.css.ts')
    expect(getAndIncrementRefCounter()).toBe(0)

    endFileScope()
  })

  test('nested file scopes return the innermost scope', () => {
    setFileScope('outer.css.ts', 'outer-pkg')
    setFileScope('inner.css.ts', 'inner-pkg')

    const inner = getFileScope()
    expect(inner.filePath).toBe('inner.css.ts')
    expect(inner.packageName).toBe('inner-pkg')

    endFileScope()

    const outer = getFileScope()
    expect(outer.filePath).toBe('outer.css.ts')
    expect(outer.packageName).toBe('outer-pkg')

    endFileScope()
  })
})

// ── C3: @vanilla-extract/css/transformCss ─────────────────────────

describe('integration: @vanilla-extract/css/transformCss', () => {
  test('transforms a local style rule into CSS string', () => {
    const result = transformCss({
      localClassNames: ['myClass'],
      composedClassLists: [],
      cssObjs: [
        {
          type: 'local',
          selector: 'myClass',
          rule: { color: 'red', fontSize: '16px' },
        },
      ],
    })

    expect(result.length).toBeGreaterThan(0)
    const css = result.join('\n')
    expect(css).toContain('.myClass')
    expect(css).toContain('color: red')
    expect(css).toContain('font-size: 16px')
  })

  test('transforms a global style rule into CSS string', () => {
    const result = transformCss({
      localClassNames: [],
      composedClassLists: [],
      cssObjs: [
        {
          type: 'global',
          selector: 'body',
          rule: { margin: '0', padding: '0' },
        },
      ],
    })

    const css = result.join('\n')
    expect(css).toContain('body')
    expect(css).toContain('margin: 0')
    expect(css).toContain('padding: 0')
  })

  test('transforms keyframes into CSS @keyframes block', () => {
    const result = transformCss({
      localClassNames: [],
      composedClassLists: [],
      cssObjs: [
        {
          type: 'keyframes',
          name: 'fadeIn',
          rule: {
            from: { opacity: '0' },
            to: { opacity: '1' },
          },
        },
      ],
    })

    const css = result.join('\n')
    expect(css).toContain('@keyframes fadeIn')
    expect(css).toContain('opacity')
  })
})

// ── B2: @vanilla-extract/css/injectStyles ─────────────────────────

describe('integration: @vanilla-extract/css/injectStyles', () => {
  // No afterEach cleanup: injectStyles caches <style> elements in a
  // module-level record. Removing elements from the DOM desynchronizes
  // the cache, causing subsequent calls (including rerunEach reruns) to
  // set innerHTML on a detached element.

  test('injects a <style> element into document.head', () => {
    injectStyles({
      fileScope: { filePath: FIXTURE_TEST, packageName: 'test-pkg' },
      css: '.foo { color: red }',
    })

    const styleEl = document.head.querySelector('style[data-file="test.css.ts"]')
    expect(styleEl).not.toBeNull()
    expect(styleEl?.innerHTML).toContain('.foo { color: red }')
  })

  test('sets data-file and data-package attributes', () => {
    injectStyles({
      fileScope: { filePath: 'attrs.css.ts', packageName: 'my-pkg' },
      css: '.bar { color: blue }',
    })

    const styleEl = document.head.querySelector<HTMLStyleElement>('style[data-file="attrs.css.ts"]')
    expect(styleEl).not.toBeNull()
    expect(styleEl?.dataset['package']).toBe('my-pkg')
    expect(styleEl?.getAttribute('type')).toBe('text/css')
  })

  test('reuses the same <style> element for the same file scope', () => {
    injectStyles({
      fileScope: { filePath: 'reuse.css.ts', packageName: 'pkg' },
      css: '.first { color: red }',
    })

    injectStyles({
      fileScope: { filePath: 'reuse.css.ts', packageName: 'pkg' },
      css: '.second { color: blue }',
    })

    const styles = document.head.querySelectorAll('style[data-file="reuse.css.ts"]')
    expect(styles.length).toBe(1)
    expect(styles[0]?.innerHTML).toContain('.second { color: blue }')
  })
})

// ── B3: @vanilla-extract/css/disableRuntimeStyles ─────────────────

describe('integration: @vanilla-extract/css/disableRuntimeStyles', () => {
  test('importing disableRuntimeStyles does not throw', async () => {
    // This is a side-effect module that sets the adapter to a mock.
    // The import itself should not throw.
    const mod = await import('@vanilla-extract/css/disableRuntimeStyles')
    expect(mod).toBeDefined()
  })
})
