/**
 * The worker owns each inner `Bun.build`. It uses an ESM entry point so the evaluator can import the resulting code through a fresh blob URL.
 *
 * A `bundle` request stops after resolving, transforming, and bundling the style graph. Runtime callers evaluate that code locally.
 * A `compile` request continues through adapter collection, CSS rendering, and export serialization here. Its response contains plain data that Bun can transfer over IPC.
 *
 * The worker must keep the adapter, file-scope registry, and style functions in the same vanilla-extract installation. External imports let these APIs share runtime state during evaluation.
 * The message loop also supports the Worker API. The public pool launches subprocesses and permits one request per child.
 *
 * @module worker
 */
import { dirname, resolve } from 'node:path'

import type { BuildConfig, BuildOutput, BunPlugin } from 'bun'

import type { IdentOption } from './adapter'
import type { SourceLineMaps } from './debugIds'
import { evaluateModule } from './evaluateModule'
import { addFileScope, FILE_SCOPE_HEADER_LINES } from './fileScope'
import { type SerializedExports, serializeExports } from './moduleSerializer'
import { renderStyles, type StyleSheet } from './sourceMap'
import { CSS_TS_FILTER, findPackageName, isScriptLoader } from './utils'

declare let self: Worker

if (Bun.isMainThread && !process.send) {
  throw new Error('worker.ts must be run as a subprocess with IPC or a Worker thread.')
}

/** Forward only options that affect input resolution. The inner build always targets Bun and emits ESM. */
export type ResolutionOptions = Pick<BuildConfig, 'conditions' | 'tsconfig' | 'loader'> & {
  tsconfigRaw?: string | Record<string, unknown>
}

/** One immutable input snapshot sent to a worker. Each path in the overlay is absolute. */
export interface BundlePayload {
  /** Select the evaluation environment independently of the identifier format. */
  development?: boolean
  /** Pass the outer build's resolution settings to the inner build without changing its Bun target. */
  resolution?: ResolutionOptions
  /** Exact module specifiers mapped to files under the configured root. */
  aliases?: Record<string, string>
  /** Pass a prefix to Bun or explicitly define selected keys during style evaluation. */
  env?: Record<string, string> | string
  /** Absolute entry path used for resolution and diagnostics. */
  filePath: string
  /** Virtual sources override disk contents. The plugin converts blobs and views before dispatch. */
  files?: Record<string, string | Uint8Array>
  /** Select readable or compact class names independently of the evaluation environment. */
  identOption: IdentOption
  /** Vanilla-extract hashes the package name together with each relative file path. */
  packageName: string
  /** When the caller supplied no override, resolve nested package boundaries independently. */
  discoverPackages?: boolean
  /** Absolute directory from which file scopes and CSS source paths are calculated. */
  rootPath: string
  /** Track calls through evaluation and return mapping data even when identifiers are short. */
  sourcemap?: boolean
}

interface Dependencies {
  /** Debug identifiers and their zero-based source lines, keyed by input path. */
  sourceLineMaps: SourceLineMaps
  /** Resolved metafile inputs, including imported token files and other non-style dependencies. */
  watchFiles: string[]
}

/** Stop before importing the bundle when the caller needs live runtime exports. */
export interface BundleResult extends Dependencies {
  /** ESM source to evaluate in the process that owns the adapter. */
  bundledCode: string
  type: 'bundle'
}

export interface CompilePayload extends BundlePayload {
  /** Mark global rules that the static CSS linker can share across different scopes. */
  shareGlobals?: boolean
}

/**
 * Cloneable data for static builds. Keeping the module separate lets precompilation emit plain ESM and lets the outer loader add short CSS import specifiers.
 * Each sheet retains its source file so a relative asset URL resolves in the directory that declared the rule.
 */
export interface CompileResult extends Dependencies {
  /** Ordered JavaScript fragments ready to combine with the outer build's CSS and watch imports. */
  module: SerializedExports
  /** One sheet per contributing scope, in the order encountered during evaluation. */
  styles: StyleSheet[]
  type: 'compile'
}

