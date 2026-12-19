/**
 * Produce standalone JavaScript entry files and a shared stylesheet for a design system.
 *
 * The compiler runs each entry through the same worker used by the bundler. Its structured result separates named exports and factory imports from the originating sheets.
 * Render the JavaScript directly and send the unique sheets to Bun's CSS loader so it can resolve relative images and fonts. Consumers import the generated JavaScript and link `styles.css` once.
 *
 * @module precompile
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { CompileOptions } from './compiler'
import { renderModule } from './moduleSerializer'
import { clearRelease, publish } from './publish'
import { InputChecks, StyleRevision, StyleSession } from './session'
import { StyleRegistry } from './styles'
import { CSS_TS_FILTER, findPackageName } from './utils'

/** Select source modules, their evaluation settings, and the root of the generated design system. */
export interface PrecompileOptions extends Pick<
  CompileOptions,
  'aliases' | 'identOption' | 'env' | 'development'
> {
  /** Also emit Bun bytecode and its JavaScript entry files under `bytecode/`. Use the same Bun version to load them. */
  bytecodeCache?: boolean
  /** Minify JavaScript and CSS before publishing. */
  minify?: boolean
  /** Write smaller .gz and .br variants of emitted JavaScript and CSS. */
  precompress?: boolean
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
  /** Supply a caller-owned cache for repeated design system builds. */
  session?: StyleSession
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
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep))
    throw new Error('Output must stay inside outdir')
  if (!CSS_TS_FILTER.test(path)) throw new Error(`Expected a style entry. Received ${path}`)
  const current = resolve(outdir, path.replace(CSS_TS_FILTER, '.css.js'))
  if (current === file) throw new Error(`Output would overwrite ${path}`)
  return current
}

/**
 * Check output destinations before compiling. Refuse path traversal, symlinks below the output directory, and conflicting JavaScript output names.
 * Entry failures release the worker pool even when other jobs are still pending. Stage the complete output before replacing an existing release.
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
  const relation = relative(outdir, rootPath)
  if (!relation || (!isAbsolute(relation) && relation !== '..' && !relation.startsWith('..' + sep)))
    throw new Error('The output directory cannot contain the source tree')
  if (!entries.length) {
    console.warn('[vanilla-extract] No .css.ts files found to precompile')
    await clearRelease(outdir)
    return
  }
  const outputs = entries.map((file) => destination(rootPath, outdir, file))
  if (new Set(outputs).size !== outputs.length)
    throw new Error('Several entries would write the same JavaScript file')
  const session =
    options.session ??
    new StyleSession(options.concurrency === undefined ? {} : { concurrency: options.concurrency })
  const revision = new StyleRevision()
  const checks = new InputChecks()
  try {
    const results = await Promise.all(
      entries.map(async (filePath) =>
        session.compile(
          {
            filePath,
            rootPath,
            identOption: options.identOption ?? 'short',
            packageName: options.packageName ?? (await findPackageName(filePath)),
            discoverPackages: options.packageName === undefined,
            ...(options.aliases && { aliases: options.aliases }),
            ...(options.env && { env: options.env }),
            ...(options.development !== undefined && { development: options.development }),
          },
          revision,
          checks,
        ),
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
      minify: options.minify ?? false,
    })
    const outputFiles = new Map<string, string | Blob>()
    const minifier = options.minify ? new Bun.Transpiler({ loader: 'js', minifyWhitespace: true }) : undefined
    for (const [i, output] of outputs.entries()) {
      const result = results[i]
      if (result) {
        const source = renderModule(result.module)
        outputFiles.set(output, minifier ? minifier.transformSync(source) : source)
      }
    }
    outputFiles.set(join(outdir, 'styles.css'), '')
    for (const artifact of cssBuild.outputs) {
      if (artifact.path.endsWith('.css')) outputFiles.set(join(outdir, 'styles.css'), artifact)
      else if (artifact.kind === 'asset') outputFiles.set(join(outdir, artifact.path), artifact)
    }
    await publish(outdir, outputFiles, outputs, options, revision)
  } finally {
    if (!options.session) session.dispose()
  }
}
