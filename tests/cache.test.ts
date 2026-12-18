/**
 * Tests for CompilationCache — the content-hash compilation cache with dependency tracking.
 *
 * CompilationCache avoids redundant recompilation during watch mode and large builds by
 * caching `ProdCompileResult` entries keyed by file path, validated via `Bun.hash` (Wyhash)
 * content hashes. Each cache entry tracks:
 * - The source file's own content hash (to detect direct edits)
 * - Content hashes of all dependencies (from `watchFiles`) to detect transitive changes
 *
 * These tests verify the core cache contract:
 * - First access triggers compilation (cold cache)
 * - Repeated access with unchanged content returns cached result (warm cache)
 * - Source file changes trigger recompilation (hash mismatch)
 * - Dependency file changes trigger recompilation (transitive staleness)
 * - `invalidate()` cascades: invalidating a dependency also evicts entries that depend on it
 * - `clear()` evicts all entries unconditionally
 *
 * Each test creates real files on disk (in a temporary directory) so that `Bun.file().text()`
 * and `Bun.hash()` operate on actual file system content, matching production behavior.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { CompilationCache } from '../src/cache'

const FIXTURE_MAIN = 'main.css.ts'
const FIXTURE_DEP = 'dep.css.ts'

/** Creates a unique temp directory to avoid collisions across rerunEach reruns. */
function uniqueTmpDir(): string {
  return join(import.meta.dir, `.tmp-cache-test-${crypto.randomUUID().slice(0, 8)}`)
}

/** Helper to write a file into a temp directory by relative name. */
async function writeFile(dir: string, name: string, content: string) {
  await Bun.write(join(dir, name), content)
}

