/**
 * Tests for watch mode / HMR integration.
 *
 * This test file is sequential (not `*.concurrent.test.ts`) because it
 * manages shared filesystem state (temporary fixture files) and spawns
 * worker pools that must be properly cleaned up between tests.
 *
 * These tests verify two key watch mode mechanisms:
 *
 * 1. **Synthetic dependency imports (production mode)**: When `.css.ts`
 *    files import other `.css.ts` files, the inner `Bun.build` tracks
 *    these as `watchFiles`. The production compiler (`compileProd`)
 *    injects no-op `import` statements (tagged `ve-watch-dep`) into
 *    the returned JS source. This makes Bun's outer module graph aware
 *    of transitive dependencies that it would otherwise miss, since the
 *    inner build runs in a worker subprocess.
 *
 * 2. **Cache invalidation on dependency changes**: The `CompilationCache`
 *    tracks file hashes for all `watchFiles`. When a dependency changes
 *    (detected via hash mismatch), the cache entry is invalidated and
 *    recompilation is triggered. The `invalidate()` method also cascades
 *    to all files that depend on the changed file.
 *
 * Test fixtures use a temporary directory with two files:
 * - `theme.css.ts` -- defines a CSS variable and themed style
 * - `button.css.ts` -- imports the variable from `theme.css.ts`
 * This creates a transitive dependency chain for testing watch propagation.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { join, resolve } from 'node:path'

import { CompilationCache } from '../src/cache'
import { compileProd } from '../src/compiler'
import { WorkerPool } from '../src/workerPool'
import { FIXTURE_BUTTON, FIXTURE_THEME } from './test-helpers'

/** Creates a unique temporary directory path to avoid collisions across rerunEach reruns. */
function uniqueTmpDir(): string {
  return join(import.meta.dir, `.tmp-watch-test-${crypto.randomUUID().slice(0, 8)}`)
}
/** Project root path, used as the base for relative path computation in file scopes. */
const rootPath = resolve(import.meta.dir, '..')

describe('watch mode', () => {
  let pool: WorkerPool
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = uniqueTmpDir()
    // Create temp fixtures for mutation testing.
    // theme.css.ts defines a CSS variable; button.css.ts imports it,
    // creating a transitive dependency that watch mode must track.
    await Bun.write(
      join(tmpDir, FIXTURE_THEME),
      `import { createVar, style } from '@vanilla-extract/css';
export const color = createVar();
export const themed = style({ vars: { [color]: 'red' } });`,
    )
    await Bun.write(
      join(tmpDir, FIXTURE_BUTTON),
      `import { style } from '@vanilla-extract/css';
import { color } from './theme.css.ts';
export const btn = style({ color: color });`,
    )
  })

  afterEach(async () => {
    // Worker pool must be terminated to avoid orphaned subprocesses.
    pool.terminate()
    const { rm } = await import('node:fs/promises')
    await rm(tmpDir, { recursive: true, force: true })
  })

  /**
   * Verifies that the production JS output contains synthetic `import`
   * statements tagged with `ve-watch-dep`. These imports are no-ops at
   * runtime but make Bun's outer module graph tracker aware of transitive
   * `.css.ts` dependencies discovered during the inner `Bun.build`.
   * Without these, changing `theme.css.ts` would not trigger a rebuild
   * of `button.css.ts` in `bun build --watch` mode.
   */
  test('production output includes synthetic watch dependency imports', async () => {
    pool = new WorkerPool(2)

    const result = await compileProd(pool, {
      filePath: join(tmpDir, FIXTURE_BUTTON),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    // jsSource should contain ve-watch-dep imports for transitive .css.ts deps
    expect(result.jsSource).toContain('ve-watch-dep')
    // Should reference theme.css.ts as a dependency
    expect(result.jsSource).toContain(FIXTURE_THEME)
  })

  /**
   * Ensures that `watchFiles` in the compilation result includes both the
   * entry file and its transitive dependencies. The cache uses these paths
   * to detect when a recompile is needed.
   */
  test('watchFiles includes transitive dependencies', async () => {
    pool = new WorkerPool(2)

    const result = await compileProd(pool, {
      filePath: join(tmpDir, FIXTURE_BUTTON),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    // watchFiles should include both the entry and its dependency
    const hasButton = result.watchFiles.some((f) => f.includes(FIXTURE_BUTTON))
    const hasTheme = result.watchFiles.some((f) => f.includes(FIXTURE_THEME))
    expect(hasButton).toBe(true)
    expect(hasTheme).toBe(true)
  })

  /**
   * Tests the hash-based staleness detection in CompilationCache.
   *
   * Flow:
   * 1. First compile: cache miss, compiles and stores result + file hashes.
   * 2. Second compile (no changes): cache hit, compile function NOT called.
   * 3. Mutate `theme.css.ts` (change 'red' to 'blue'): the dependency's
   *    file hash changes, so the cache detects staleness and recompiles.
   *
   * This simulates what happens during `bun build --watch` when a
   * transitive dependency is edited.
   */
  test('cache detects dependency change and recompiles', async () => {
    pool = new WorkerPool(2)

    const cache = new CompilationCache()
    let compileCount = 0

    const compile = () => {
      compileCount++
      return compileProd(pool, {
        filePath: join(tmpDir, FIXTURE_BUTTON),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      })
    }

    // First compile
    await cache.getOrCompile(join(tmpDir, FIXTURE_BUTTON), compile)
    expect(compileCount).toBe(1)

    // No change -- should use cache
    await cache.getOrCompile(join(tmpDir, FIXTURE_BUTTON), compile)
    expect(compileCount).toBe(1)

    // Change the dependency (red -> blue)
    await Bun.write(
      join(tmpDir, FIXTURE_THEME),
      `import { createVar, style } from '@vanilla-extract/css';
export const color = createVar();
export const themed = style({ vars: { [color]: 'blue' } });`,
    )

    // Should detect stale dependency and recompile
    await cache.getOrCompile(join(tmpDir, FIXTURE_BUTTON), compile)
    expect(compileCount).toBe(2)
  })

  /**
   * Tests that `cache.invalidate()` cascades invalidation to dependent files.
   *
   * Unlike the hash-based staleness test above (which detects changes via
   * file content hashing), this test verifies the explicit invalidation API:
   * calling `cache.invalidate(themePath)` should also invalidate
   * `button.css.ts` because it depends on `theme.css.ts`. This is the
   * mechanism used by dev mode's file watchers to propagate changes through
   * the dependency chain.
   */
  test('cache.invalidate cascades to dependent files', async () => {
    pool = new WorkerPool(2)

    const cache = new CompilationCache()
    let compileCount = 0
    const compile = () => {
      compileCount++
      return compileProd(pool, {
        filePath: join(tmpDir, FIXTURE_BUTTON),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      })
    }

    const lastResult = await cache.getOrCompile(join(tmpDir, FIXTURE_BUTTON), compile)
    expect(compileCount).toBe(1)

    // Find the actual theme dependency path as stored in watchFiles
    const themeDep = lastResult.watchFiles.find((f: string) => f.includes(FIXTURE_THEME))
    expect(themeDep).toBeDefined()

    // Invalidate using the actual path from watchFiles --
    // this should cascade and also invalidate button.css.ts
    if (themeDep) {
      cache.invalidate(themeDep)
    }

    // Should recompile because the cache entry was invalidated
    await cache.getOrCompile(join(tmpDir, FIXTURE_BUTTON), compile)
    expect(compileCount).toBe(2)
  })
})
