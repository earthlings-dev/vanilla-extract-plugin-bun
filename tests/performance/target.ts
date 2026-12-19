/** Each cold comparison starts a fresh process. Only the Node branch resolves upstream tools. */
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const [engine, dir, output, workers] = process.argv.slice(2)
if (!engine || !dir || !output) throw new Error('Expected a target, input directory, and output directory')
const entry = resolve(dir, 'index.ts')
const start = performance.now()
const versions: Record<string, string> = { runtime: process.versions.bun ?? process.version }
let workerBytes = 0
await mkdir(output, { recursive: true })
if (engine === 'vite' || engine === 'esbuild') {
  if (process.versions.bun) throw new Error('Reference builds require Node')
  const local = createRequire(
    new URL('../../vendor/vanilla-extract/packages/' + engine + '-plugin/package.json', import.meta.url),
  )
  const manifest = local('./package.json') as { version: string }
  const tool = local(engine) as { version: string; build(options: object): Promise<unknown> }
  const plugin = local('./') as { vanillaExtractPlugin(options: object): unknown }
  const plugins = [plugin.vanillaExtractPlugin({ identifiers: 'short' })]
  versions['bundler'] = tool.version
  versions['plugin'] = manifest.version
  if (engine === 'esbuild')
    await tool.build({
      entryPoints: [entry],
      bundle: true,
      minify: true,
      format: 'esm',
      outdir: output,
      plugins,
    })
  else
    await tool.build({
      root: dir,
      configFile: false,
      plugins,
      logLevel: 'error',
      build: {
        outDir: output,
        minify: true,
        cssMinify: true,
        lib: { entry, formats: ['es'], fileName: 'app' },
      },
    })
} else {
  versions['revision'] = Bun.revision
  const { vanillaExtractBunPlugin, WorkerPool } = await import('../../src')
  const pool = new WorkerPool(Number(workers), true)
  const identOption = engine === 'bun' ? 'short' : 'debug'
  const nativeAddon = fileURLToPath(new URL('../../native/labels.node', import.meta.url))
  try {
    const result = await Bun.build({
      entrypoints: [entry],
      target: 'browser',
      minify: true,
      plugins: [
        vanillaExtractBunPlugin({
          root: dir,
          identOption,
          pool,
          ...(engine === 'native' && { nativeAddon }),
        }),
      ],
    })
    for (const file of result.outputs)
      await writeFile(resolve(output, file.path), new Uint8Array(await file.arrayBuffer()))
    workerBytes = pool.stats.workerBytes
  } finally {
    pool.terminate()
  }
}
console.log(
  JSON.stringify({
    versions,
    ms: performance.now() - start,
    hostBytes: process.memoryUsage.rss(),
    workerBytes,
  }),
)
