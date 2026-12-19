/** Bun retains runtime callbacks across hot evaluations. Keep one dispatcher and replace only its current owner. */
import type { OnLoadResult, PluginBuilder } from 'bun'

import { CSS_TS_FILTER, isScriptLoader } from './utils'

export function watching() {
  return process.execArgv.some((arg) => arg === '--hot' || arg === '--watch')
}

/** The URL loader registers a physical watch without evaluating the dependency a second time. */
export async function trackRuntime(paths: string[]) {
  if (!watching()) return
  await Promise.all(
    paths.map(async (path) => {
      if (await Bun.file(path).exists()) await import(path + '?url', { with: { type: 'file' } })
    }),
  )
}

type Owner = { load(path: string): Promise<OnLoadResult>; close(): void }
type Slot = { owner?: Owner }
const key = Symbol.for('@earthlings/vanilla-extract-plugin-bun/runtime')
const host: typeof globalThis & { [key]?: Slot } = globalThis

export function attachRuntime(build: PluginBuilder, load: Owner['load'], close: Owner['close']) {
  const owner = { load, close }
  const install = (slot: Slot) => {
    build.onLoad({ filter: CSS_TS_FILTER, namespace: 'file' }, ({ path, loader }) => {
      if (isScriptLoader(loader)) return slot.owner?.load(path)
      return
    })
    return slot
  }
  // A builder supplied by a tool can have a shorter lifetime than the runtime.
  const slot = build.config ? install({}) : (host[key] ??= install({}))
  slot.owner?.close()
  slot.owner = owner
  return () => {
    if (slot.owner === owner) {
      delete slot.owner
      close()
    }
  }
}
