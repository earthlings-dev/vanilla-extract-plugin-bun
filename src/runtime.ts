/** Register before the first static style import, typically in a Bun preload. */
import { CssStore, type VanillaExtractBunOptions, vanillaExtractBunPlugin } from './index'

/**
 * Register live exports and an application-local store. A new registration supersedes the previous one.
 * Disposal releases private workers and leaves caller-owned stores and pools intact.
 */
export async function registerVanillaExtract(options: VanillaExtractBunOptions = {}) {
  const store = options.store ?? new CssStore()
  const plugin = vanillaExtractBunPlugin({ ...options, store })
  try {
    await Bun.plugin(plugin)
    return { store, css: () => store.css(), dispose: plugin.dispose, [Symbol.dispose]: plugin.dispose }
  } catch (error) {
    plugin.dispose()
    throw error
  }
}
