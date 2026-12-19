/**
 * @file Shared test constants and helpers.
 *
 * Share fixture paths, compiler options, isolated module imports, and worker lifetimes across suites.
 */

import { join, resolve } from 'node:path'

import { WorkerPool } from '../src/workerPool'

/** Absolute path to the `tests/fixtures/` directory containing `.css.ts` sample files. */
export const fixturesDir = resolve(import.meta.dir, 'fixtures')

/** Project root — used as `rootPath` for file scope relative path computation. */
export const rootPath = resolve(import.meta.dir, '..')

/** Give each generated ESM module a separate cache key. Bun 1.4.5 can lose named exports when reading a data URL. */
export async function importGeneratedModule<T>(...parts: (Blob | string)[]): Promise<T> {
  const url = URL.createObjectURL(new File(parts, 'module.js'))
  try {
    return (await import(url)) as T
  } finally {
    URL.revokeObjectURL(url)
  }
}

// ── Common fixture filenames (used in 3+ test files) ──
export const FIXTURE_SHARED = 'shared.css.ts'
export const FIXTURE_BASIC = 'basic.css.ts'
export const FIXTURE_THEME = 'theme.css.ts'
export const FIXTURE_BUTTON = 'button.css.ts'
export const FIXTURE_TEST = 'test.css.ts'

/**
 * Represents an onLoad/onResolve handler captured from the mock build object.
 * Mirrors the shape of Bun's handler registration: a filter regex, an optional
 * namespace (for virtual module routing), and the callback function itself.
 */
export interface CapturedHandler {
  callback: (...args: unknown[]) => unknown
  filter: RegExp
  namespace?: string
}

/**
 * Builds a {@link import('@/compiler').CompileOptions} object for the given fixture file.
 *
 * @param fixture - Filename relative to `fixturesDir` (e.g. `'shared.css.ts'`).
 * @param identOption - `'debug'` (default) for human-readable names, `'short'` for hashed.
 */
export function compileOpts(fixture: string, identOption: 'debug' | 'short' = 'debug') {
  return {
    filePath: resolve(fixturesDir, fixture),
    rootPath,
    packageName: 'test-pkg',
    identOption,
  } as const
}

/**
 * Creates a mock build object that mimics the Bun plugin `build` parameter.
 *
 * Instead of actually registering handlers with the bundler, it captures them
 * into arrays so tests can inspect registrations and invoke callbacks directly.
 *
 * The `config` parameter controls mode detection:
 * - Empty config `{}` => dev mode (no `entrypoints` key)
 * - Config with `entrypoints` => production/bundler mode
 *
 * @param config - The mock `build.config` object used for mode detection
 * @returns The mock build object and the captured handler arrays
 */
export function createMockBuild(config: Record<string, unknown>) {
  const loadHandlers: CapturedHandler[] = []
  const resolveHandlers: CapturedHandler[] = []
  const endHandlers: (() => Promise<void> | void)[] = []

  const build = {
    config,
    onLoad(opts: { filter: RegExp; namespace?: string }, callback: (...args: unknown[]) => unknown) {
      const handler: CapturedHandler = { filter: opts.filter, callback }
      if (opts.namespace !== undefined) handler.namespace = opts.namespace
      loadHandlers.push(handler)
    },
    onResolve(opts: { filter: RegExp }, callback: (...args: unknown[]) => unknown) {
      resolveHandlers.push({ filter: opts.filter, callback })
    },
    onEnd(callback: () => Promise<void> | void) {
      endHandlers.push(callback)
    },
  }

  return { build, loadHandlers, resolveHandlers, endHandlers }
}

// ---------------------------------------------------------------------------
// Mock build helpers
// ---------------------------------------------------------------------------

/**
 * Finds a handler by its namespace (e.g. 've-css' for virtual CSS modules).
 * Used in production mode tests where multiple handlers are registered and
 * we need to target the virtual CSS handler specifically.
 */
export function findHandler(handlers: CapturedHandler[], namespace: string): CapturedHandler {
  const handler = handlers.find((h) => h.namespace === namespace)
  if (!handler) throw new Error(`Expected handler with namespace "${namespace}"`)
  return handler
}

/**
 * Retrieves a handler by positional index. Throws if the handler does not
 * exist, providing a clear error message for test debugging.
 */
export function getHandler(handlers: CapturedHandler[], index: number): CapturedHandler {
  const handler = handlers[index]
  if (!handler) throw new Error(`Expected handler at index ${String(index)}`)
  return handler
}

/**
 * Creates a unique temporary output directory path under `tests/`.
 *
 * The UUID suffix prevents collisions when `rerunEach > 1` re-executes the
 * same test multiple times in a single run.
 *
 * @param prefix - Descriptive prefix (e.g. `'plugin-test'`, `'precompile-test'`).
 */
export function uniqueOutdir(prefix: string): string {
  return join(import.meta.dir, `.tmp-${process.pid}-${prefix}-${crypto.randomUUID().slice(0, 8)}`)
}

/**
 * Creates a shared WorkerPool lifecycle for use in `beforeAll`/`afterAll`.
 *
 * @param size - Number of worker subprocesses (default: 2).
 */
export function withWorkerPool(size = 2) {
  let pool: WorkerPool
  return {
    setup: () => {
      pool = new WorkerPool(size)
    },
    teardown: () => {
      pool.terminate()
    },
    get pool() {
      return pool
    },
  }
}
