/**
 * The runtime needs the actual functions returned by recipes and sprinkles. {@link compileDev} sends only the dependency build to the worker and imports its output in the caller's process.
 *
 * {@link compileProd} exposes the portable compiler result. It assembles a self-contained JavaScript module with encoded CSS imports after the worker returns.
 * The bundler and precompiler consume the worker's structured result directly so the CSS travels over IPC once.
 *
 * @module compiler
 */
import { dirname, relative } from 'node:path'

import type { IdentOption } from './adapter'
import { evaluateInMainThread } from './evaluate'
import type { Evaluation } from './evaluateModule'
import { normalizePath } from './fileScope'
import { renderModule } from './moduleSerializer'
import { trackRuntime } from './runtimeLoader'
import { serializeCss } from './serialize'
import { renderStyles, type StyleSheet, stylesheetText } from './sourceMap'
import type { BundlePayload, BundleResult } from './worker'
import type { WorkerPool } from './workerPool'

/** Inputs to a single compilation. Use the same root and package name across every entry that can share styles. */
export interface CompileOptions extends Omit<BundlePayload, 'identOption'> {
  /** Default to debug names for live imports and short names for standalone compilation. */
  identOption?: IdentOption
}
type Dependencies = Pick<BundleResult, 'watchFiles' | 'sourceLineMaps'>
/** A live module namespace, the adapter's collected rules, and the dependency graph for a runtime import. */
export interface DevCompileResult extends Evaluation, Dependencies {
  /** Combined stylesheet for this entry and its transitive style imports, including an inline map when requested. */
  css: string
  /** Sheets in evaluation order. The runtime uses them to combine entries without repeating a shared theme. */
  styles: StyleSheet[]
}
/** Portable results for tools that consume a compilation outside Bun's current build. */
export interface ProdCompileResult extends Dependencies {
  /** Human-readable CSS before the outer build resolves asset URLs or applies browser targets. */
  css: string
  /** Named exports, recipe factory imports, and one encoded CSS import per contributing scope. */
  jsSource: string
  /** The entire stylesheet encoded with the public CSS codec. */
  serializedCss: string
}

/**
 * Bundle the dependency graph in a subprocess, then queue the import behind any active main-thread evaluation.
 * A successful import returns live functions, which cannot cross the worker's structured-clone boundary.
 * The caller owns the pool and can reuse it even after an evaluation rejects.
 */
export async function compileDev(pool: WorkerPool, options: CompileOptions): Promise<DevCompileResult> {
  const { identOption = 'debug' } = options
  const { bundledCode, sourceLineMaps, watchFiles, contents } = await pool.bundle({
    development: true,
    ...options,
    identOption,
  })
  if (options.observe) await trackRuntime(watchFiles)
  const { collector, exports } = await evaluateInMainThread(bundledCode, identOption)
  const styles = renderStyles(collector, options.rootPath, options.sourcemap, false, contents)
  const css = stylesheetText(styles, options.sourcemap)
  return { exports, collector, css, styles, sourceLineMaps, watchFiles }
}

/** Keep watch imports relative to the importing module. A bare filename would trigger package resolution. */
export function dependencies(entry: string, files: string[]) {
  return files
    .filter((file) => file !== entry)
    .map((file) => {
      const dep = normalizePath(relative(dirname(entry), file))
      return dep.startsWith('../') ? dep : './' + dep
    })
}

/**
 * Evaluate and serialize the module in a worker. Preserve the per-file imports for {@link extractCriticalCss} before bundling.
 * Once Bun consumes the imports, the emitted CSS artifacts and build metadata identify each route's stylesheet.
 */
export async function compileProd(pool: WorkerPool, options: CompileOptions): Promise<ProdCompileResult> {
  const { module, styles, watchFiles, sourceLineMaps } = await pool.compile({
    ...options,
    identOption: options.identOption ?? 'short',
  })
  const css = stylesheetText(styles, options.sourcemap)
  const serializedCss = serializeCss(css)
  const imports = styles.map((sheet) => {
    const value =
      styles.length === 1 ? serializedCss : serializeCss(stylesheetText([sheet], options.sourcemap))
    return `vanilla-extract:virtual.css?source=${encodeURIComponent(value)}&file=${encodeURIComponent(sheet.file)}`
  })
  return {
    css,
    serializedCss,
    watchFiles,
    sourceLineMaps,
    jsSource: renderModule(module, imports, dependencies(options.filePath, watchFiles)),
  }
}
