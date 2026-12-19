/**
 * Compile vanilla-extract modules in three Bun environments.
 *
 * - `Bun.build` requests JavaScript exports and references to the CSS for each file scope. {@link StyleRegistry} supplies those sheets to Bun's CSS loader.
 * - An HTML route on `Bun.serve` uses the same bundling path. In development, {@link DevelopmentGraph} also connects the inner build's dependencies to the server's file watcher.
 * - A runtime import through `Bun.plugin` evaluates the style module on the main thread and preserves callable exports. The runtime stores its CSS in a {@link CssStore}.
 *
 * The first load starts a worker. Starting the inner bundler during synchronous plugin setup can deadlock the outer build.
 *
 * @see {@link https://bun.com/docs/bundler/plugins | Bun plugin lifecycle}
 * @module index
 */
import { dirname, relative, resolve } from 'node:path'

import type { BuildConfig, BunPlugin, PluginBuilder } from 'bun'

import { CompilationCache } from './cache'
import { type CompileOptions, dependencies } from './compiler'
import { DevelopmentGraph } from './development'
import { normalizePath } from './fileScope'
import { generateHmrModule } from './hmr'
import { renderModule } from './moduleSerializer'
import { attachRuntime, trackRuntime, watching } from './runtimeLoader'
import { InputChecks, type StyleRevision, type StyleSession } from './session'
import { type StyleSheet, stylesheetText } from './sourceMap'
import { StyleRegistry } from './styles'
import { CSS_TS_FILTER, findPackageName, isScriptLoader } from './utils'
import type { BundlePayload, CompileResult, ResolutionOptions } from './worker'
import { CompilationError, WorkerPool } from './workerPool'

export { StyleSession } from './session'
export { WorkerPool } from './workerPool'
export type { CompileOptions, DevCompileResult, ProdCompileResult } from './compiler'
export { createStyleManifest, extractCriticalCss, extractRouteCss, injectCriticalCss } from './criticalCss'
export type { CriticalCssOptions, CriticalCssResult } from './criticalCss'
export type { DebugIdResult, SourceLineMap, SourceLineMaps } from './debugIds'
export { deserializeCss, serializeCss } from './serialize'

/** Configure one plugin instance. Options apply to the inner builds that evaluate style modules. */
export interface VanillaExtractBunOptions {
  /** Reuse verified results while compiling deterministic styles. The caller owns this session. */
  session?: StyleSession
  /** Optional Node-API debug label implementation for unmapped TypeScript styles. */
  nativeAddon?: string
  /** Isolate static evaluation in a disposable Bun.ModuleGraph. */
  isolated?: boolean
  /** Use the same inner resolution settings for both halves of an application. */
  resolution?: ResolutionOptions
  /** @internal Validate the input snapshot before releasing coordinated outputs. */
  revision?: StyleRevision
  /**
   * Select the value of `process.env.NODE_ENV` during evaluation. An explicit environment map can override this value.
   * A static build defaults to production. Runtime imports and HTML routes default to development unless the process starts in production.
   * Set this explicitly for HTML routes when the server's development setting differs from its environment.
   */
  development?: boolean
  /** Use a separate store for each server or test host. */
  store?: CssStore
  /** Resolve exact package aliases in style modules relative to the plugin root. */
  aliases?: Record<string, string>
  /**
   * Forward `'inline'`, `'disable'`, or a prefix such as `'PUBLIC_*'` to Bun. A value map defines both `process.env.KEY` and `import.meta.env.KEY`.
   * Values used by a rule or an export can reach the browser. Prefer a prefix or a map of public values.
   * @example
   * vanillaExtractBunPlugin({ env: { PUBLIC_ACCENT: '#663399' } })
   */
  env?: CompileOptions['env']
  /**
   * Serialize runtime exports with explicit `import.meta.hot` handlers. This replaces live object loading for this registration.
   * A frontend HTML route uses Bun's own CSS replacement mechanism regardless of this option.
   */
  hmr?: boolean
  /**
   * Choose readable identifiers (`debug`) or compact hashes (`short`). Identifier minification and a production process select short names by default.
   * Naming never selects an environment. A production build can request debug identifiers without running development-only rules.
   */
  identOption?: 'debug' | 'short'
  /** Override the name in the nearest package.json. */
  packageName?: string
  /**
   * Share a bounded worker pool across builds. The caller must call {@link WorkerPool.terminate} after the last build.
   * Without this option each static build releases its own workers at `onEnd`, including after a compilation error.
   */
  pool?: WorkerPool
  /**
   * Compute file scope paths relative to this directory. The default is the working directory.
   * Use the same root for server and browser builds so the files hash to the same class names.
   */
  root?: string
  /**
   * Collect original declaration lines and embed a CSS source map for each sheet. The outer build's `sourcemap` setting supplies the default.
   * To compose the mappings in emitted CSS, enable `inputSourcemaps` on a Bun build that supports CSS source maps.
   */
  sourcemap?: boolean
}

