/**
 * Tests for the public API surface exported from `src/index.ts`.
 *
 * Validates the dev-mode CSS access functions (`getCss`, `getCssForFile`)
 * and confirms that serialization utilities (`serializeCss`, `deserializeCss`)
 * are properly re-exported from the main entry point.
 *
 * These tests are stateless and run concurrently (`.concurrent.test.ts`).
 * They do NOT exercise the full plugin pipeline (which requires `Bun.build`
 * or `Bun.plugin` context) -- they only verify the standalone utility
 * functions and re-exports that consumers may import directly.
 *
 * @module tests/index.concurrent.test
 */
import { describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { deserializeCss, getCss, getCssForFile, serializeCss, vanillaExtractBunPlugin } from '../src/index'

describe('getCss / getCssForFile', () => {
  // In test context, no plugin has run, so the internal cssMap is empty.
  // getCss() should still return a valid string (empty string from joining
  // an empty Map's values).
  test('getCss returns a string', () => {
    const css = getCss()
    expect(typeof css).toBe('string')
  })

  // getCssForFile looks up a specific file path in the cssMap. For a path
  // that was never compiled, it should return undefined (not throw).
  test('getCssForFile returns undefined for unknown path', () => {
    const css = getCssForFile('/nonexistent/path.css.ts')
    expect(css).toBeUndefined()
  })
})

describe('re-exported serialize functions', () => {
  // Confirms that serializeCss and deserializeCss are re-exported from the
  // main entry point. These are used by consumers for SSR critical CSS
  // extraction and by the precompile tool.
  test('serializeCss and deserializeCss are re-exported', () => {
    expect(typeof serializeCss).toBe('function')
    expect(typeof deserializeCss).toBe('function')
  })
})

// -- Package-level assertions (B21-B23) --

describe('package.json constraints', () => {
  const pkgPath = resolve(import.meta.dir, '../package.json')

  test('the package uses Oxc as its only parser dependency', async () => {
    const pkg = (await Bun.file(pkgPath).json()) as {
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    const dependencies = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })
    expect(pkg.dependencies['oxc-parser']).toBeDefined()
    expect(dependencies.filter((name) => /^(?:esbuild(?:$|-)|@swc\/|@babel\/|babel-)/.test(name))).toEqual([])
  })

  test('consumers and the local fixture matrix use the same vanilla-extract requirements', async () => {
    const pkg = (await Bun.file(pkgPath).json()) as {
      devDependencies: Record<string, string>
      peerDependencies: Record<string, string>
    }
    for (const [key, version] of Object.entries(pkg.devDependencies)) {
      if (key.startsWith('@vanilla-extract/')) expect(pkg.peerDependencies[key]).toBe(version)
    }
  })

  test('all package entry points and the subprocess exclude comparison tooling', async () => {
    const pkg = await import('../package.json')
    const excluded =
      /^(?:vite|vitest|rolldown|@rolldown\/[^/]+|esbuild|@vanilla-extract\/(?:vite|esbuild)-plugin)(?:\/|$)/
    const entries = Object.values(pkg.exports).flatMap((item) =>
      typeof item === 'string' ? [item] : Object.values(item),
    )
    const result = await Bun.build({
      target: 'bun',
      entrypoints: [...new Set([...entries, './src/worker.ts'])],
      packages: 'external',
      metafile: true,
    })
    if (!result.metafile) throw new Error('Missing entry point graph')
    const imports = Object.values(result.metafile.inputs).flatMap((input) =>
      input.imports.map((item) => item.original ?? item.path),
    )
    expect(imports).toContain('oxc-parser')
    expect(
      [...imports, ...Object.keys(pkg.dependencies), ...Object.keys(pkg.peerDependencies)].filter((name) =>
        excluded.test(name),
      ),
    ).toEqual([])
  })

  // B23: Package uses the `bun` export condition, indicating it ships
  // TypeScript source directly as entry points (Bun-native, no build step).
  test('package.json exports include bun condition', async () => {
    const pkg = (await Bun.file(pkgPath).json()) as Record<string, unknown>
    const exports = pkg['exports'] as Record<string, Record<string, string>> | undefined
    expect(exports).toBeDefined()
    const root = exports?.['.']
    expect(root).toBeDefined()
    const bunEntry = root?.['bun']
    expect(bunEntry).toBeDefined()
    // The bun condition should point to a .ts file (TypeScript source entry)
    expect(bunEntry).toMatch(/\.ts$/)
  })
})

// -- CSS_FILE_FILTER and macro file assertions (B18, B19) --

describe('CSS_FILE_FILTER regex behavior', () => {
  // Helper: creates a minimal mock build to capture the onLoad filter regex
  function captureFilterRegex(): RegExp | undefined {
    const plugin = vanillaExtractBunPlugin({ root: process.cwd() })
    const loadHandlers: { filter: RegExp }[] = []
    const build = {
      config: { entrypoints: ['/fake.ts'] },
      onLoad(opts: { filter: RegExp }, callback: (...args: unknown[]) => unknown) {
        loadHandlers.push({ filter: opts.filter })
        void callback
      },
      onResolve(opts: { filter: RegExp }, callback: (...args: unknown[]) => unknown) {
        void opts
        void callback
      },
      onEnd(callback: (...args: unknown[]) => unknown) {
        void callback
      },
    }
    void plugin.setup(build as never)
    return loadHandlers[0]?.filter
  }

  // B19: Test the filter regex indirectly via the mock build pattern
  test('registered handler filter matches .css.ts/tsx/js/jsx extensions', () => {
    const filter = captureFilterRegex()
    expect(filter).toBeDefined()

    // Should match vanilla-extract style file extensions
    expect(filter?.test('component.css.ts')).toBe(true)
    expect(filter?.test('component.css.tsx')).toBe(true)
    expect(filter?.test('component.css.js')).toBe(true)
    expect(filter?.test('component.css.jsx')).toBe(true)

    // Should NOT match non-VE extensions
    expect(filter?.test('component.ts')).toBe(false)
    expect(filter?.test('styles.css')).toBe(false)
    expect(filter?.test('styles.module.css')).toBe(false)
    expect(filter?.test('styles.scss.ts')).toBe(false)
  })

  // B18: Macro files are css.ts and theme.ts, not *.css.ts, so they
  // should NOT match the CSS_FILE_FILTER.
  test('macro files do not match CSS_FILE_FILTER', () => {
    const filter = captureFilterRegex()
    expect(filter).toBeDefined()

    // Macro files are src/macros/css.ts and src/macros/theme.ts
    // They end in .ts, not .css.ts
    expect(filter?.test('src/macros/css.ts')).toBe(false)
    expect(filter?.test('src/macros/theme.ts')).toBe(false)
  })
})
