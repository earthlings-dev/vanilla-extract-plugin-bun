/**
 * Supply one virtual CSS import per originating file scope.
 *
 * A style can appear in multiple inner graphs. Its file path, content, and optional mappings determine the import identity so Bun can reuse it across entries.
 * Keep the file path with the CSS to resolve images and fonts relative to the declaring module. An encoded compiler import remains loadable without a registry entry.
 *
 * @module styles
 */
import { dirname, resolve } from 'node:path'

import type { PluginBuilder } from 'bun'

import { deserializeCss } from './serialize'
import { type StyleSheet, stylesheetText } from './sourceMap'

/** Own the virtual modules for one outer build or HTML server. Never share a registry across applications. */
export class StyleRegistry {
  private readonly owners = new Map<string, string[]>()
  private readonly references = new Map<string, number>()
  private readonly styles = new Map<string, StyleSheet>()
  constructor(
    private readonly root: string,
    private readonly sourcemap: boolean,
    private readonly publish?: (path: string) => Promise<string>,
  ) {}
  /** Release all sheets and their owners when the build ends or the server disposes the plugin. */
  clear() {
    this.styles.clear()
    this.owners.clear()
    this.references.clear()
  }
  /**
   * A development server can rebuild the same entry many times. Release superseded content after acquiring the replacement sheets.
   * Other entries can still refer to the previous sheet while a shared dependency is changing.
   */
  registerEntry(path: string, sheets: StyleSheet[]) {
    const ids = sheets.map((sheet) => this.register(sheet))
    for (const id of ids) this.references.set(id, (this.references.get(id) ?? 0) + 1)
    for (const id of this.owners.get(path) ?? []) {
      const count = (this.references.get(id) ?? 1) - 1
      if (count) this.references.set(id, count)
      else {
        this.references.delete(id)
        this.styles.delete(id)
      }
    }
    this.owners.set(path, ids)
    return ids
  }
  /** Return a short build-local specifier. Only a portable compiler module needs the full encoded CSS in its import string. */
  register(sheet: StyleSheet) {
    if (sheet.globalRules?.length) sheet = this.importGlobals(sheet, sheet.globalRules)
    const hash = Bun.hash(sheet.css, Bun.hash(sheet.file)).toString(36)
    const map = this.sourcemap
      ? '-' + Bun.hash(JSON.stringify([sheet.mappings, sheet.source])).toString(36)
      : ''
    const id = `vanilla-extract:${hash}${map}.css`
    const existing = this.styles.get(id)
    if (existing && (existing.file !== sheet.file || existing.css !== sheet.css))
      throw new Error('Conflicting stylesheet hashes')
    this.styles.set(id, sheet)
    return id
  }
  /**
   * CSS @import keeps the last occurrence of each rule. A repeated JavaScript import would keep the first and could change the cascade.
   * Keep each intervening block in its original directory. The static build releases these nested sheets together at onEnd.
   */
  private importGlobals(sheet: StyleSheet, ranges: [number, number][]): StyleSheet {
    const imports: string[] = []
    const append = (file: string, css: string) => {
      const id = this.register({ file, css, mappings: [] })
      imports.push(`@import "${id}";`)
    }
    let cursor = 0
    for (const [start, end] of ranges) {
      if (cursor < start) append(sheet.file, sheet.css.slice(cursor, start))
      append('', sheet.css.slice(start, end))
      cursor = end + 1
    }
    imports.push(sheet.css.slice(cursor))
    return { file: sheet.file, css: imports.join('\n'), mappings: [] }
  }
  /** Resolve short IDs, portable CSS imports, and watch edges before Bun loads the corresponding modules. */
  setup(build: PluginBuilder) {
    const { root, sourcemap, styles } = this
    // Keep watch edges distinct from real imports of the same stylesheet.
    build.onResolve({ filter: /\?ve-watch-dep$/ }, ({ path, importer }) => ({
      path: resolve(dirname(importer), path.slice(0, -'?ve-watch-dep'.length)),
      namespace: 've-watch',
    }))
    build.onLoad({ filter: /.*/, namespace: 've-watch' }, () => ({ contents: 'export {}', loader: 'js' }))
    const namespace = 've-css'
    build.onResolve({ filter: /^vanilla-extract:/ }, ({ path }) => ({ path, namespace }))
    build.onResolve(
      { filter: /\.(?:png|jpe?g|gif|webp|svg|ico|avif|bmp|woff2?|otf|eot|ttf|css)(?:[?#]|$)/i },
      ({ path, importer }) => {
        const sheet = styles.get(importer)
        if (!sheet || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(path)) return
        const [file] = path.split(/[?#]/)
        if (!file) return
        const physical = resolve(dirname(resolve(root, sheet.file)), file)
        if (this.publish && !file.endsWith('.css'))
          return this.publish(physical).then((url) => ({
            path: url + path.slice(file.length),
            external: true,
          }))
        return { path: physical, namespace: 'file' }
      },
    )
    build.onLoad({ filter: /.*/, namespace }, ({ path }) => {
      const sheet = styles.get(path)
      if (sheet)
        return {
          contents: stylesheetText([sheet], sourcemap),
          loader: 'css',
          resolveDir: dirname(resolve(root, sheet.file)),
        }
      const start = path.indexOf('?')
      if (start === -1) throw new Error('Invalid virtual CSS path (no query string)')
      const params = new URLSearchParams(path.slice(start + 1))
      const source = params.get('source')
      if (!source) throw new Error('Missing source parameter in virtual CSS path')
      const file = params.get('file')
      return {
        contents: deserializeCss(source),
        loader: 'css',
        resolveDir: file ? dirname(resolve(root, file)) : root,
      }
    })
  }
}
