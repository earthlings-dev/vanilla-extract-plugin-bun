/**
 * @file Tests for the precompiled design system package generation pipeline.
 *
 * The `precompileDesignSystem` function compiles `.css.ts` files into standalone
 * `.css.js` + `styles.css` outputs that downstream apps can consume without
 * needing the vanilla-extract compiler or Bun plugin. These tests validate:
 *
 * - Explicit entry compilation (JS + CSS output, virtual import stripping)
 * - Automatic file discovery via `Bun.Glob` when no entries are specified
 * - Output consumability (exported classname strings, no VE dependencies)
 * - Output naming conventions (`.css.js`, not `.module.css`)
 * - Graceful handling of empty directories (warn + early return)
 * - Optional bytecode cache generation for faster downstream loading
 *
 * Each test writes to a temporary output directory that is cleaned up in
 * `afterEach` to ensure test isolation.
 *
 * @see src/precompile.ts for the implementation
 * @see architecture.md section 7.14 "Precompiled Design System Packages"
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { readlink, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { precompileDesignSystem } from '@earthlings/vanilla-extract-plugin-bun/precompile'

import { FIXTURE_BASIC, FIXTURE_SHARED, fixturesDir, rootPath, uniqueOutdir } from './test-helpers'

const PRECOMPILED_SHARED_JS = 'tests/fixtures/shared.css.js'
const OUTPUT_STYLES_CSS = 'styles.css'

describe('precompileDesignSystem', () => {
  let outdir: string

  // Create a unique output directory per test to avoid rerunEach collisions.
  beforeEach(() => {
    outdir = uniqueOutdir('precompile-test')
  })

  // Clean up the temp output directory after each test to prevent
  // cross-test contamination from leftover files.
  afterEach(async () => {
    const { rm } = await import('node:fs/promises')
    await rm(outdir, { recursive: true, force: true })
  })

  /**
   * Core happy path: compile an explicit entry file and verify that both
   * the standalone JS output and the merged CSS file are produced. Also
   * checks that the virtual CSS import (`vanilla-extract:virtual.css?...`)
   * is stripped from the JS -- it's only meaningful inside the bundler
   * pipeline and must not appear in precompiled output.
   */
  test('precompiles explicit entries to JS + CSS', async () => {
    await precompileDesignSystem({
      entries: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      rootPath,
      packageName: 'test-pkg',
      identOption: 'short',
    })

    // Check JS output exists
    const jsFile = Bun.file(join(outdir, PRECOMPILED_SHARED_JS))
    expect(await jsFile.exists()).toBe(true)
    const jsContent = await jsFile.text()
    expect(jsContent).toContain('export')
    // Should NOT contain virtual CSS import (stripped)
    expect(jsContent).not.toContain('vanilla-extract:virtual.css')

    // Check merged CSS output exists
    const cssFile = Bun.file(join(outdir, OUTPUT_STYLES_CSS))
    expect(await cssFile.exists()).toBe(true)
    const cssContent = await cssFile.text()
    expect(cssContent).toContain('padding')
  })

  /**
   * Verifies the auto-discovery path: when no `entries` are provided,
   * `precompileDesignSystem` uses `Bun.Glob` to find all `.css.ts` files
   * under `rootPath`. Creates a temporary source directory with a single
   * `.css.ts` file and confirms it gets discovered and compiled.
   */
  test('auto-discovers .css.ts files via Bun.Glob when no entries provided', async () => {
    const tmpSrc = join(import.meta.dir, `.tmp-precompile-glob-${crypto.randomUUID().slice(0, 8)}`)
    const { rm } = await import('node:fs/promises')

    try {
      // Create a temp directory with .css.ts files
      await Bun.write(
        join(tmpSrc, 'a.css.ts'),
        `import { style } from '@vanilla-extract/css';
export const box = style({ padding: '4px' });`,
      )

      await precompileDesignSystem({
        outdir,
        rootPath: tmpSrc,
        packageName: 'glob-test',
        identOption: 'short',
      })

      const cssFile = Bun.file(join(outdir, OUTPUT_STYLES_CSS))
      expect(await cssFile.exists()).toBe(true)
      const cssContent = await cssFile.text()
      expect(cssContent).toContain('padding')
    } finally {
      await rm(tmpSrc, { recursive: true, force: true })
      await rm(outdir, { recursive: true, force: true })
    }
  })

  /**
   * Validates that the precompiled JS output is self-contained: it should
   * export plain classname strings (e.g., `export var sharedBox = "..."`)
   * that downstream apps can import without needing the vanilla-extract
   * compiler or plugin at all.
   */
  test('precompiled JS is consumable without VE plugin', async () => {
    await precompileDesignSystem({
      entries: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      rootPath,
      packageName: 'test-pkg',
      identOption: 'short',
    })

    const jsPath = join(outdir, PRECOMPILED_SHARED_JS)
    const jsFile = Bun.file(jsPath)
    expect(await jsFile.exists()).toBe(true)

    const jsContent = await jsFile.text()
    // Should export string classnames
    const mod = (await import(jsPath)) as { sharedBox: string }
    expect(mod.sharedBox).toBeString()
    expect(await Bun.file(join(outdir, OUTPUT_STYLES_CSS)).text()).toContain(mod.sharedBox)
    expect(new Bun.Transpiler({ loader: 'js' }).scanImports(jsContent)).toEqual([])
  })

  /**
   * Guards against a naming regression: output files should use the `.css.js`
   * extension (matching the `.css.ts` source convention), NOT the `.module.css`
   * pattern used by CSS Modules. This distinction matters because bundlers
   * treat `.module.css` files specially, which would break precompiled imports.
   */
  test('output filenames do not match .module.css pattern', async () => {
    await precompileDesignSystem({
      entries: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      rootPath,
      packageName: 'test-pkg',
    })

    // The output should be .css.js, not .module.css
    const jsPath = join(outdir, PRECOMPILED_SHARED_JS)
    expect(await Bun.file(jsPath).exists()).toBe(true)
    expect(jsPath).not.toContain('.module.css')
  })

  /**
   * Edge case: when no `.css.ts` files are found (neither explicit entries
   * nor glob matches), the function should emit a console warning and return
   * early without creating any output files. Verifies both the warning
   * message and the absence of `styles.css`.
   */
  test('warns and returns early when no entries found', async () => {
    const { rm, mkdir } = await import('node:fs/promises')
    const emptyDir = join(import.meta.dir, `.tmp-precompile-empty-${crypto.randomUUID().slice(0, 8)}`)
    await mkdir(emptyDir, { recursive: true })

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {
      /* suppressed */
    })

    try {
      // No .css.ts files in the empty directory → should warn and return
      await precompileDesignSystem({
        outdir,
        rootPath: emptyDir,
        packageName: 'empty-test',
      })

      expect(warnSpy).toHaveBeenCalledWith('[vanilla-extract] No .css.ts files found to precompile')
      // The styles.css should NOT be created since there were no entries
      expect(await Bun.file(join(outdir, OUTPUT_STYLES_CSS)).exists()).toBe(false)
    } finally {
      warnSpy.mockRestore()
      await rm(emptyDir, { recursive: true, force: true })
    }
  })

  /**
   * B15: Verifies that the glob auto-discovery ignores dotfiles (dot: false)
   * when scanning for .css.ts files. Creates a temp directory with both
   * a regular .css.ts file and a hidden .hidden.css.ts file, and confirms
   * only the regular file's CSS appears in the output.
   */
  test('glob discovery ignores dotfiles', async () => {
    const tmpSrc = join(import.meta.dir, `.tmp-precompile-dotfile-${crypto.randomUUID().slice(0, 8)}`)
    const { rm } = await import('node:fs/promises')

    try {
      // Create a visible .css.ts file
      await Bun.write(
        join(tmpSrc, 'visible.css.ts'),
        `import { style } from '@vanilla-extract/css';
export const box = style({ padding: '8px' });`,
      )

      // Create a hidden (dotfile) .css.ts file
      await Bun.write(
        join(tmpSrc, '.hidden.css.ts'),
        `import { style } from '@vanilla-extract/css';
export const secret = style({ margin: '999px' });`,
      )

      await precompileDesignSystem({
        outdir,
        rootPath: tmpSrc,
        packageName: 'dotfile-test',
        identOption: 'short',
      })

      const cssFile = Bun.file(join(outdir, OUTPUT_STYLES_CSS))
      expect(await cssFile.exists()).toBe(true)
      const cssContent = await cssFile.text()

      // The visible file's CSS should be present
      expect(cssContent).toContain('padding')

      // The hidden file's distinctive CSS (margin: 999px) should NOT be present
      // because dot: false in the glob options excludes dotfiles
      expect(cssContent).not.toContain('999px')
    } finally {
      await rm(tmpSrc, { recursive: true, force: true })
      await rm(outdir, { recursive: true, force: true })
    }
  })

  /**
   * Validates the optional bytecode caching feature: when `bytecodeCache: true`
   * is set, an additional `Bun.build` pass with `bytecode: true` should produce
   * a `bytecode/` subdirectory in the output. This allows downstream Bun
   * consumers to skip the parse/compile step for faster cold starts.
   */
  test('generates bytecode cache when bytecodeCache is true', async () => {
    await precompileDesignSystem({
      entries: [resolve(fixturesDir, FIXTURE_SHARED)],
      outdir,
      rootPath,
      packageName: 'test-pkg',
      identOption: 'short',
      bytecodeCache: true,
    })

    // JS output should exist
    const jsPath = join(outdir, PRECOMPILED_SHARED_JS)
    expect(await Bun.file(jsPath).exists()).toBe(true)

    // Bytecode directory should exist
    const bytecodeDir = join(outdir, 'bytecode')
    const { stat } = await import('node:fs/promises')
    const stats = await stat(bytecodeDir)
    expect(stats.isDirectory()).toBe(true)
    const bytecode = [...new Bun.Glob('**/*.jsc').scanSync({ cwd: bytecodeDir })]
    expect(bytecode).toHaveLength(1)
    const [cache] = bytecode
    if (cache) expect(Bun.file(join(bytecodeDir, cache)).size).toBeGreaterThan(0)
  })
  test('deduplicates entries and styles while preserving dependency order', async () => {
    const files = [FIXTURE_SHARED, FIXTURE_BASIC, FIXTURE_SHARED].map((name) => resolve(fixturesDir, name))
    await precompileDesignSystem({ outdir, rootPath, entries: files, concurrency: 2 })
    const css = await Bun.file(join(outdir, OUTPUT_STYLES_CSS)).text()
    expect(css.match(/box-sizing:/g)).toHaveLength(1)
    expect(css.indexOf('box-sizing:')).toBeLessThan(css.indexOf('cursor:'))
  })

  test('rejects a path outside the output tree before writing the first file', async () => {
    const bad = await precompileDesignSystem({
      outdir,
      rootPath: fixturesDir,
      entries: [FIXTURE_SHARED, '../escape.css.ts'],
    }).catch((error: unknown) => error)
    expect(bad).toBeInstanceOf(Error)
    expect(await Bun.file(join(outdir, 'shared.css.js')).exists()).toBe(false)
  })

  test('publication leaves a dangling output link intact', async () => {
    const target = outdir + '-absent'
    await symlink(target, outdir, 'dir')
    const result = precompileDesignSystem({ rootPath: fixturesDir, entries: [FIXTURE_SHARED], outdir })
    expect(await result.catch((error: unknown) => error)).toMatchObject({
      message: 'Refusing to replace a linked output directory',
    })
    expect(await readlink(outdir)).toBe(target)
  })

  test('a failed bytecode build preserves the last release and successful publication prunes obsolete files', async () => {
    const options = { rootPath: fixturesDir, outdir, minify: true, precompress: true }
    await precompileDesignSystem({ ...options, entries: [FIXTURE_SHARED, 'large.css.ts'] })
    const css = join(outdir, OUTPUT_STYLES_CSS)
    const original = await Bun.file(css).text()
    expect(Bun.gunzipSync(Buffer.from(await Bun.file(css + '.gz').bytes())).length).toBe(
      Buffer.byteLength(original),
    )
    expect(await Bun.file(css + '.br').exists()).toBe(true)
    await Bun.write(join(outdir, 'keep.txt'), 'caller')
    const broken = await precompileDesignSystem({
      ...options,
      entries: ['function-serializer.css.ts'],
      bytecodeCache: true,
    }).catch((error: unknown) => error)
    expect(broken).toBeInstanceOf(Error)
    expect(await Bun.file(css).text()).toBe(original)
    await precompileDesignSystem({ ...options, entries: [FIXTURE_SHARED], precompress: false })
    expect(await Bun.file(join(outdir, 'large.css.js')).exists()).toBe(false)
    expect(await Bun.file(css + '.gz').exists()).toBe(false)
    expect(await Bun.file(join(outdir, 'keep.txt')).text()).toBe('caller')
    expect(await Bun.file(css).text()).toContain('padding')
  })
})
