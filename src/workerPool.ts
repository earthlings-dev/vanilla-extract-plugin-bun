/**
 * Schedule style compilation over Bun's advanced IPC channel.
 *
 * The queue owns a request until a subprocess becomes free. The pending map then associates that subprocess with the promise to settle.
 * One task runs at a time in a child because vanilla-extract uses a process-local adapter stack. Independent children can evaluate different styles in parallel.
 *
 * The pool starts empty. Pending tasks hold a reference to their subprocess so a short-lived command cannot exit while a build is in progress.
 * An idle child is unreferenced. A crash rejects its active task and leaves queued work available for a replacement process.
 *
 * @module workerPool
 */
import { relative } from 'node:path'

import type { Subprocess } from 'bun'

import type {
  BundlePayload,
  BundleResult,
  CompilePayload,
  CompileResult,
  SerializedBuildLog,
  WorkerErrorPayload,
  WorkerMessage,
  WorkerRequest,
} from './worker'

export type { SerializedBuildLog }

const DEBUG = !!process.env['VE_DEBUG']
const workerPath = Bun.fileURLToPath(new URL('worker.ts', import.meta.url))

type WorkerProcess = Subprocess<'ignore', 'ignore', 'ignore'>
interface Task {
  request: WorkerRequest
  reject: (reason: Error) => void
  resolve: (value: BundleResult | CompileResult) => void
}

/** A failed compilation keeps its entry path, original stack, and any per-input build diagnostics returned by the child. */
export class CompilationError extends Error {
  readonly watchFiles: string[]
  readonly buildLogs?: SerializedBuildLog[]
  readonly filePath: string

  constructor(payload: WorkerErrorPayload) {
    super(payload.message)
    this.watchFiles = payload.watchFiles ?? [payload.filePath]
    this.name = payload.name
    if (payload.stack) this.stack = payload.stack
    this.filePath = payload.filePath
    if (payload.buildLogs !== undefined) this.buildLogs = payload.buildLogs
  }
}

/** Report an intentional shutdown separately from a compiler error or a crashed child. */
export class PoolTerminatedError extends Error {
  readonly filePath: string | undefined

  constructor(message: string, filePath?: string) {
    super(message)
    this.name = 'PoolTerminatedError'
    this.filePath = filePath
  }
}

/**
 * Reuse a bounded set of Bun subprocesses across builds. The size is a ceiling. The first request starts the first process.
 *
 * @example
 * const pool = new WorkerPool(2)
 * try {
 *   await Bun.build({ entrypoints: ['./app.ts'], plugins: [vanillaExtractBunPlugin({ pool })] })
 * } finally {
 *   pool.terminate()
 * }
 */
export class WorkerPool {
  private readonly idle: WorkerProcess[] = []
  private readonly pending = new Map<WorkerProcess, Task>()
  private readonly queue: Task[] = []
  private terminated = false
  private started = 0
  private peak = 0
  private readonly memory = new Map<WorkerProcess, number>()
  /** Track process creation and the highest simultaneous workload. */
  get stats() {
    return {
      started: this.started,
      peak: this.peak,
      active: this.pending.size,
      queued: this.queue.length,
      idle: this.idle.length,
      workerBytes: [...this.memory.values()].reduce((sum, n) => sum + n, 0),
    }
  }

  // Each slot represents an entire Bun process. Leave larger pools to callers with a measured budget.
  constructor(
    private readonly size: number = Math.min(4, navigator.hardwareConcurrency),
    private readonly measure = false,
  ) {
    if (!Number.isSafeInteger(size) || size < 1)
      throw new RangeError('Worker pool size must be a positive integer')
  }

  /** Resolve style dependencies and return ESM for a host that needs live values. */
  bundle(payload: BundlePayload): Promise<BundleResult> {
    return this.dispatch({ type: 'bundle', payload })
  }

  /** Keep the whole evaluation in the child and return serializable exports and CSS. */
  compile(payload: CompilePayload): Promise<CompileResult> {
    return this.dispatch({ type: 'compile', payload })
  }

