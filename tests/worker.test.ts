/**
 * @file tests/worker.test.ts
 *
 * Tests for the {@link WorkerPool} which manages worker subprocesses that perform
 * CPU-intensive `.css.ts` compilation via `Bun.build`.
 *
 * These tests exercise the pool's IPC communication layer by dispatching real
 * `bundle` and `compile` requests against fixture `.css.ts` files and validating
 * the structured responses. They verify:
 *
 * - Pool lifecycle (creation, readiness, termination)
 * - Dev mode bundling (`'bundle'` request type -- returns bundled JS code)
 * - Production mode compilation (`'compile'` request type -- returns serialized JS + CSS)
 * - Concurrent request handling with multiple workers
 * - Queue overflow behavior (more requests than available workers)
 * - Clean shutdown and idempotent termination
 *
 * Each test creates its own pool instance which is terminated in `afterEach` to
 * ensure subprocess cleanup and prevent leaked child processes.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { resolve } from 'node:path'

import { CompilationError, PoolTerminatedError, WorkerPool } from '../src/workerPool'
import { compileOpts, FIXTURE_SHARED, FIXTURE_THEME, fixturesDir, rootPath } from './test-helpers'

describe('WorkerPool', () => {
  let pool: undefined | WorkerPool

  // Ensure worker subprocesses are killed after each test to prevent leaked child
  // processes that would keep the test runner alive or consume system resources.
  afterEach(() => {
    pool?.terminate()
  })

  // Tests the dev mode 'bundle' path: the worker runs Bun.build on the fixture file
  // and returns the bundled JS code string and the list of files that participated in
  // the bundle (watchFiles from metafile.inputs). The bundled code should be non-empty
  // and ready for blob: URL evaluation on the main thread.
  test('bundle returns bundled code and watchFiles', async () => {
    pool = new WorkerPool(2)

    const result = await pool.bundle({
      filePath: resolve(fixturesDir, FIXTURE_SHARED),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    expect(result.type).toBe('bundle')
    expect(typeof result.bundledCode).toBe('string')
    expect(result.bundledCode.length).toBeGreaterThan(0)
    expect(Array.isArray(result.watchFiles)).toBe(true)
    // At minimum, the entry file itself should appear in watchFiles
    expect(result.watchFiles.length).toBeGreaterThan(0)
  })

  test('compile returns factory imports, named exports, styles, and dependencies', async () => {
    pool = new WorkerPool(2)

    const result = await pool.compile({
      filePath: resolve(fixturesDir, FIXTURE_SHARED),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    expect(result.type).toBe('compile')
    expect(result.module.exportStatements.length).toBeGreaterThan(0)
    expect(result.module.functionImports).toEqual([])
    expect(result.watchFiles).toContain(resolve(fixturesDir, FIXTURE_SHARED))
    expect(result.styles[0]?.css).toContain('padding')
  })

  // Verifies that the pool can handle two concurrent requests dispatched to different
  // worker subprocesses. With pool size 2, both requests should execute in parallel
  // (one per subprocess). The results should differ because they compile different
  // fixture files (shared.css.ts vs theme.css.ts).
  test('handles concurrent requests', async () => {
    pool = new WorkerPool(2)

    const [r1, r2] = await Promise.all([
      pool.bundle({
        filePath: resolve(fixturesDir, FIXTURE_SHARED),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      }),
      pool.bundle({
        filePath: resolve(fixturesDir, FIXTURE_THEME),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      }),
    ])

    expect(r1.type).toBe('bundle')
    expect(r2.type).toBe('bundle')
    // Different fixture files should produce different bundled output
    expect(r1.bundledCode).not.toBe(r2.bundledCode)
  })

  // Tests queue overflow: 3 concurrent requests with only 1 worker subprocess.
  // The first request is dispatched immediately to the idle worker; the remaining 2
  // are queued. As the worker completes each request and becomes idle, the pool
  // dequeues the next pending task. All 3 should eventually resolve successfully,
  // verifying that the pool's internal queue and task routing work correctly.
  test('handles more concurrent requests than workers (queue overflow)', async () => {
    pool = new WorkerPool(1)

    const results = await Promise.all([
      pool.bundle({
        filePath: resolve(fixturesDir, FIXTURE_SHARED),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      }),
      pool.bundle({
        filePath: resolve(fixturesDir, FIXTURE_THEME),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      }),
      pool.bundle({
        filePath: resolve(fixturesDir, 'basic.css.ts'),
        rootPath,
        packageName: 'test-pkg',
        identOption: 'debug',
      }),
    ])

    expect(results.length).toBe(3)
    for (const r of results) {
      expect(r.type).toBe('bundle')
      expect(r.bundledCode.length).toBeGreaterThan(0)
    }
  })

  // Verifies that terminate() kills all worker subprocesses and clears internal state,
  // and that calling terminate() a second time is a safe no-op (idempotent).
  // This is important for cleanup reliability -- the pool may be terminated both
  // explicitly by user code and implicitly by afterEach in tests.
  test('terminate cleans up workers', () => {
    const p = new WorkerPool(2)
    p.terminate()
    // After terminate, pool should not throw on repeated terminate
    p.terminate()
    // Assign to pool so afterEach's terminate() call is also a safe no-op
    pool = p
  })

  test('rejects invalid capacity before accepting work', () => {
    for (const size of [0, -1, 1.5, Infinity]) expect(() => new WorkerPool(size)).toThrow(RangeError)
  })

  test('starts one subprocess for sequential work and uses the current Bun executable', async () => {
    using spawn = spyOn(Bun, 'spawn')
    pool = new WorkerPool(8)
    expect(spawn).not.toHaveBeenCalled()
    await pool.bundle(compileOpts(FIXTURE_SHARED))
    await pool.compile(compileOpts(FIXTURE_THEME))
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn.mock.calls[0]?.[0]).toEqual([
      process.execPath,
      'run',
      resolve(import.meta.dir, '../src/worker.ts'),
    ])
  })

  test('a crashed worker rejects its task and a replacement runs queued work', async () => {
    using spawn = spyOn(Bun, 'spawn')
    pool = new WorkerPool(1)
    const options = compileOpts(FIXTURE_SHARED)
    const first = pool.bundle(options)
    const next = pool.bundle(compileOpts(FIXTURE_THEME))
    const child = spawn.mock.results[0]
    if (child?.type !== 'return') throw new Error('Expected a running worker')
    child.value.kill('SIGKILL')
    const failure: unknown = await first.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CompilationError)
    expect(failure).toMatchObject({ name: 'WorkerCrashError', filePath: options.filePath })
    expect((await next).bundledCode.length).toBeGreaterThan(0)
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  test('replaces a crashed idle worker on demand', async () => {
    using spawn = spyOn(Bun, 'spawn')
    pool = new WorkerPool(1)
    await pool.bundle(compileOpts(FIXTURE_SHARED))
    const child = spawn.mock.results[0]
    if (child?.type !== 'return') throw new Error('Expected an idle worker')
    child.value.kill('SIGKILL')
    await child.value.exited
    expect(spawn).toHaveBeenCalledTimes(1)
    expect((await pool.bundle(compileOpts(FIXTURE_SHARED))).type).toBe('bundle')
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  test('terminate rejects pending and queued tasks', async () => {
    pool = new WorkerPool(1)

    const pending = pool.bundle({
      filePath: resolve(fixturesDir, FIXTURE_SHARED),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })
    const queued = pool.bundle({
      filePath: resolve(fixturesDir, FIXTURE_THEME),
      rootPath,
      packageName: 'test-pkg',
      identOption: 'debug',
    })

    pool.terminate()

    const rejected = await Promise.allSettled([pending, queued])
    for (const outcome of rejected) {
      expect(outcome.status).toBe('rejected')
      if (outcome.status === 'rejected') expect(outcome.reason).toBeInstanceOf(PoolTerminatedError)
    }
  })

  // -- VE_DEBUG logging test (A2) --

  // Verifies that setting VE_DEBUG=1 causes debug log output during pool operations.
  // The VE_DEBUG check is evaluated at module load time, so we test via a subprocess
  // that has VE_DEBUG set in its environment.
  test('emits debug logs when VE_DEBUG is set', async () => {
    const workerPoolPath = resolve(import.meta.dir, '../src/workerPool.ts')
    const sharedFixture = resolve(fixturesDir, FIXTURE_SHARED)
    const script = `
      import { WorkerPool } from '${workerPoolPath}';
      const pool = new WorkerPool(1);
      try {
        await pool.bundle({
          filePath: '${sharedFixture}',
          rootPath: '${rootPath}',
          packageName: 'test-pkg',
          identOption: 'debug',
        });
      } finally {
        pool.terminate();
      }
    `
    const proc = Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, VE_DEBUG: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const exitCode = await proc.exited
    const stdout = await new Response(proc.stdout).text()
    const stderr = await new Response(proc.stderr).text()
    const output = stdout + stderr
    // console.debug may output to stdout or stderr depending on Bun version
    expect(output).toContain('[vanilla-extract]')
    expect(exitCode).toBe(0)
  })
})

// -- proc.unref() exit behavior test (B6) --

describe('proc.unref() behavior', () => {
  // Verifies that idle worker subprocesses do not block process exit.
  // Creates a WorkerPool in a subprocess WITHOUT calling terminate(), then
  // exits immediately. If proc.unref() were missing, the subprocess would
  // hang because the worker processes would keep the parent alive.
  test('idle workers do not block process exit', async () => {
    const workerPoolPath = resolve(import.meta.dir, '../src/workerPool.ts')
    const script = `
      import { WorkerPool } from '${workerPoolPath}';
      const pool = new WorkerPool(2);
      await pool.bundle(${JSON.stringify(compileOpts(FIXTURE_SHARED))});
    `
    const proc = Bun.spawn([process.execPath, '-e', script], {
      stdio: ['ignore', 'ignore', 'ignore'],
    })

    // If proc.unref() works, the process exits immediately via process.exit(0).
    // If proc.unref() were missing, idle workers would keep the process alive
    // and Bun's test timeout would catch the hang.
    const exitCode = await proc.exited
    expect(exitCode).toBe(0)
  })
})

// -- isMainThread guard test (A3) --

describe('worker.ts main thread guard', () => {
  // Verifies that importing worker.ts directly on the main thread (without IPC)
  // throws an error. The guard prevents accidental direct execution.
  test('rejects direct main-thread execution', async () => {
    const workerPath = resolve(import.meta.dir, '../src/worker.ts')
    const proc = Bun.spawn([process.execPath, 'run', workerPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exitCode = await proc.exited
    const stderr = await new Response(proc.stderr).text()
    expect(exitCode).not.toBe(0)
    expect(stderr).toContain('must be run as a subprocess')
  })
})
