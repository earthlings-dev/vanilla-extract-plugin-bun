/**
 * Reuse immutable compilation results across build invocations with the same settings.
 * Each worker records the bytes it read. A revision validates those bytes again before publishing either graph.
 */
import { resolve } from 'node:path'

import { CompilationCache } from './cache'
import type { CompilePayload, CompileResult } from './worker'
import { WorkerPool } from './workerPool'

interface CachedStyle {
  key: string
  result: CompileResult
}
interface RecordOfBuild extends CachedStyle {
  files: CompilePayload['files']
}

async function diskHash(path: string) {
  const data = await Bun.file(path)
    .bytes()
    .catch(() => undefined)
  return data && Bun.hash(data).toString(36)
}

/** @internal Share reads only within one static pass. Live servers and publication use fresh checks. */
export class InputChecks {
  private readonly reads = new Map<string, ReturnType<typeof diskHash>>()
  private readonly overlays = new WeakMap<
    NonNullable<CompilePayload['files']>,
    { paths: string; bytes: string }
  >()

  identity(payload: CompilePayload) {
    const { files, ...options } = payload
    const settings = JSON.stringify(options)
    if (!files) return { key: settings, pending: settings }
    let overlay = this.overlays.get(files)
    if (!overlay) {
      const inputs = Object.entries(files)
      overlay = {
        paths: Bun.hash(JSON.stringify(inputs.map(([path]) => path))).toString(36),
        bytes: Bun.hash(JSON.stringify(inputs.map(([, value]) => Bun.hash(value).toString(36)))).toString(36),
      }
      this.overlays.set(files, overlay)
    }
    // Adding a path can change module resolution. With the same paths, only read dependencies affect reuse.
    const key = settings + ':' + overlay.paths
    return { key, pending: key + ':' + overlay.bytes }
  }

  async verify(result: CompileResult, files: CompilePayload['files']) {
    for (const [path, expected] of Object.entries(result.hashes)) {
      const virtual = files?.[path]
      if (virtual !== undefined) {
        if (Bun.hash(virtual).toString(36) !== expected) return false
        continue
      }
      let digest = this.reads.get(path)
      if (!digest) {
        digest = diskHash(path)
        this.reads.set(path, digest)
      }
      if ((await digest) !== expected) return false
    }
    return true
  }
}

/** A build pair has a single source identity for every shared dependency. */
export class StyleRevision {
  private sealed = false
  sealBrowser() {
    this.sealed = true
  }
  /** @internal The linker needs the sheets for each reachable input after Bun splits JavaScript. */
  sheetsFor(path: string) {
    return this.entries.get(path)?.result.styles
  }
  private readonly inputs = new Map<string, string>()
  private readonly entries = new Map<string, RecordOfBuild>()
  private readonly sheets = new Map<string, string>()

  record(path: string, record: RecordOfBuild) {
    const old = this.entries.get(path)
    if (old && (old.key !== record.key || !Bun.deepEquals(old.result.module, record.result.module)))
      throw new Error('Style settings or exports changed between builds for ' + path)
    for (const [file, hash] of Object.entries(record.result.hashes)) {
      if (this.inputs.has(file) && this.inputs.get(file) !== hash)
        throw new Error('Style input changed during build ' + file)
      this.inputs.set(file, hash)
    }
    for (const sheet of record.result.styles) {
      if (this.sealed && !this.sheets.has(sheet.file))
        throw new Error('Missing browser stylesheet ' + sheet.file)
      if (this.sheets.has(sheet.file) && this.sheets.get(sheet.file) !== sheet.css)
        throw new Error('Conflicting CSS for ' + sheet.file)
      this.sheets.set(sheet.file, sheet.css)
    }
    this.entries.set(path, record)
  }
  async verify() {
    const final = new InputChecks()
    for (const [path, record] of this.entries)
      if (!(await final.verify(record.result, record.files)))
        throw new Error('Style input changed while building ' + path)
  }
}

/**
 * Share workers and checked results between related builds of a deterministic design system.
 * Call invalidate after changing resolver configuration or an external input that Bun cannot discover.
 */
export class StyleSession {
  private readonly completed = new Map<string, CachedStyle>()
  private readonly pending = new CompilationCache<CompileResult>(false)
  private epoch = 0
  private closed = false
  private readonly workers: WorkerPool
  private readonly own: boolean
  private hits = 0
  private compilations = 0
  constructor(options: { pool?: WorkerPool; concurrency?: number } = {}) {
    this.own = !options.pool
    this.workers = options.pool ?? new WorkerPool(options.concurrency)
  }
  /** Cumulative work counts for this session. */
  get stats() {
    return {
      hits: this.hits,
      compilations: this.compilations,
      entries: this.completed.size,
      ...this.workers.stats,
    }
  }
  /** Clear every result for a configuration change, or only importers of the named file. */
  invalidate(file?: string) {
    this.epoch++
    this.pending.clear()
    if (!file) {
      this.completed.clear()
      return
    }
    const path = resolve(file)
    for (const [entry, record] of this.completed)
      if (Object.hasOwn(record.result.hashes, path)) this.completed.delete(entry)
  }
  /** Close private workers and reject late completions. */
  dispose() {
    this.closed = true
    this.invalidate()
    if (this.own) this.workers.terminate()
  }
  [Symbol.dispose]() {
    this.dispose()
  }
  /** @internal Attach the same checked result to each build that awaited it. */
  async compile(input: CompilePayload, revision?: StyleRevision, checks = new InputChecks()) {
    if (this.closed) throw new Error('Style session is closed')
    const { key, pending } = checks.identity(input)
    const path = input.filePath
    const epoch = this.epoch
    const result = await this.pending.getOrCompile(pending, async () => {
      const cached = this.completed.get(path)
      if (cached?.key === key && (await checks.verify(cached.result, input.files))) {
        this.hits++
        return cached.result
      }
      this.compilations++
      const built = await this.workers.compile({ ...input, snapshot: true })
      // A worker can finish after an edit. Its result needs an independent read before entering the cache.
      if (!(await new InputChecks().verify(built, input.files)))
        throw new Error('Style inputs changed during compilation of ' + path)
      if (this.epoch === epoch) this.completed.set(path, { key, result: built })
      return built
    })
    if (this.epoch !== epoch) throw new Error('Style compilation was invalidated')
    revision?.record(path, { result, key, files: input.files })
    return result
  }
}