  /** Reject active and queued requests, stop all children, and reject future dispatches. Repeated calls are safe. */
  terminate(): void {
    if (this.terminated) return
    this.terminated = true
    for (const [proc, task] of this.pending) {
      task.reject(
        new PoolTerminatedError(
          'Worker pool terminated while tasks were pending.',
          task.request.payload.filePath,
        ),
      )
      proc.kill()
    }
    for (const task of this.queue) {
      task.reject(
        new PoolTerminatedError(
          'Worker pool terminated while tasks were queued.',
          task.request.payload.filePath,
        ),
      )
    }
    for (const proc of this.idle) proc.kill()
    this.idle.length = 0
    this.pending.clear()
    this.memory.clear()
    this.queue.length = 0
    debug('pool terminated')
  }

  private dispatch(request: WorkerRequest & { type: 'bundle' }): Promise<BundleResult>
  private dispatch(request: WorkerRequest & { type: 'compile' }): Promise<CompileResult>
  private dispatch(request: WorkerRequest): Promise<BundleResult | CompileResult> {
    if (this.terminated)
      return Promise.reject(
        new PoolTerminatedError('Worker pool has been terminated.', request.payload.filePath),
      )
    const task = Promise.withResolvers<BundleResult | CompileResult>()
    this.queue.push({ request, resolve: task.resolve, reject: task.reject })
    this.drain()
    return task.promise
  }

  /** Dispatch in arrival order. A failed send invalidates the child because its next message cannot be attributed safely. */
  private drain() {
    while (this.queue.length && this.pending.size < this.size) {
      const task = this.queue.shift()
      if (!task) break
      let proc: WorkerProcess | undefined
      try {
        // Bun can settle `exited` before delivering the exit callback.
        proc = this.idle.pop()
        while (proc && (proc.killed || proc.exitCode !== null || proc.signalCode !== null)) {
          proc = this.idle.pop()
        }
        proc ??= this.spawnProc()
        proc.ref()
        this.pending.set(proc, task)
        this.peak = Math.max(this.peak, this.pending.size)
        debug(
          'dispatch',
          task.request.type,
          relative(process.cwd(), task.request.payload.filePath),
          'pid',
          proc.pid,
          'queued',
          this.queue.length,
        )
        proc.send(
          this.measure
            ? { ...task.request, payload: { ...task.request.payload, measure: true } }
            : task.request,
        )
      } catch (error) {
        if (proc) {
          this.pending.delete(proc)
          proc.kill()
        }
        task.reject(
          new CompilationError({
            name: 'WorkerDispatchError',
            message: error instanceof Error ? error.message : String(error),
            filePath: task.request.payload.filePath,
          }),
        )
      }
    }
  }

  /** Remove the dead child before draining the queue so its slot becomes available immediately. */
  private handleExit(proc: WorkerProcess, exitCode: number | null, error?: Error) {
    this.memory.delete(proc)
    if (this.terminated) return
    const index = this.idle.indexOf(proc)
    if (index !== -1) this.idle.splice(index, 1)
    const task = this.pending.get(proc)
    if (!task) return
    this.pending.delete(proc)
    task.reject(
      new CompilationError({
        message: `Worker subprocess crashed (exit code ${String(exitCode)})${error ? `: ${error.message}` : ''}`,
        name: 'WorkerCrashError',
        filePath: task.request.payload.filePath,
      }),
    )
    this.drain()
  }

  private handleMessage(proc: WorkerProcess, response: WorkerMessage) {
    if (response.ok && response.rss && !this.terminated) this.memory.set(proc, response.rss)
    const task = this.pending.get(proc)
    if (!task) return
    this.pending.delete(proc)
    this.idle.push(proc)
    proc.unref()
    if (!response.ok) task.reject(new CompilationError(response.error))
    else if (response.data.type !== task.request.type)
      task.reject(new Error('Unexpected worker response type'))
    else task.resolve(response.data)
    debug(
      response.ok ? 'completed' : 'failed',
      relative(process.cwd(), task.request.payload.filePath),
      'pid',
      proc.pid,
    )
    this.drain()
  }

  /** Use the parent's executable so workers use the same Bun revision even when PATH selects another one. */
  private spawnProc(): WorkerProcess {
    this.started++
    const proc: WorkerProcess = Bun.spawn([process.execPath, 'run', workerPath], {
      stdio: ['ignore', 'ignore', 'ignore'],
      ipc: (message: WorkerMessage) => this.handleMessage(proc, message),
      serialization: 'advanced',
      onExit: (_, exitCode, _signalCode, error) => this.handleExit(proc, exitCode, error),
    })
    return proc
  }
}

function debug(...args: unknown[]) {
  if (DEBUG) console.error('[vanilla-extract]', ...args)
}