/**
 * Keep runtime styles for one application or test host.
 *
 * Look up an entry by the absolute path Bun passed to `onLoad`. Each entry includes its dependencies.
 * The combined stylesheet keeps the first position for each file and uses its most recent live revision.
 *
 * @example
 * const store = new CssStore()
 * const plugin = vanillaExtractBunPlugin({ store })
 * await Bun.plugin(plugin)
 * await import('./button.css.ts')
 * const response = injectCriticalCss('<head></head>', store.css())
 */
export class CssStore {
  private readonly entries = new Map<string, { styles: StyleSheet[]; sourcemap: boolean; revision: number }>()
  private revision = 0
  /** Replace the complete dependency set after a successful runtime evaluation. */
  set(path: string, styles: StyleSheet[], sourcemap: boolean) {
    this.entries.set(path, { styles, sourcemap, revision: ++this.revision })
  }
  /** Forget the collected CSS. Bun still owns its module cache. */
  clear() {
    this.entries.clear()
  }
  /** Drop one entry while preserving styles referenced by other entries. */
  delete(path: string) {
    this.entries.delete(path)
  }
  /** Return this entry's CSS or undefined if the store has no successful load for this path. */
  get(path: string) {
    const entry = this.entries.get(path)
    return entry && stylesheetText(entry.styles, entry.sourcemap)
  }
  /** Combine the registered sheets in insertion order and adjust the source map offsets. */
  css() {
    const styles = new Map<string, StyleSheet>()
    const revisions = new Map<string, number>()
    let sourcemap = false
    for (const entry of this.entries.values()) {
      sourcemap ||= entry.sourcemap
      for (const sheet of entry.styles) {
        if ((revisions.get(sheet.file) ?? 0) > entry.revision) continue
        revisions.set(sheet.file, entry.revision)
        styles.set(sheet.file, sheet)
      }
    }
    return stylesheetText([...styles.values()], sourcemap)
  }
}
// A hot reload can import this module again while Bun still calls the original preload.
const storeKey = Symbol.for('@earthlings/vanilla-extract-plugin-bun/default-store')
const runtimeHost: typeof globalThis & { [storeKey]?: CssStore } = globalThis
const shared = watching() ? (runtimeHost[storeKey] ??= new CssStore()) : new CssStore()
/** Clear the default runtime store. Instances with an explicit store remain independent. */
export const clearCss = () => shared.clear()
/** Remove one absolute entry path from the default runtime store. */
export const deleteCssForFile = (path: string) => shared.delete(path)
/** Return the default runtime store's deduplicated stylesheet for SSR. Use {@link extractRouteCss} for a build. */
export const getCss = () => shared.css()
/** Read the default runtime store by absolute path. A missing or failed import returns undefined. */
export const getCssForFile = (path: string) => shared.get(path)

type BuildFiles = NonNullable<BuildConfig['files']>

