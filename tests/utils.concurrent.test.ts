/**
 * Tests for utility functions in `src/utils.ts`.
 *
 * The utility module provides filesystem traversal helpers used throughout
 * the plugin for package discovery:
 *
 *   - `findUp(filename, startDir)` — Walks parent directories upward from
 *     `startDir` looking for a file named `filename`. Uses `Bun.file().exists()`
 *     for existence checks (async, no `fs.existsSync`). Returns the full path
 *     if found, `null` if it reaches the filesystem root without finding it.
 *
 *   - `findPackageName(filePath)` — Finds the nearest `package.json` above
 *     `filePath` via `findUp`, parses it with `Bun.file().json()`, and returns
 *     the `name` field. Returns `''` if no package.json is found, if it lacks
 *     a `name` field, or if the JSON is invalid. The package name is used in
 *     vanilla-extract's file scope format (`${filePath}$$$${packageName}`) for
 *     stable classname hashing across different project structures.
 *
 * This is a concurrent test file (*.concurrent.test.ts) because `findUp` and
 * `findPackageName` are stateless async functions with no shared mutable state.
 * Tests that create temp directories clean up after themselves in `finally` blocks.
 *
 * @module tests/utils.concurrent.test
 */
import { describe, expect, test } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { findPackageName, findUp } from '../src/utils'

/** Project root directory, used as a reference for relative path lookups. */
const rootPath = join(import.meta.dir, '..')

const PACKAGE_JSON = 'package.json'
const FIXTURE_BASIC_PATH = 'tests/fixtures/basic.css.ts'
const SRC_INDEX_PATH = 'src/index.ts'

/**
 * Tests for `findUp()` — a Bun-native reimplementation of the common
 * "find-up" pattern (walking parent directories to locate a config file).
 * Uses `Bun.file(candidate).exists()` instead of `fs.existsSync` for
 * non-blocking, Bun-optimized existence checks.
 */
describe('findUp', () => {
  /** Starting from a deeply nested fixture file, `findUp` should walk up and find the project root's package.json. */
  test('finds package.json from a nested directory', async () => {
    const result = await findUp(PACKAGE_JSON, join(rootPath, FIXTURE_BASIC_PATH))
    expect(result).not.toBeNull()
    expect(result).toContain(PACKAGE_JSON)
  })

  /** When starting from a file directly in the project root, the traversal should find package.json immediately. */
  test('finds package.json from the root itself', async () => {
    const result = await findUp(PACKAGE_JSON, join(rootPath, SRC_INDEX_PATH))
    expect(result).not.toBeNull()
    expect(result).toContain(PACKAGE_JSON)
  })

  /** When the target filename does not exist anywhere up the directory tree, `findUp` should return null. */
  test('returns null for a nonexistent filename', async () => {
    const result = await findUp(
      'this-file-definitely-does-not-exist-12345.xyz',
      join(rootPath, SRC_INDEX_PATH),
    )
    expect(result).toBeNull()
  })

  /** `findUp` is generic — it works for any filename, not just package.json. Here it locates tsconfig.json. */
  test('finds tsconfig.json', async () => {
    const result = await findUp('tsconfig.json', join(rootPath, FIXTURE_BASIC_PATH))
    expect(result).not.toBeNull()
    expect(result).toContain('tsconfig.json')
  })
})

/**
 * Tests for `findPackageName()` — resolves the npm package name for a given
 * file path by locating and parsing the nearest `package.json`.
 *
 * The package name is critical for vanilla-extract's file scope mechanism:
 * it forms part of the file scope key (`${filePath}$$$${packageName}`) which
 * ensures classname hashes are stable across different project structures
 * and monorepo setups. An empty string fallback ensures the plugin degrades
 * gracefully when no package.json is found or when it is malformed.
 */
describe('findPackageName', () => {
  /** For a file within this project, `findPackageName` should return the project's name from package.json. */
  test('returns the package name for a file in this project', async () => {
    const name = await findPackageName(join(rootPath, SRC_INDEX_PATH))
    expect(typeof name).toBe('string')
    expect(name.length).toBeGreaterThan(0)
  })

  /**
   * For a path that does not exist on disk, `findUp` walks to the filesystem
   * root (`/`) without finding a package.json, so `findPackageName` returns `''`.
   * This exercises the null return path of `findUp`.
   */
  test('returns empty string for a deeply nested nonexistent path', async () => {
    const name = await findPackageName('/nonexistent/deep/path/file.ts')
    expect(name).toBe('')
  })

  /**
   * Cross-checks that `findPackageName` returns the exact `name` field from
   * the nearest package.json by independently reading and parsing the same file.
   * This ensures the function is not returning a hardcoded or cached value.
   */
  test('returns the name field from the nearest package.json', async () => {
    const name = await findPackageName(join(rootPath, FIXTURE_BASIC_PATH))
    // Should match the project's package.json name
    const pkg = (await Bun.file(join(rootPath, PACKAGE_JSON)).json()) as { name: string }
    expect(name).toBe(pkg.name)
  })

  /**
   * When the nearest package.json exists but has no `name` field (e.g., a
   * private workspace root or an incomplete package.json), `findPackageName`
   * should gracefully return `''` rather than throwing. This creates a temp
   * directory with a name-less package.json to isolate the test from the
   * project's own package.json.
   */
  test('returns empty string when package.json has no name field', async () => {
    const dir = join(import.meta.dir, `.tmp-utils-no-name-${crypto.randomUUID().slice(0, 8)}`)
    try {
      await mkdir(join(dir, 'sub'), { recursive: true })
      await Bun.write(join(dir, PACKAGE_JSON), JSON.stringify({ version: '1.0.0' }))
      const name = await findPackageName(join(dir, 'sub/file.ts'))
      expect(name).toBe('')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  /**
   * When the nearest package.json contains invalid JSON, `Bun.file().json()`
   * throws a parse error. `findPackageName` catches this in its `try/catch`
   * block and returns `''`, ensuring the plugin does not crash when encountering
   * corrupted or work-in-progress package.json files. This creates a temp
   * directory with deliberately malformed JSON to trigger the error path.
   */
  test('returns empty string when package.json is invalid JSON', async () => {
    const dir = join(import.meta.dir, `.tmp-utils-bad-json-${crypto.randomUUID().slice(0, 8)}`)
    try {
      await mkdir(join(dir, 'sub'), { recursive: true })
      await Bun.write(join(dir, PACKAGE_JSON), 'not valid json {{{')
      const name = await findPackageName(join(dir, 'sub/file.ts'))
      expect(name).toBe('')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
