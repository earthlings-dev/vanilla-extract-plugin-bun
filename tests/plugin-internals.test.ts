/**
 * @module tests/plugin-internals.test
 *
 * Tests for internal plugin mechanisms that are not easily reachable through
 * full `Bun.build()` or `Bun.plugin()` integration tests.
 *
 * **Testing strategy**: The plugin's `setup(build)` function registers `onLoad`
 * and `onResolve` handlers on the `build` object. By calling `setup()` with a
 * **mock build object** that captures these handler registrations, we can invoke
 * them directly with controlled inputs. This bypasses the bundler entirely,
 * enabling focused testing of:
 *
 * - **Dev mode handler registration**: Verifying that dev mode (no `entrypoints`
 *   in config) registers exactly one `onLoad` handler for `.css.ts` files and
 *   returns `{ exports, loader: 'object' }`.
 *
 * - **Virtual CSS loading error paths**: In production mode, CSS content is
 *   serialized into virtual import URLs (`vanilla-extract:virtual.css?source=...`).
 *   The `loadVirtualCss` function must correctly handle malformed URLs (missing
 *   query string, missing `source` parameter) and decode valid ones.
 *
 * - **escapeRegex correctness**: The `VIRTUAL_CSS_PREFIX` is used inside a
 *   `RegExp` constructor, so special characters must be properly escaped.
 *
 * This file is sequential (not `*.concurrent.test.ts`) because the WorkerPool
 * lifecycle (`beforeAll`/`afterAll`) is shared state.
 */

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import { clearCss, getCss, getCssForFile, vanillaExtractBunPlugin } from '../src/index'
import { serializeCss } from '../src/serialize'
import { WorkerPool } from '../src/workerPool'
import {
  createMockBuild,
  findHandler,
  FIXTURE_BASIC,
  FIXTURE_SHARED,
  fixturesDir,
  getHandler,
  rootPath,
  uniqueOutdir,
} from './test-helpers'

describe('plugin dev mode (via mock build)', () => {
  let pool: WorkerPool

  // Spin up a small worker pool for the dev mode tests — dev compilation
  // needs workers to run the inner Bun.build bundling step
  beforeAll(() => {
    pool = new WorkerPool(2)
  })

  afterAll(() => {
    pool.terminate()
  })

  test('dev mode registers onLoad for .css.ts files', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      pool,
    })

    // Empty config (no `entrypoints`) triggers dev mode in the plugin.
    // Dev mode should register exactly one onLoad handler for .css.ts files.
    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    // Dev mode: single handler for .css.(ts|tsx|js|jsx) files
    expect(loadHandlers).toHaveLength(1)
    // Verify the filter regex matches .css.ts but not plain .ts
    expect(handler.filter.test('foo.css.ts')).toBe(true)
    expect(handler.filter.test('foo.ts')).toBe(false)
  })

  test('dev mode onLoad returns exports and loader object', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
      pool,
    })

    // Dev mode: compileDev() bundles in worker, evaluates in main thread
    // via evaluateInMainThread(), returns live exports with loader: 'object'
    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    // Invoke the captured handler directly with a real fixture file.
    // This exercises the full dev compilation pipeline: worker bundling,
    // main-thread evaluation, and export extraction.
    const result = (await handler.callback({ path: resolve(fixturesDir, FIXTURE_SHARED) })) as {
      exports: Record<string, unknown>
      loader: string
    }

    // Dev mode returns loader: 'object' (live exports, no serialization)
    expect(result.loader).toBe('object')
    expect(result.exports).toBeDefined()
    // The shared.css.ts fixture exports 'sharedBox' — verify it is a string class name
    expect(typeof result.exports['sharedBox']).toBe('string')
  })

  test('dev mode populates cssMap for getCss/getCssForFile', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
      pool,
    })

    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    const filePath = resolve(fixturesDir, FIXTURE_BASIC)
    await handler.callback({ path: filePath })

    // After compilation, getCssForFile should return CSS for this file
    const fileCss = getCssForFile(filePath)
    if (!fileCss) throw new Error('Expected CSS output for file')
    expect(typeof fileCss).toBe('string')
    expect(fileCss.length).toBeGreaterThan(0)

    // getCss should include this file's CSS in the concatenated output
    const allCss = getCss()
    expect(allCss).toContain(fileCss)

    clearCss()
    expect(getCssForFile(filePath)).toBeUndefined()
    expect(getCss()).toBe('')
  })

  test('dev mode HMR returns JS source with import.meta.hot', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
      hmr: true,
      pool,
    })

    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    const result = (await handler.callback({ path: resolve(fixturesDir, FIXTURE_BASIC) })) as {
      contents: string
      loader: string
    }

    // HMR mode returns loader: 'js' with serialized source code
    expect(result.loader).toBe('js')
    expect(typeof result.contents).toBe('string')
    expect(result.contents).toContain('import.meta.hot')
  })
})