/** Convert blobs and views once so the worker receives only cloneable bytes and strings. */
async function normalizeFiles(files: BuildFiles) {
  const sources: NonNullable<CompileOptions['files']> = {}
  for (const [name, value] of Object.entries(files)) {
    sources[resolve(name)] =
      typeof value === 'string'
        ? value
        : value instanceof Blob
          ? await value.bytes()
          : ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : new Uint8Array(value)
  }
  return sources
}

type PluginBuilderWithDispose = PluginBuilder & { onDispose?: (callback: () => void) => void }
/** A Bun registration whose caller can explicitly release long-lived resources. */
export interface VanillaExtractPlugin extends BunPlugin {
  /** Release internal runtime and HTML route resources. The caller retains its CSS store and any supplied pool. */
  dispose(this: void): void
}

/**
 * Create a Bun plugin. Register the returned object with `Bun.plugin`, `Bun.build`, or a module listed under `[serve.static]`.
 * Bundled styles use Bun's CSS pipeline. Read the runtime store only after the corresponding import has resolved.
 *
 * @param options Settings shared by this registration. Create separate instances and stores for unrelated applications.
 * @returns A plugin with a `dispose()` method. Static builds clean up their private pools automatically.
 *
 * @example
 * const build = await Bun.build({
 *   entrypoints: ['./src/app.ts'],
 *   plugins: [vanillaExtractBunPlugin({ identOption: 'debug' })],
 *   metafile: true,
 * })
 * const { css } = await extractRouteCss(build, './src/app.ts')
 */
