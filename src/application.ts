/**
 * Build both sides of an application in memory. A revision publishes only after both passes and
 * the final input check succeed. Each build still owns its virtual CSS registry and module names.
 */
import type { BuildConfig, BuildOutput } from 'bun'

import { assetHandler, type PublicAsset } from './assetResponse'
import { prepareAsset } from './compression'
import { type VanillaExtractBunOptions, vanillaExtractBunPlugin } from './index'
import { linkStyles } from './linkStyles'
import { createStyleManifest, publicName } from './manifest'
import { StyleRevision, StyleSession } from './session'

export { createStyleManifest } from './manifest'
export { StyleSession } from './session'
export { assetHandler, type PublicAsset } from './assetResponse'

type Target = Pick<
  BuildConfig,
  'entrypoints' | 'plugins' | 'conditions' | 'define' | 'external' | 'loader' | 'tsconfig'
>
/** The same style configuration and virtual sources apply to both targets. */
export interface ApplicationOptions {
  client: Target
  server: Target
  styles?: Omit<VanillaExtractBunOptions, 'revision' | 'hmr' | 'store'>
  files?: BuildConfig['files']
  /** Root-relative directory for public scripts, styles, and assets. Defaults to /assets/. */
  publicPath?: string
  /** Enable Bun's production minifier. Defaults to true. */
  minify?: boolean
  /** Prepare smaller gzip and Brotli representations at build time. Defaults to true. */
  precompress?: boolean
}

/** Collect only browser outputs. Private server files and maps never enter the route table. */
export async function applicationAssets(build: BuildOutput, base = '/assets/', compress = true) {
  const files = new Map<string, PublicAsset>()
  for (const output of build.outputs) {
    if (output.kind === 'sourcemap') continue
    const url = publicName(output.path, base)
    if (files.has(url)) throw new Error('Duplicate public asset ' + url)
    files.set(
      url,
      prepareAsset(
        new Uint8Array(await output.arrayBuffer()),
        output.type || Bun.file(output.path).type,
        compress,
      ),
    )
  }
  return files
}

/** Return matching server and browser graphs, stylesheet metadata, and routes suitable for Bun.serve. */
export async function buildStyleApplication(options: ApplicationOptions) {
  const { minify = true, styles = {}, publicPath = '/assets/' } = options
  publicName('app.js', publicPath)
  const session = styles.session ?? new StyleSession(styles.pool ? { pool: styles.pool } : {})
  const revision = new StyleRevision()
  const settings: VanillaExtractBunOptions = {
    ...styles,
    session,
    revision,
    identOption: styles.identOption ?? (minify ? 'short' : 'debug'),
    development: styles.development ?? false,
    env: styles.env ?? 'disable',
    resolution: styles.resolution ?? {},
    sourcemap: styles.sourcemap ?? false,
  }
  const config = (target: Target) => ({
    ...target,
    plugins: [vanillaExtractBunPlugin(settings), ...(target.plugins ?? [])],
    metafile: true,
    ...(options.files && { files: options.files }),
    minify,
    treeShaking: true,
    ...(styles.sourcemap && { sourcemap: 'external' as const, inputSourcemaps: true }),
  })
  try {
    const browser = await Bun.build({
      ...config(options.client),
      target: 'browser',
      splitting: true,
      naming: '[name]-[hash].[ext]',
      publicPath,
    })
    revision.sealBrowser()
    const linked = await linkStyles(browser, revision, {
      publicPath,
      minify,
      root: styles.root ?? process.cwd(),
      sourcemap: !!styles.sourcemap,
      files: options.files,
    })
    const server = await Bun.build({ ...config(options.server), target: 'bun' })
    const client = { ...browser, styleLinks: { publicPath, chunks: linked.chunks } }
    const manifest = createStyleManifest(client)
    const files = await applicationAssets(client, publicPath, options.precompress ?? true)
    for (const [url, asset] of linked.assets)
      files.set(url, prepareAsset(asset.data, asset.type, options.precompress ?? true))
    const routes = Object.fromEntries([...files].map(([url, asset]) => [url, assetHandler(asset)]))
    await revision.verify()
    return { client, server, manifest, files, routes, stats: session.stats }
  } finally {
    if (!styles.session) session.dispose()
  }
}