/** Carry native build diagnostics across IPC without depending on non-enumerable Error properties. */
export interface SerializedBuildLog {
  column?: number
  file?: string
  level: string
  line?: number
  lineText?: string
  message: string
}

export interface WorkerErrorPayload {
  buildLogs?: SerializedBuildLog[]
  filePath: string
  message: string
  name: string
  stack?: string
}

export type WorkerRequest =
  { type: 'bundle'; payload: BundlePayload } | { type: 'compile'; payload: CompilePayload }
export type WorkerMessage =
  { ok: false; error: WorkerErrorPayload } | { ok: true; data: BundleResult | CompileResult }

/**
 * Bun reports lines after the file-scope header has been added. Oxc reports positions before wrapping.
 * Subtract the header only for Bun diagnostics that point into transformed style modules.
 */
class BundleError extends Error {
  readonly buildLogs: SerializedBuildLog[]

  constructor(logs: BuildOutput['logs'], diagnostics: SerializedBuildLog[]) {
    super(
      logs
        .filter((log) => log.level === 'error')
        .map((log) => log.message)
        .join('\n'),
    )
    this.name = 'BundleError'
    this.buildLogs = diagnostics.length
      ? diagnostics
      : logs.map(({ level, message, position }) => {
          if (!position) return { level, message }
          const { file, line, column, lineText } = position
          const originalLine = CSS_TS_FILTER.test(file) ? Math.max(1, line - FILE_SCOPE_HEADER_LINES) : line
          return { level, message, file, line: originalLine, column, lineText }
        })
  }
}

/**
 * Transform every imported style file before Bun visits its macro calls.
 * Otherwise an imported theme would allocate identifiers in its importer's scope.
 * Skip an explicitly selected non-script loader so an import such as `with { type: 'text' }` still returns the original file.
 * Oxc loads on demand for debug identifiers or source maps. A short, unmapped build bypasses parsing here.
 */
function createInnerPlugin(
  payload: BundlePayload,
  sourceLineMaps: SourceLineMaps,
  diagnostics: SerializedBuildLog[],
): BunPlugin {
  return {
    name: 've-inner-transform',
    setup(build) {
      const packages = new Map<string, Promise<string>>()
      packages.set(dirname(payload.filePath), Promise.resolve(payload.packageName))
      if (payload.sourcemap)
        build.onResolve({ filter: /^ve:rule-location$/ }, () => ({ path: locationHelper }))
      const { aliases } = payload
      if (aliases) {
        build.onResolve({ filter: /^[^./]/ }, ({ path }) => {
          if (!Object.hasOwn(aliases, path)) return
          const target = aliases[path]
          if (target) return { path: resolve(payload.rootPath, target) }
          return
        })
      }
      build.onLoad({ filter: CSS_TS_FILTER, namespace: 'file' }, async ({ path, loader }) => {
        if (!isScriptLoader(loader)) return
        const input = payload.files?.[path]
        let source =
          input === undefined
            ? await Bun.file(path).text()
            : typeof input === 'string'
              ? input
              : new TextDecoder().decode(input)
        const debug = payload.identOption === 'debug'
        if (debug || payload.sourcemap) {
          const { addDebugIds, StyleParseError } = await import('./debugIds')
          try {
            const result = addDebugIds(source, path, { debug, sourcemap: !!payload.sourcemap })
            source = result.code
            if (Object.keys(result.sourceLineByDebugId).length)
              sourceLineMaps[path] = result.sourceLineByDebugId
          } catch (error) {
            if (error instanceof StyleParseError) {
              const { file, line, column, lineText, message } = error
              diagnostics.push({ file, line, column, lineText, message, level: 'error' })
            }
            throw error
          }
        }
        let packageName = payload.packageName
        if (payload.discoverPackages) {
          const folder = dirname(path)
          let found = packages.get(folder)
          if (!found) packages.set(folder, (found = findPackageName(path)))
          packageName = await found
        }
        const contents = addFileScope({
          source,
          filePath: path,
          rootPath: payload.rootPath,
          packageName,
        })
        return { contents, loader }
      })
    },
  }
}

