/**
 * Bun can merge a lazy import's CSS into its parent bundle. Walk static source edges after splitting
 * JavaScript and link each style scope once, preserving the order of the importing entry.
 */
import { extname, resolve } from 'node:path'

import type { BuildConfig, BuildOutput } from 'bun'

import { publicName } from './manifest'
import type { StyleRevision } from './session'
import type { StyleSheet } from './sourceMap'
import { StyleRegistry } from './styles'

interface LinkOptions {
  publicPath: string
  root: string
  minify: boolean
  sourcemap: boolean
  files: BuildConfig['files']
}

async function readBytes(path: string, files: BuildConfig['files']) {
  const value = Object.entries(files ?? {}).find(([name]) => resolve(name) === path)?.[1]
  if (value === undefined) return Bun.file(path).bytes()
  if (typeof value === 'string') return new TextEncoder().encode(value)
  if (value instanceof Blob) return value.bytes()
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return new Uint8Array(value)
}

export async function linkStyles(build: BuildOutput, revision: StyleRevision, options: LinkOptions) {
  const meta = build.metafile
  if (!meta) throw new Error('Expected application metadata')
  const assets = new Map<string, { data: Uint8Array; type: string }>()
  const chunks = new Map<string, { files: string[]; assets: string[] }>()
  const linked = new Map<string, { file: string; urls: string[] }>()
  async function emit(sheet: StyleSheet) {
    const urls = new Set<string>()
    const registry = new StyleRegistry(options.root, options.sourcemap, async (path) => {
      const data = await readBytes(path, options.files)
      const url = publicName('asset-' + Bun.hash(data).toString(36) + extname(path), options.publicPath)
      assets.set(url, { data, type: Bun.file(path).type })
      urls.add(url)
      return url
    })
    const name = './ve-scope.ts'
    const output = await Bun.build({
      target: 'browser',
      entrypoints: [name],
      files: { [name]: 'import ' + JSON.stringify(registry.register(sheet)) },
      plugins: [{ name: 'link-styles', setup: (builder) => registry.setup(builder) }],
      // Two unrelated scopes can emit identical text on opposite sides of an overriding rule.
      naming: 'style-' + Bun.hash(sheet.file).toString(36) + '-[hash].[ext]',
      minify: options.minify,
      ...(options.sourcemap && { sourcemap: 'external' as const, inputSourcemaps: true }),
    })
    const css = output.outputs.find((file) => file.path.endsWith('.css'))
    if (!css) throw new Error('Missing stylesheet for ' + sheet.file)
    for (const artifact of output.outputs)
      if (
        !artifact.path.endsWith('.js') &&
        !artifact.path.endsWith('.js.map') &&
        !build.outputs.some((other) => other.path === artifact.path)
      )
        build.outputs.push(artifact)
    return { file: css.path, urls: [...urls] }
  }
  for (const [chunk, output] of Object.entries(meta.outputs)) {
    if (!chunk.endsWith('.js')) continue
    const files = new Set<string>()
    const urls = new Set<string>()
    const visited = new Set<string>()
    async function visit(input: string) {
      if (visited.has(input)) return
      visited.add(input)
      for (const item of meta?.inputs[input]?.imports ?? []) {
        if (!item.external && (item.kind === 'import-statement' || item.kind === 'require-call'))
          await visit(item.path)
      }
      for (const sheet of revision.sheetsFor(resolve(input)) ?? []) {
        const link = linked.get(sheet.file) ?? (await emit(sheet))
        linked.set(sheet.file, link)
        files.add(link.file)
        for (const url of link.urls) urls.add(url)
      }
    }
    if (output.entryPoint) await visit(output.entryPoint)
    else for (const input of Object.keys(output.inputs)) await visit(input)
    chunks.set(chunk, { files: [...files], assets: [...urls] })
  }
  return { chunks, assets }
}