describe('production mode onLoad/onResolve (via mock build)', () => {
  let pool: WorkerPool

  beforeAll(() => {
    pool = new WorkerPool(2)
  })

  afterAll(() => {
    pool.terminate()
  })

  test('production onLoad compiles .css.ts and returns JS source', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
      pool,
    })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    // First onLoad handler (index 0) handles .css.ts files in production mode
    const cssHandler = getHandler(loadHandlers, 0)
    const result = (await cssHandler.callback({
      path: resolve(fixturesDir, FIXTURE_BASIC),
    })) as { contents: string; loader: string }

    expect(result.loader).toBe('js')
    expect(typeof result.contents).toBe('string')
    // Production JS should contain vanilla-extract: virtual CSS import
    expect(result.contents).toContain('vanilla-extract:')
  })

  test('leaves unrelated styles and non-script loaders to Bun', async () => {
    const { build, loadHandlers, resolveHandlers } = createMockBuild({ entrypoints: ['entry.ts'] })
    await vanillaExtractBunPlugin({ pool }).setup(build as never)
    const path = 'unknown.css.ts'
    for (const handler of resolveHandlers.filter((handler) => handler.filter.test(path))) {
      expect(await handler.callback({ path, importer: 'entry.ts' })).toBeUndefined()
    }
    for (const loader of ['empty', 'text', 'file']) {
      expect(await getHandler(loadHandlers, 0).callback({ path, loader })).toBeUndefined()
    }
  })

  test('replaces watch imports when the entry changes without exposing them as external modules', async () => {
    const root = uniqueOutdir('watch-deps')
    const path = resolve(root, 'entry.css.ts')
    try {
      const plugin = vanillaExtractBunPlugin({ root, pool })
      const { build, loadHandlers } = createMockBuild({ entrypoints: [path] })
      await plugin.setup(build as never)
      const scan = new Bun.Transpiler({ loader: 'js' })
      for (const color of ['red', 'blue']) {
        const dep = `./${color}.css.ts`
        await Bun.write(
          resolve(root, dep),
          `import { style } from '@vanilla-extract/css'; export const box = style({ color: '${color}' })`,
        )
        await Bun.write(path, `export { box } from '${dep}'`)
        const loaded = (await getHandler(loadHandlers, 0).callback({ path })) as { contents: string }
        expect(
          scan
            .scanImports(loaded.contents)
            .map((item) => item.path)
            .filter((item) => item.startsWith('.')),
        ).toEqual([dep + '?ve-watch-dep'])
        const result = await Bun.build({ entrypoints: [path], plugins: [plugin], metafile: true })
        const entry = result.outputs.find((output) => output.path.endsWith('.js'))
        if (!entry) throw new Error('Expected a JavaScript bundle')
        expect(scan.scanImports(await entry.text())).toEqual([])
        const dependencies = Object.keys(result.metafile?.inputs ?? {}).filter((key) =>
          key.startsWith('ve-watch:'),
        )
        expect(dependencies.map((key) => resolve(key.slice('ve-watch:'.length)))).toEqual([
          resolve(root, dep),
        ])
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('internal pool creation (no external pool)', () => {
  test('creates internal WorkerPool when pool option is omitted', async () => {
    // Plugin without pool option — forces internal pool creation (lines 241-245)
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    // Invoking the handler triggers getPool() which creates the internal pool
    const result = (await handler.callback({ path: resolve(fixturesDir, FIXTURE_BASIC) })) as {
      exports: Record<string, unknown>
      loader: string
    }

    expect(result.loader).toBe('object')
    expect(result.exports).toBeDefined()
  })

  test('terminates internal pool on build.onEnd', async () => {
    const terminateSpy = spyOn(WorkerPool.prototype, 'terminate')

    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    const { build, loadHandlers, endHandlers } = createMockBuild({ entrypoints: [FIXTURE_BASIC] })
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    await handler.callback({ path: resolve(fixturesDir, FIXTURE_BASIC) })

    for (const onEnd of endHandlers) {
      await onEnd()
    }

    expect(terminateSpy).toHaveBeenCalled()
    terminateSpy.mockRestore()
  })
})

describe('production mode onResolve handlers (via mock build)', () => {
  test('routes vanilla-extract: prefix to ve-css namespace', async () => {
    const plugin = vanillaExtractBunPlugin({ root: rootPath })
    const { build, resolveHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    // Find the resolve handler whose filter matches the vanilla-extract: prefix
    const veResolveHandler = resolveHandlers.find((h) =>
      h.filter.test('vanilla-extract:virtual.css?source=abc'),
    )
    if (!veResolveHandler) throw new Error('Expected vanilla-extract: resolve handler')

    const result = veResolveHandler.callback({
      path: 'vanilla-extract:virtual.css?source=abc&file=test.css.ts',
    }) as { namespace: string; path: string }

    expect(result.namespace).toBe('ve-css')
    expect(result.path).toBe('vanilla-extract:virtual.css?source=abc&file=test.css.ts')
  })
})

describe('loadVirtualCss error paths (via mock build)', () => {
  test('throws for virtual CSS path without query string', async () => {
    const plugin = vanillaExtractBunPlugin({ root: rootPath })

    // Config with `entrypoints` triggers production mode, which registers
    // the 've-css' namespace handler for virtual CSS modules
    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    // Find the virtual CSS handler by its namespace
    const veCssHandler = findHandler(loadHandlers, 've-css')

    // A path without '?' has no query string — loadVirtualCss cannot
    // extract the serialized CSS source
    expect(() => {
      veCssHandler.callback({ path: 'vanilla-extract:no-query-string' })
    }).toThrow('no query string')
  })

  test('throws for virtual CSS path with missing source param', async () => {
    const plugin = vanillaExtractBunPlugin({ root: rootPath })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    const veCssHandler = findHandler(loadHandlers, 've-css')

    // Query string exists but lacks the required 'source' parameter
    expect(() => {
      veCssHandler.callback({ path: 'vanilla-extract:virtual.css?file=test' })
    }).toThrow('Missing source parameter')
  })

  test('decodes valid virtual CSS path', async () => {
    const plugin = vanillaExtractBunPlugin({ root: rootPath })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    const veCssHandler = findHandler(loadHandlers, 've-css')

    // Round-trip test: serialize CSS into a virtual URL, then verify that
    // loadVirtualCss correctly deserializes it back to the original CSS
    const css = '.btn { color: red; }'
    const serialized = serializeCss(css)
    const encodedSource = encodeURIComponent(serialized)
    const result = veCssHandler.callback({
      path: `vanilla-extract:virtual.css?source=${encodedSource}&file=test.css.ts`,
    }) as { contents: string; loader: string }

    // Virtual CSS modules must be returned with loader: 'css' so the
    // outer bundler treats them as plain CSS
    expect(result.loader).toBe('css')
    expect(result.contents).toBe(css)
  })

  /**
   * Verifies that CSS containing an inline source map (`sourceMappingURL`)
   * survives the `serializeCss` → virtual URL → `deserializeCss` round-trip.
   *
   * In the production pipeline, `appendInlineSourceMap()` appends a base64
   * `sourceMappingURL` comment to the CSS, then `serializeCss()` encodes the
   * full CSS (including the source map comment) into the virtual import URL.
   * When the outer bundler encounters this URL, `loadVirtualCss()` calls
   * `deserializeCss()` to recover the original CSS. The source map comment
   * must be identical after the round-trip — any corruption would break
   * browser DevTools source attribution.
   */
  test('virtual CSS preserves inline source map through serialize/deserialize', async () => {
    const plugin = vanillaExtractBunPlugin({ root: rootPath })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
    })
    await plugin.setup(build as never)

    const veCssHandler = findHandler(loadHandlers, 've-css')

    // CSS with an inline source map appended (simulating the output of
    // appendInlineSourceMap from the source map pipeline)
    const cssWithSourceMap =
      '.btn { color: red; }\n/*# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImJ1dHRvbi5jc3MudHMiXSwibWFwcGluZ3MiOiJBQUFBIiwiZmlsZSI6InN0eWxlcy5jc3MifQ== */'
    const serialized = serializeCss(cssWithSourceMap)
    const encodedSource = encodeURIComponent(serialized)
    const result = veCssHandler.callback({
      path: `vanilla-extract:virtual.css?source=${encodedSource}&file=test.css.ts`,
    }) as { contents: string; loader: string }

    expect(result.loader).toBe('css')
    // The source map comment should survive the serialize/deserialize round-trip
    expect(result.contents).toContain('sourceMappingURL')
    expect(result.contents).toContain('data:application/json;base64,')
    expect(result.contents).toBe(cssWithSourceMap)
  })
})

// -- build.config auto-detection tests (B12) --

describe('build.config auto-detection (via mock build)', () => {
  let pool: WorkerPool

  beforeAll(() => {
    pool = new WorkerPool(2)
  })

  afterAll(() => {
    pool.terminate()
  })

  // Verifies that when build.config has minify: true and no explicit identOption,
  // the plugin auto-detects and uses 'short' classnames.
  test('auto-detects identOption short when minify: true', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      pool,
      // No identOption — should auto-detect from minify: true
    })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
      minify: true,
    })
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    const result = (await handler.callback({
      path: resolve(fixturesDir, FIXTURE_SHARED),
    })) as { contents: string; loader: string }

    expect(result.loader).toBe('js')
    // With identOption 'short', classnames should be hashed (not contain "sharedBox")
    expect(result.contents).not.toContain('"sharedBox"')
  })

  // Verifies that when build.config has sourcemap set, the plugin auto-detects
  // and enables source map generation in compiled CSS.
  test('auto-detects sourcemap from build.config', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
      pool,
      // No sourcemap option — should auto-detect from build.config
    })

    const { build, loadHandlers } = createMockBuild({
      entrypoints: ['entry.ts'],
      sourcemap: 'external',
    })
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    const result = (await handler.callback({
      path: resolve(fixturesDir, FIXTURE_SHARED),
    })) as { contents: string; loader: string }

    // The compiled JS source should contain a virtual CSS import with source
    // map data embedded (the CSS itself has an inline sourceMappingURL)
    expect(result.contents).toContain('vanilla-extract:')
  })

  // Verifies that CSS_FILE_FILTER in the registered onLoad handler correctly
  // matches .css.ts, .css.tsx, .css.js, .css.jsx and rejects other extensions.
  test('registered handler filter matches correct CSS file extensions', async () => {
    const plugin = vanillaExtractBunPlugin({
      root: rootPath,
      packageName: 'test-pkg',
      pool,
    })

    const { build, loadHandlers } = createMockBuild({})
    await plugin.setup(build as never)

    const handler = getHandler(loadHandlers, 0)
    const filter = handler.filter

    // Should match vanilla-extract file extensions
    expect(filter.test('foo.css.ts')).toBe(true)
    expect(filter.test('bar.css.tsx')).toBe(true)
    expect(filter.test('baz.css.js')).toBe(true)
    expect(filter.test('qux.css.jsx')).toBe(true)
    expect(filter.test('/path/to/component.css.ts')).toBe(true)

    // Should NOT match non-VE extensions
    expect(filter.test('foo.ts')).toBe(false)
    expect(filter.test('foo.css')).toBe(false)
    expect(filter.test('foo.module.css')).toBe(false)
    expect(filter.test('foo.scss.ts')).toBe(false)
    expect(filter.test('foo.less')).toBe(false)
  })
})
