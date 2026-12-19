/**
 * Connect the worker's transitive input graph to a Bun HTML route.
 *
 * Bun watches real paths in its file namespace. A CSS loader can return generated source, but it cannot attach a list of unrelated input files to the server's watcher.
 * Give each style entry a private, empty file and load its JavaScript through that path. A change to any input rewrites the empty file and asks Bun to reload the owning style.
 * The trigger contains no source data. No application file needs a timestamp change.
 *
 * A directory watcher survives editors that replace a file by renaming it. Share one watcher among entries and retire unused subscriptions after a successful rebuild.
 * @module development
 */
import { type FSWatcher, mkdtempSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import type { PluginBuilder } from 'bun'

import { CSS_TS_FILTER } from './utils'

interface Entry {
  file: string
  trigger: string
  inputs: Set<string>
  committed: string[]
}

// Bun watches real files in the file namespace. A private file lets any input invalidate its style entry.
export class DevelopmentGraph {
  private directory?: string
  private readonly entries = new Map<string, Entry>()
  private readonly folders = new Map<string, { watcher: FSWatcher; count: number }>()
  private readonly byTrigger = new Map<string, Entry>()
  private readonly subscribers = new Map<string, Set<Entry>>()
  private readonly pending = new Set<Entry>()
  private closed = false

  private invalidate(entry: Entry) {
    if (this.closed || this.pending.has(entry)) return
    this.pending.add(entry)
    setImmediate(() => {
      if (this.pending.delete(entry)) writeFileSync(entry.trigger, '')
    })
  }

  private subscribe(entry: Entry, file: string) {
    const dir = dirname(file)
    const folder = this.folders.get(dir)
    if (folder) folder.count++
    else {
      const watcher = watch(dir, { persistent: false }, (_, name) => {
        if (name) {
          for (const subscriber of this.subscribers.get(resolve(dir, name)) ?? []) this.invalidate(subscriber)
        } else {
          for (const subscriber of this.entries.values()) this.invalidate(subscriber)
        }
      })
      this.folders.set(dir, { watcher, count: 1 })
    }
    let subscribers = this.subscribers.get(file)
    if (!subscribers) this.subscribers.set(file, (subscribers = new Set()))
    subscribers.add(entry)
    entry.inputs.add(file)
  }

  /** Watch the last good graph and any paths that could repair a failed compilation. */
  track(file: string, dependencies: string[], failed = false) {
    const entry = this.entries.get(file)
    if (!entry || this.closed) return
    if (!failed) entry.committed = dependencies
    const next = new Set([file, ...entry.committed])
    if (failed) {
      for (let path of dependencies) {
        // Observe creation of the first missing directory as well as missing files.
        while (dirname(path) !== path && !statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory())
          path = dirname(path)
        next.add(path)
      }
    }
    for (const input of next) if (!entry.inputs.has(input)) this.subscribe(entry, input)
    for (const input of entry.inputs) {
      if (next.has(input)) continue
      entry.inputs.delete(input)
      const subscribers = this.subscribers.get(input)
      subscribers?.delete(entry)
      if (!subscribers?.size) this.subscribers.delete(input)
      const dir = dirname(input)
      const folder = this.folders.get(dir)
      if (folder && --folder.count === 0) {
        folder.watcher.close()
        this.folders.delete(dir)
      }
    }
  }

  private proxy(file: string) {
    const existing = this.entries.get(file)
    if (existing) return existing.trigger
    if (!this.directory) {
      this.directory = mkdtempSync(join(tmpdir(), 'bun-ve-'))
      process.once('exit', this.dispose)
    }
    const trigger = join(this.directory, `${this.entries.size}.ve-entry.ts`)
    writeFileSync(trigger, '')
    const entry: Entry = { file, trigger, inputs: new Set(), committed: [] }
    this.entries.set(file, entry)
    this.byTrigger.set(trigger, entry)
    this.subscribe(entry, file)
    return trigger
  }

  /** Resolve imports of a generated module from the original style directory so recipe factories keep their normal package resolution. */
  setup(build: PluginBuilder, load: (path: string) => Promise<string>) {
    build.onResolve({ filter: /\.css(?:\.[jt]sx?|\.m[jt]s)?$/, namespace: 'file' }, ({ path, importer }) => {
      if (!importer || path.startsWith('vanilla-extract:')) return
      let file: string
      try {
        file = Bun.resolveSync(path, dirname(importer))
      } catch {
        return
      }
      if (!CSS_TS_FILTER.test(file)) return
      return { path: this.proxy(file) }
    })
    build.onResolve({ filter: /^[@a-zA-Z]/ }, ({ path, importer }) => {
      const entry = this.byTrigger.get(importer)
      if (!entry || path.startsWith('vanilla-extract:')) return
      return { path: Bun.resolveSync(path, dirname(entry.file)) }
    })
    build.onLoad({ filter: /\.ve-entry\.ts$/ }, async ({ path }) => {
      const entry = this.byTrigger.get(path)
      if (!entry) return
      const contents = await load(entry.file)
      return { loader: 'js', contents }
    })
  }

  /** Cancel pending invalidations and release the directory watchers before removing the trigger files. */
  dispose = () => {
    if (this.closed) return
    this.closed = true
    process.off('exit', this.dispose)
    this.pending.clear()
    for (const { watcher } of this.folders.values()) watcher.close()
    this.folders.clear()
    this.subscribers.clear()
    this.entries.clear()
    this.byTrigger.clear()
    if (this.directory) rmSync(this.directory, { recursive: true, force: true })
  }
}