export function vanillaExtractBunPlugin(options: VanillaExtractBunOptions = {}): VanillaExtractPlugin {
  const store = options.store ?? shared
  const runtimes = new Set<() => void>()
  const servers = new Set<() => void>()
  return {
    dispose() {
      for (const stop of runtimes) stop()
      runtimes.clear()
      for (const stop of servers) stop()
      servers.clear()
    },
    name: 'vanilla-extract-bun',
    setup(build) {
      const config: Partial<BuildConfig> & {
        development?: boolean
        tsconfigRaw?: ResolutionOptions['tsconfigRaw']
      } = build.config ?? {}
      // HTML routes pass a browser config with a root but no entrypoints.
      const serving = !('entrypoints' in config) && config.target === 'browser' && !!config.root
      const bundling = 'entrypoints' in config || serving
      const rootPath = resolve(options.root ?? process.cwd())
      const { minify, sourcemap, files } = config
      const short =
        minify === true ||
        (typeof minify === 'object' && minify.identifiers) ||
        process.env.NODE_ENV === 'production'
      const resolution: ResolutionOptions = {
        ...(config.tsconfig && { tsconfig: config.tsconfig }),
        ...(config.tsconfigRaw && { tsconfigRaw: config.tsconfigRaw }),
        ...(config.conditions && { conditions: config.conditions }),
        ...(config.loader && { loader: config.loader }),
      }
      const defaults = {
        development:
          options.development ??
          config.development ??
          ((!bundling || serving) && process.env.NODE_ENV !== 'production'),
        resolution: options.resolution ?? resolution,
        rootPath,
        ...(options.aliases && { aliases: options.aliases }),
        identOption: options.identOption ?? (short ? 'short' : 'debug'),
        sourcemap: options.sourcemap ?? (!!sourcemap && sourcemap !== 'none'),
        ...((options.env ?? config.env) !== undefined && { env: options.env ?? config.env }),
      } satisfies Partial<CompileOptions>

      let pool = options.pool
      let sources: ReturnType<typeof normalizeFiles> | undefined
      // Bun caches the loaded module for each build. Only coalesce concurrent requests here.
      const cache = new CompilationCache<CompileResult>(false)
      const checks = options.session && bundling && !serving ? new InputChecks() : undefined
      const styles = new StyleRegistry(rootPath, defaults.sourcemap)
      // Bun 1.4 removes duplicate CSS imports, but only newer linkers remove duplicate rules across files.
      const shareGlobals =
        !serving && minify === true && !defaults.sourcemap && Bun.semver.satisfies(Bun.version, '1.4.x')
      const packageNames = new Map<string, Promise<string>>()

      const graph = serving && defaults.development ? new DevelopmentGraph() : undefined
      if (bundling) {
        const release = () => {
          if (!options.pool) {
            pool?.terminate()
            pool = undefined
          }
          styles.clear()
          cache.clear()
          packageNames.clear()
          sources = undefined
        }
        if (!serving) build.onEnd(release)
        else {
          const stop = () => {
            graph?.dispose()
            release()
            servers.delete(stop)
          }
          servers.add(stop)
          const lifecycle: PluginBuilderWithDispose = build
          // Some stable builders expose a stub. An actual registration error must still reach the caller.
          try {
            lifecycle.onDispose?.(stop)
          } catch (error) {
            if (!(error instanceof Error && /not implemented|not supported/i.test(error.message))) throw error
          }
        }
      }

      async function compileOptions(filePath: string): Promise<BundlePayload> {
        const directory = dirname(filePath)
        let packageName = options.packageName
        if (packageName === undefined) {
          let pending = packageNames.get(directory)
          if (!pending) {
            pending = findPackageName(filePath)
            if (bundling && !serving) packageNames.set(directory, pending)
          }
          packageName = await pending
        }
        return {
          ...defaults,
          filePath,
          packageName,
          discoverPackages: options.packageName === undefined,
          ...(options.nativeAddon && { nativeAddon: resolve(options.nativeAddon) }),
          ...((graph || (!bundling && watching())) && { observe: true }),
          ...(files && { files: await (sources ??= normalizeFiles(files)) }),
        }
      }

      const loadStyle = async (path: string) => {
        const result = await cache
          .getOrCompile(path, async () => {
            const input = await compileOptions(path)
            const payload = {
              ...input,
              ...(shareGlobals && { shareGlobals }),
              ...(options.isolated && { isolated: true }),
            }
            if (options.session) return options.session.compile(payload, options.revision, checks)
            return (pool ??= new WorkerPool()).compile(payload)
          })
          .catch((error: unknown) => {
            if (error instanceof CompilationError) graph?.track(path, error.watchFiles, true)
            throw error
          })
        const imports = options.revision ? [] : styles.registerEntry(path, result.styles)
        const contents =
          renderModule(result.module, imports, serving ? [] : dependencies(path, result.watchFiles)) +
          (serving ? '\nimport.meta.hot.accept();' : '')
        graph?.track(path, result.watchFiles)
        return contents
      }
      graph?.setup(build, loadStyle)
      if (bundling) {
        build.onLoad({ filter: CSS_TS_FILTER, namespace: 'file' }, async ({ path, loader }) => {
          if (!isScriptLoader(loader)) return
          return { contents: await loadStyle(path), loader: 'js' }
        })
        styles.setup(build)
        return
      }
      let closed = false
      const detach = attachRuntime(
        build,
        async (path) => {
          try {
            await trackRuntime([path])
            const input = await compileOptions(path)
            // Bun retains preload callbacks but replaces the module registry on hot reload.
            // Resolve the evaluator in the same registry as the incoming style and its adapter.
            const { compileDev } = await import('./compiler')
            if (closed) return
            const result = await compileDev((pool ??= new WorkerPool()), input)
            if (closed) return
            store.set(path, result.styles, defaults.sourcemap)
            if (!options.hmr) return { exports: result.exports, loader: 'object' }
            const relativePath = (file: string) => normalizePath(relative(rootPath, file))
            const deps = result.watchFiles
              .filter((file) => file !== path && CSS_TS_FILTER.test(file))
              .map(relativePath)
            const contents = generateHmrModule(
              relativePath(path),
              result.exports,
              result.css,
              result.collector,
              deps,
            )
            return { contents, loader: 'js' }
          } catch (error) {
            if (!closed) store.delete(path)
            if (error instanceof CompilationError) await trackRuntime(error.watchFiles)
            throw error
          }
        },
        () => {
          closed = true
          if (!options.pool) pool?.terminate()
        },
      )
      runtimes.add(detach)
    },
  }
}

export default vanillaExtractBunPlugin