describe('CompilationCache', () => {
  test('shares a pending compile and prevents invalidation from publishing its result', async () => {
    const cache = new CompilationCache()
    const path = join(tmpDir, FIXTURE_MAIN)
    const dep = join(tmpDir, FIXTURE_DEP)
    const first = {
      jsSource: 'export const color = "red"',
      css: '.a{color:red}',
      serializedCss: '',
      watchFiles: [path, dep],
      sourceLineMaps: {},
    }
    const second = { ...first, css: '.a{color:blue}' }
    const hold = Promise.withResolvers<typeof first>()
    const pending = cache.getOrCompile(path, () => hold.promise)
    expect(cache.getOrCompile(path, () => Promise.resolve(second))).toBe(pending)
    cache.invalidate(dep)
    expect(await cache.getOrCompile(path, () => Promise.resolve(second))).toBe(second)
    hold.resolve(first)
    expect(await pending).toBe(first)
    expect(await cache.getOrCompile(path, () => Promise.resolve(first))).toBe(second)
  })

  let tmpDir: string

  // Set up fresh fixture files before each test so content hashes are deterministic.
  // main.css.ts acts as the primary file under compilation; dep.css.ts acts as a dependency.
  beforeEach(async () => {
    tmpDir = uniqueTmpDir()
    await Bun.write(join(tmpDir, FIXTURE_MAIN), 'const x = style({ color: "red" });')
    await Bun.write(join(tmpDir, FIXTURE_DEP), 'export const shared = "blue";')
  })

  // Clean up temp directory after each test to prevent cross-test contamination.
  afterEach(async () => {
    const { rm } = await import('node:fs/promises')
    await rm(tmpDir, { recursive: true, force: true })
  })

  // Verifies that the compile function is invoked on the very first access (cold cache).
  // This is the baseline behavior: no cached entry exists, so compileFn must run.
  test('calls compileFn on first access', async () => {
    const cache = new CompilationCache()
    let called = false

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), () => {
      called = true
      return Promise.resolve({
        jsSource: 'export var x = "abc";',
        css: '.abc { color: red; }',
        serializedCss: 'encoded',
        watchFiles: [join(tmpDir, FIXTURE_MAIN)],
        sourceLineMaps: {},
      })
    })

    expect(called).toBe(true)
  })

  // Verifies warm cache behavior: when file content is unchanged between accesses,
  // the cache returns the stored result without invoking compileFn a second time.
  // This is the primary performance optimization — Bun.hash content comparison avoids
  // redundant Bun.build() calls which dominate compilation time.
  test('returns cached result on second access with same content', async () => {
    const cache = new CompilationCache()
    let callCount = 0

    const compileFn = () => {
      callCount++
      return Promise.resolve({
        jsSource: 'export var x = "abc";',
        css: '.abc { color: red; }',
        serializedCss: 'encoded',
        watchFiles: [join(tmpDir, FIXTURE_MAIN)],
        sourceLineMaps: {},
      })
    }

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)

    expect(callCount).toBe(1)
  })

  // Verifies that modifying the source file's content triggers recompilation.
  // The cache detects staleness by comparing the current Bun.hash of the file on disk
  // against the stored sourceHash. When the file content changes ("red" -> "blue"),
  // the hash differs and compileFn is invoked again.
  test('recompiles when source content changes', async () => {
    const cache = new CompilationCache()
    let callCount = 0

    const compileFn = () => {
      callCount++
      return Promise.resolve({
        jsSource: `var x = ${String(callCount)};`,
        css: `.cls${String(callCount)} { }`,
        serializedCss: `enc${String(callCount)}`,
        watchFiles: [join(tmpDir, FIXTURE_MAIN)],
        sourceLineMaps: {},
      })
    }

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(1)

    // Mutate the source file to change its content hash
    await writeFile(tmpDir, FIXTURE_MAIN, 'const x = style({ color: "blue" });')
    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(2)
  })

  // Verifies transitive staleness detection: even when the primary source file is unchanged,
  // modifying a dependency file (listed in watchFiles) triggers recompilation. The cache checks
  // content hashes for all dependency paths stored in `CacheEntry.dependencyHashes`. This is
  // essential for vanilla-extract's inter-file import pattern where button.css.ts may import
  // from theme.css.ts — a change to the theme must recompile the button.
  test('recompiles when dependency content changes', async () => {
    const cache = new CompilationCache()
    let callCount = 0

    const compileFn = () => {
      callCount++
      return Promise.resolve({
        jsSource: `var x = ${String(callCount)};`,
        css: `.cls { }`,
        serializedCss: 'enc',
        // watchFiles includes both the main file and its dependency
        watchFiles: [join(tmpDir, FIXTURE_MAIN), join(tmpDir, FIXTURE_DEP)],
        sourceLineMaps: {},
      })
    }

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(1)

    // Mutate the dependency file while leaving the source file unchanged
    await writeFile(tmpDir, FIXTURE_DEP, 'export const shared = "green";')
    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(2)
  })

  // Verifies cascading invalidation: calling `invalidate()` on a dependency path removes
  // not only that file's own cache entry (if any) but also any entry whose
  // `dependencyHashes` map contains the invalidated path. This cascading behavior is
  // critical for watch mode — when dep.css.ts changes, all files that imported it
  // (like main.css.ts) must be evicted from the cache so they recompile on next access.
  test('invalidate removes entry and dependents', async () => {
    const cache = new CompilationCache()
    let callCount = 0

    const compileFn = () => {
      callCount++
      return Promise.resolve({
        jsSource: `var x = ${String(callCount)};`,
        css: `.cls { }`,
        serializedCss: 'enc',
        watchFiles: [join(tmpDir, FIXTURE_MAIN), join(tmpDir, FIXTURE_DEP)],
        sourceLineMaps: {},
      })
    }

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(1)

    // Invalidate the dependency — this should cascade to evict main.css.ts's entry too
    cache.invalidate(join(tmpDir, FIXTURE_DEP))

    // Next access should trigger recompilation since the entry was cascade-evicted
    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(2)
  })

  // Verifies that `clear()` unconditionally evicts all entries, forcing full recompilation
  // on subsequent access regardless of content changes. This is used when creating a
  // fresh build context (e.g., a new Bun.build() call creates a fresh cache).
  test('clear removes all entries', async () => {
    const cache = new CompilationCache()
    let callCount = 0

    const compileFn = () => {
      callCount++
      return Promise.resolve({
        jsSource: 'var x = 1;',
        css: '.cls { }',
        serializedCss: 'enc',
        watchFiles: [join(tmpDir, FIXTURE_MAIN)],
        sourceLineMaps: {},
      })
    }

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(1)

    // Wipe the entire cache — no content changes needed to trigger recompilation
    cache.clear()

    await cache.getOrCompile(join(tmpDir, FIXTURE_MAIN), compileFn)
    expect(callCount).toBe(2)
  })
})