/** Explicit values override the mode default. Quote every replacement so Bun parses it as a string literal. */
function environment({ env, development }: BundlePayload): Pick<BuildConfig, 'define' | 'env'> {
  const define: Record<string, string> = {
    'process.env.NODE_ENV': JSON.stringify(development ? 'development' : 'production'),
  }
  if (typeof env === 'string') {
    if (!isEnvMode(env)) throw new TypeError('Expected inline, disable, or a prefix ending in * for env')
    return { define, env }
  }
  for (const [key, value] of Object.entries(env ?? {})) {
    const literal = JSON.stringify(value)
    define[`process.env.${key}`] = literal
    define[`import.meta.env.${key}`] = literal
  }
  return { define }
}

function isEnvMode(value: string): value is NonNullable<BuildConfig['env']> {
  return value === 'inline' || value === 'disable' || value.endsWith('*')
}

const locationHelper = resolve(import.meta.dir, 'ruleLocation.ts')
/**
 * Resolve the complete graph and select the executable artifact by kind. A style can also import assets that produce other outputs.
 * Keep the source-map helper out of the application's watch graph.
 */
async function bundle(payload: BundlePayload): Promise<BundleResult> {
  const sourceLineMaps: SourceLineMaps = {}
  const diagnostics: SerializedBuildLog[] = []
  const result = await Bun.build({
    ...payload.resolution,
    entrypoints: [payload.filePath],
    plugins: [createInnerPlugin(payload, sourceLineMaps, diagnostics)],
    target: 'bun',
    format: 'esm',
    // Bare imports can register global rules even in a package marked sideEffects: false.
    ignoreDCEAnnotations: true,
    metafile: true,
    throw: false,
    external: ['@vanilla-extract/*'],
    ...environment(payload),
    ...(payload.files && { files: payload.files }),
  })
  if (!result.success) throw new BundleError(result.logs, diagnostics)
  const entry = result.outputs.find((output) => output.kind === 'entry-point' && output.loader !== 'css')
  if (!entry) throw new Error(`No JavaScript entry for ${payload.filePath}`)
  // Bun reports input paths relative to its working directory. The plugin root only controls file scopes.
  const watchFiles = Object.keys(result.metafile?.inputs ?? {})
    .map((path) => resolve(path))
    .filter((path) => path !== locationHelper)
  return { type: 'bundle', bundledCode: await entry.text(), watchFiles, sourceLineMaps }
}

/** Render CSS before serializing exports because selector rewriting records which compositions are in use. */
async function compile(
  payload: CompilePayload,
  { bundledCode, watchFiles, sourceLineMaps }: BundleResult,
): Promise<CompileResult> {
  const { collector, exports } = await evaluateModule(bundledCode, payload.identOption)
  const styles = renderStyles(collector, payload.rootPath, payload.sourcemap, payload.shareGlobals)
  return { type: 'compile', module: serializeExports(exports, collector), styles, watchFiles, sourceLineMaps }
}

function send(message: WorkerMessage) {
  if (Bun.isMainThread) process.send?.(message)
  else self.postMessage(message)
}

async function handleRequest({ type, payload }: WorkerRequest) {
  try {
    const result = await bundle(payload)
    send({ ok: true, data: type === 'bundle' ? result : await compile(payload, result) })
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error))
    send({
      ok: false,
      error: {
        name: cause.name,
        message: cause.message,
        filePath: payload.filePath,
        ...(cause.stack !== undefined && { stack: cause.stack }),
        ...(cause instanceof BundleError && { buildLogs: cause.buildLogs }),
      },
    })
  }
}

if (Bun.isMainThread) {
  process.on('message', (request: WorkerRequest) => {
    void handleRequest(request)
  })
} else {
  self.onmessage = (event: MessageEvent<WorkerRequest>) => {
    void handleRequest(event.data)
  }
}
