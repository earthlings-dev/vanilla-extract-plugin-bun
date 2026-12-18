/**
 * Produce standalone JavaScript entry files and a shared stylesheet for a design system.
 *
 * The compiler runs each entry through the same worker used by the bundler. Its structured result separates named exports and factory imports from the originating sheets.
 * Render the JavaScript directly and send the unique sheets to Bun's CSS loader so it can resolve relative images and fonts. Consumers import the generated JavaScript and link `styles.css` once.
 *
 * @module precompile
 */
import { lstat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { CompileOptions } from './compiler'
import { renderModule } from './moduleSerializer'
import { StyleRegistry } from './styles'
import { CSS_TS_FILTER, findPackageName } from './utils'
import { WorkerPool } from './workerPool'

/** Select source modules, their evaluation settings, and the root of the generated design system. */
export interface PrecompileOptions extends Pick<
  CompileOptions,
  'aliases' | 'identOption' | 'env' | 'development'
> {
  /** Also emit Bun bytecode and its JavaScript entry files under `bytecode/`. Use the same Bun version to load them. */
  bytecodeCache?: boolean
  /** Absolute paths or paths relative to rootPath. The first occurrence of each entry determines its position in the merged CSS. */
  entries?: string[]
  /** Destination for the relative module tree, shared stylesheet, assets, and optional bytecode. */
  outdir: string
  /** Override automatic package discovery for all entries. */
  packageName?: string
  /** Discovery globs when entries is empty. The defaults select `.css.ts` and `.css.tsx`, excluding dotfiles. */
  patterns?: string[]
  /** Base directory for input discovery, output layout, and file-scope hashing. */
  rootPath: string
  /** Maximum number of simultaneous worker processes. Output order is independent of completion order. */
  concurrency?: number
}

function discover({ rootPath, patterns = ['**/*.css.ts', '**/*.css.tsx'] }: PrecompileOptions) {
  return patterns.flatMap((pattern) =>
    [
      ...new Bun.Glob(pattern).scanSync({
        cwd: rootPath,
        absolute: true,
        onlyFiles: true,
        followSymlinks: false,
        dot: false,
      }),
    ].sort(),
  )
}

function destination(root: string, outdir: string, file: string) {
  const path = relative(root, file)
  if (!CSS_TS_FILTER.test(path)) throw new Error(`Expected a style entry. Received ${path}`)
  const current = resolve(outdir, path.replace(CSS_TS_FILTER, '.css.js'))
  if (current === file) throw new Error(`Output would overwrite ${path}`)
  return current
}

async function validateOutput(outdir: string, file: string) {
  const path = relative(outdir, file)
  if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep))
    throw new Error('Output must stay inside outdir')
  let current = outdir
  for (const segment of path.split(sep)) {
    current = join(current, segment)
    const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (stat?.isSymbolicLink()) throw new Error(`Output crosses a symbolic link at ${path}`)
  }
}

/**
 * Check output destinations before compiling. Refuse path traversal, symlinks below the output directory, and conflicting JavaScript output names.
 * Entry failures release the worker pool even when other jobs are still pending. A write failure can leave earlier outputs on disk.
 *
 * @example
 * await precompileDesignSystem({
 *   rootPath: './src',
 *   entries: ['theme.css.ts', 'button.css.ts'],
 *   outdir: './dist',
 *   concurrency: 2,
 * })
 */
export async function precompileDesignSystem(options: PrecompileOptions) {
  const rootPath = resolve(options.rootPath)
  const outdir = resolve(options.outdir)
  const files = options.entries?.length ? options.entries : discover(options)
  const entries = [...new Set(files.map((path) => resolve(rootPath, path)))]
  if (!entries.length) {
    console.warn('[vanilla-extract] No .css.ts files found to precompile')
    return
  }
  const outputs = entries.map((file) => destination(rootPath, outdir, file))
  for (const path of outputs) await validateOutput(outdir, path)
  if (new Set(outputs).size !== outputs.length)
    throw new Error('Several entries would write the same JavaScript file')
  const pool = new WorkerPool(options.concurrency)
  try {
    const results = await Promise.all(
      entries.map(async (filePath) =>
        pool.compile({
          filePath,
          rootPath,
          identOption: options.identOption ?? 'short',
          packageName: options.packageName ?? (await findPackageName(filePath)),
          discoverPackages: options.packageName === undefined,
          ...(options.aliases && { aliases: options.aliases }),
          ...(options.env && { env: options.env }),
          ...(options.development !== undefined && { development: options.development }),
        }),
      ),
    )
    const registry = new StyleRegistry(rootPath, false)
    const imports = new Set(
      results.flatMap((result) => result.styles.map((sheet) => registry.register(sheet))),
    )
    const entry = join(rootPath, '__ve_styles.ts')
    const cssBuild = await Bun.build({
      entrypoints: [entry],
      files: { [entry]: renderModule({ exportStatements: [], functionImports: [] }, [...imports]) },
      plugins: [{ name: 'precompile-styles', setup: (build) => registry.setup(build) }],
      target: 'browser',
    })
    const outputFiles = new Map<string, string | Blob>()
    for (const [i, output] of outputs.entries()) {
      const result = results[i]
      if (result) outputFiles.set(output, renderModule(result.module))
    }
    outputFiles.set(join(outdir, 'styles.css'), '')
    for (const artifact of cssBuild.outputs) {
      if (artifact.path.endsWith('.css')) outputFiles.set(join(outdir, 'styles.css'), artifact)
      else if (artifact.kind === 'asset') outputFiles.set(join(outdir, artifact.path), artifact)
    }
    for (const path of outputFiles.keys()) if (!outputs.includes(path)) await validateOutput(outdir, path)
    for (const [path, source] of outputFiles) await Bun.write(path, source)
    if (options.bytecodeCache) {
      const bytecode = await Bun.build({ entrypoints: outputs, root: outdir, target: 'bun', bytecode: true })
      for (const output of bytecode.outputs) {
        const target = join(outdir, 'bytecode', output.path)
        await validateOutput(outdir, target)
        await Bun.write(target, output)
      }
    }
  } finally {
    pool.terminate()
  }
}
