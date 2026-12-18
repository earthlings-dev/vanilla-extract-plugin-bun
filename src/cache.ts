/**
 * Coordinate requests for the same absolute entry path within one configuration.
 *
 * All modes share a pending promise. With retention enabled, a result also carries a hash of every file in the inner build's input graph.
 * Reading the bytes catches same-size edits and changes that share a modification timestamp. A deleted input or a failed read makes the result ineligible for reuse.
 *
 * The plugin uses pending requests only. Bun already tracks loaded modules and a hash of disk contents cannot validate a virtual overlay.
 * Retaining callers must create a new cache when package identity, options, or environment values change.
 *
 * @module cache
 */
import type { ProdCompileResult } from './compiler'

interface Entry<T> {
  result: T
  hashes: Map<string, bigint>
}

async function hash(path: string) {
  return Bun.hash(await Bun.file(path).bytes())
}

async function valid<T>(entry: Entry<T>) {
  try {
    for (const [path, previous] of entry.hashes) {
      if ((await hash(path)) !== previous) return false
    }
    return true
  } catch {
    return false
  }
}

/** Cache the complete input graph and share concurrent requests for the same entry. */
export class CompilationCache<T extends { watchFiles: string[] } = ProdCompileResult> {
  constructor(private readonly retain = true) {}
  private readonly entries = new Map<string, Entry<T>>()
  private readonly pending = new Map<string, Promise<T>>()

  /** Discard pending ownership as well as completed entries. Late jobs may resolve for their callers but cannot populate this cache. */
  clear() {
    this.entries.clear()
    this.pending.clear()
  }

  /** Evict every known importer and disconnect pending requests whose dependency graphs are still unknown. */
  invalidate(filePath: string) {
    // An in-flight compilation may depend on this file before Bun returns its metafile.
    this.pending.clear()
    for (const [key, entry] of this.entries) {
      if (entry.hashes.has(filePath)) this.entries.delete(key)
    }
  }

  /**
   * Share one compile until it settles. A failed attempt releases its slot so the next request can retry.
   * Compare the promise identity before publishing or deleting it. A second request may already own the slot after invalidation.
   */
  getOrCompile(filePath: string, compile: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(filePath)
    if (existing) return existing
    const task = this.load(filePath, compile)
      .then(({ result, hashes }) => {
        if (this.pending.get(filePath) === task && hashes) this.entries.set(filePath, { result, hashes })
        return result
      })
      .finally(() => {
        if (this.pending.get(filePath) === task) this.pending.delete(filePath)
      })
    this.pending.set(filePath, task)
    return task
  }

  private async load(filePath: string, compile: () => Promise<T>) {
    if (!this.retain) return { result: await compile(), hashes: undefined }
    const cached = this.entries.get(filePath)
    if (cached && (await valid(cached))) return cached
    const sourceHash = await hash(filePath).catch(() => undefined)
    const result = await compile()
    if (sourceHash === undefined) return { result, hashes: undefined }

    const paths = new Set(result.watchFiles)
    paths.delete(filePath)
    try {
      const hashes = new Map(
        await Promise.all([...paths].map(async (path) => [path, await hash(path)] as const)),
      )
      hashes.set(filePath, sourceHash)
      return { result, hashes }
    } catch {
      // A missing input makes the entire snapshot unusable for future requests.
      return { result, hashes: undefined }
    }
  }
}
