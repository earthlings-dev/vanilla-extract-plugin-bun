/**
 * Index Bun's final artifacts once. Static imports contribute to the initial cascade, and dynamic
 * imports start independent routes. The public base identifies the original location of inlined CSS.
 */
import { isAbsolute, normalize, resolve, sep } from 'node:path'

import type { BuildOutput } from 'bun'

/** Public links and a lazy reader for one entry. All arrays preserve first-use order. */
export interface RouteStyles {
  /** Load this script after the server has rendered the entry's markup. */
  script: string
  /** Attach these links in order. */
  stylesheets: readonly string[]
  /** JavaScript modules reached through static imports. */
  preload: readonly string[]
  /** Files referenced by the entry's stylesheets. */
  assets: readonly string[]
  /** Resolve each dynamic chunk separately on navigation. */
  lazy: readonly string[]
  /** Read the ordered sheets as one string for critical CSS injection. */
  css(): Promise<string>
  read(): Promise<Map<string, string>>
}

export function publicName(path: string, base: string) {
  const name = path.replaceAll('\\', '/').replace(/^\.\//, '')
  if (
    !base.startsWith('/') ||
    base.startsWith('//') ||
    !base.endsWith('/') ||
    /[?#\\]/.test(base) ||
    name.startsWith('/') ||
    name.split('/').includes('..')
  )
    throw new Error('Expected relative artifact names and a local public directory ending in /')
  return base + name
}

/** A relative URL inside an inline style would otherwise resolve from the document's route. */
export function rebaseCss(css: string, href: string) {
  const tokens =
    /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\burl\(\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|((?:\\.|[^)"'\\])*))\s*\)/gi
  return css.replace(tokens, (whole: string, a?: string, b?: string, c?: string) => {
    const value = (a ?? b ?? c)?.trim()
    if (!value || /^(?:[a-z][\w+.-]*:|\/|#|var\()/i.test(value)) return whole
    const url = new URL(value.replace(/\\([() ])/g, '$1'), new URL(href, 'http://assets.local'))
    return 'url("' + url.pathname + url.search + url.hash + '")'
  })
}

/**
 * Index emitted JavaScript and CSS by source entry or emitted chunk.
 * Pass the same root-relative publicPath as the host to rebase external URLs when inlining.
 */
export function createStyleManifest(
  build: BuildOutput & {
    styleLinks?: { publicPath: string; chunks: Map<string, { files: string[]; assets: string[] }> }
  },
  options: { publicPath?: string } = {},
) {
  if (!build.success || !build.metafile)
    throw new Error('Route CSS requires a successful build with metafile enabled')
  const cwd = process.cwd()
  const key = (path: string) => resolve(cwd, path)
  const entries = new Map<string, string>()
  const outputs = new Map(Object.entries(build.metafile.outputs))
  const names = new Map<string, string>()
  const sources = new Map<string, Promise<string>>()
  const artifacts = new Map<string, Bun.BuildArtifact | null>()
  function index(name: string, file: Bun.BuildArtifact) {
    artifacts.set(name, artifacts.has(name) && artifacts.get(name) !== file ? null : file)
  }
  for (const file of build.outputs) {
    if (file.kind === 'sourcemap' || !file.path.endsWith('.css')) continue
    index(key(file.path), file)
    // An outdir makes Bun's artifact path absolute while its metadata still names a relative file.
    const parts = normalize(file.path).split(sep)
    for (let i = 0; i < parts.length; i++) index(parts.slice(i).join(sep), file)
  }
  const base = options.publicPath ?? build.styleLinks?.publicPath
  const url = (path: string) => (base ? publicName(path, base) : path)
  for (const [path, meta] of outputs) {
    names.set(key(path), path)
    names.set(key(url(path)), path)
    if (meta.entryPoint && !path.endsWith('.css')) entries.set(key(meta.entryPoint), path)
  }
  function read(path: string) {
    const cached = sources.get(path)
    if (cached) return cached
    const artifact = artifacts.get(isAbsolute(path) ? key(path) : normalize(path))
    if (!artifact) throw new Error('Expected one CSS artifact for ' + path)
    const text = artifact.text().then((css) => (base ? rebaseCss(css, url(path)) : css))
    sources.set(path, text)
    return text
  }
  function route(entrypoint: string): RouteStyles {
    const entry = entries.get(key(entrypoint)) ?? names.get(key(entrypoint))
    if (!entry) throw new Error('Unknown entry point ' + entrypoint)
    const sheets = new Set<string>()
    const preload = new Set<string>()
    const lazy = new Set<string>()
    const assets = new Set<string>()
    const visited = new Set<string>()
    function visit(path: string) {
      if (visited.has(path)) return
      visited.add(path)
      const meta = outputs.get(path)
      if (!meta) throw new Error('Missing artifact metadata for ' + path)
      for (const item of meta.imports) {
        const dep = names.get(key(item.path)) ?? names.get(resolve(key(path), '..', item.path))
        if (!dep) continue
        if (item.kind === 'dynamic-import') lazy.add(url(dep))
        else if (item.kind === 'import-statement') {
          visit(dep)
          if (dep !== entry) preload.add(url(dep))
        } else if (item.kind === 'url-token') assets.add(url(dep))
      }
      if (path.endsWith('.css')) sheets.add(path)
      // The linker already walked this entry's entire static graph in source order.
      // Inserting a shared chunk's styles first would move them ahead of earlier local imports.
      const links = path === entry ? build.styleLinks?.chunks.get(path) : undefined
      for (const file of links?.files ?? []) sheets.add(file)
      for (const asset of links?.assets ?? []) assets.add(asset)
      if (meta.cssBundle) {
        const sheet = names.get(key(meta.cssBundle)) ?? meta.cssBundle
        if (outputs.has(sheet)) visit(sheet)
        sheets.add(sheet)
      }
    }
    visit(entry)
    const readSheets = async () =>
      new Map(await Promise.all([...sheets].map(async (path) => [path, await read(path)] as const)))
    return {
      script: url(entry),
      stylesheets: [...sheets].map(url),
      preload: [...preload],
      assets: [...assets],
      lazy: [...lazy],
      read: readSheets,
      css: async () => [...(await readSheets()).values()].join('\n'),
    }
  }
  return { resolve: route, entries: [...entries.values()].map(url) }
}
