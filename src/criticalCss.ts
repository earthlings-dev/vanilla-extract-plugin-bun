/**
 * Extract CSS at the point where the application has access to it.
 *
 * {@link extractRouteCss} follows the final build metadata to CSS artifacts for a selected entry. Use this in a static or code-split application.
 * {@link extractCriticalCss} reads encoded import specifiers in a portable compiler module before the outer bundler consumes them.
 * {@link injectCriticalCss} accepts the CSS returned by either function and streams it into the HTML response.
 *
 * @module criticalCss
 */
import { isAbsolute, normalize, resolve, sep } from 'node:path'

import type { BuildOutput } from 'bun'

import { deserializeCss } from './serialize'
const VIRTUAL_CSS_REGEX = /vanilla-extract:virtual\.css\?[^"'\s)]+/g
/** One or more compiler outputs containing self-contained `vanilla-extract:virtual.css` imports. */
export interface CriticalCssOptions {
  /** JavaScript source strings from the portable compiler, in the desired cascade order. */
  bundles: string[]
}
/** CSS in discovery order, plus a lookup table keyed by originating file or emitted CSS artifact. */
export interface CriticalCssResult {
  /** Combined declarations ready for {@link injectCriticalCss}. An entry without styles yields an empty string. */
  css: string
  /** Keys are source paths for encoded imports and emitted stylesheet paths for final builds. */
  cssByFile: Map<string, string>
}
/**
 * Decode standalone compiler imports before Bun resolves the CSS. Deduplicate identical payloads across bundles.
 * Once Bun has emitted separate CSS files, use {@link extractRouteCss} to find them by entry point.
 *
 * @returns Decoded CSS grouped by the file named in each import. A bundle without encoded imports contributes no CSS.
 * @throws If a matching import contains an invalid URI escape or a corrupt compressed payload.
 */
export function extractCriticalCss(options: CriticalCssOptions): CriticalCssResult {
  const cssByFile = new Map<string, string>()
  const seen = new Set<string>()
  for (const bundle of options.bundles) {
    let match: null | RegExpExecArray
    VIRTUAL_CSS_REGEX.lastIndex = 0
    while ((match = VIRTUAL_CSS_REGEX.exec(bundle)) !== null) {
      const decoded = decodeVirtualCssSource(match[0])
      if (!decoded) continue
      if (seen.has(decoded.serializedSource)) continue
      seen.add(decoded.serializedSource)
      cssByFile.set(decoded.filePath, decoded.css)
    }
  }
  const mergedCss = [...cssByFile.values()].join('\n')
  return { css: mergedCss, cssByFile }
}
/**
 * Inject the CSS at the end of the document head. For HTML fragments without a head, append the style at the end of the document.
 * Escape a closing style tag in CSS data so the HTML parser keeps the remaining text inside the style element.
 * Passing a Response preserves its status, headers, and streaming body. A string or BunFile becomes an HTML response.
 *
 * @param html The rendered page or a response with an unread body.
 * @param css The stylesheet for this page. Relative URLs resolve from the HTML document after injection.
 * @returns A response whose body streams through the rewriter as the caller reads it.
 *
 * @example
 * const { css } = await extractRouteCss(build, './src/account.ts')
 * return injectCriticalCss(renderAccount(), css)
 */
export function injectCriticalCss(html: Bun.BunFile | Response | string, css: string): Response {
  const safeCss = css.replaceAll(/<\/(style)/gi, '<\\/$1')
  let headFound = false
  const rewriter = new HTMLRewriter()
    .on('head', {
      element(el) {
        headFound = true
        el.append(`<style data-vanilla-extract>${safeCss}</style>`, { html: true })
      },
    })
    .onDocument({
      end(end) {
        if (!headFound) {
          end.append(`<style data-vanilla-extract>${safeCss}</style>`, { html: true })
        }
      },
    })
  return rewriter.transform(
    html instanceof Response
      ? html
      : new Response(html, {
          headers: { 'Content-Type': 'text/html' },
        }),
  )
}
function decodeVirtualCssSource(
  fullMatch: string,
): null | { css: string; filePath: string; serializedSource: string } {
  const sourceMatch = /source=([^&"'\s)]+)/.exec(fullMatch)
  if (!sourceMatch) return null
  const rawSource = sourceMatch[1]
  if (!rawSource) return null
  const serializedSource = decodeURIComponent(rawSource)
  if (!serializedSource) return null
  const css = deserializeCss(serializedSource)
  const fileMatch = /file=([^&"'\s)]+)/.exec(fullMatch)
  const fileKey = fileMatch?.[1]
  const filePath = fileKey ? decodeURIComponent(fileKey) : fullMatch
  return { css, filePath, serializedSource }
}

/**
 * Follow the entry's static chunk imports in dependency order and read each associated CSS artifact once.
 * A lazy import belongs to a later navigation, so it does not contribute to the initial response.
 * A valid entry without CSS returns an empty result. Missing metadata or an ambiguous artifact is an error.
 *
 * @param build The result of a successful `Bun.build({ metafile: true, ... })` with separate JS and CSS outputs.
 * @param entrypoint Original input path, resolved from the build's working directory.
 * @returns The stylesheet text and the contributing artifacts in static dependency order.
 * @throws If metadata is missing, the input is unknown, or a CSS path cannot be matched to a single output.
 */
export async function extractRouteCss(build: BuildOutput, entrypoint: string): Promise<CriticalCssResult> {
  if (!build.success || !build.metafile)
    throw new Error('Route CSS requires a successful build with metafile enabled')
  const outputs = new Map(Object.entries(build.metafile.outputs).map(([key, value]) => [resolve(key), value]))
  // Bun reports relative metafile paths even when it writes absolute artifacts to outdir.
  const files = build.outputs.filter((file) => file.path.endsWith('.css'))
  const cssByFile = new Map<string, string>()
  const visited = new Set<string>()
  async function visit(key: string) {
    const path = resolve(key)
    if (visited.has(path)) return
    visited.add(path)
    const meta = outputs.get(path)
    if (!meta) return
    for (const dependency of meta.imports) {
      if (dependency.kind === 'import-statement') await visit(dependency.path)
    }
    const css = meta.cssBundle
    if (css && !cssByFile.has(css)) {
      const candidates = files.filter(
        (file) =>
          resolve(file.path) === resolve(css) ||
          (!isAbsolute(css) && normalize(file.path).endsWith(sep + normalize(css))),
      )
      const [artifact] = candidates
      if (!artifact || candidates.length !== 1) throw new Error(`Expected one CSS artifact for ${css}`)
      cssByFile.set(css, await artifact.text())
    }
  }
  const entry = [...outputs].find(
    ([path, meta]) =>
      meta.entryPoint && resolve(meta.entryPoint) === resolve(entrypoint) && !path.endsWith('.css'),
  )
  if (!entry) throw new Error(`Unknown entry point ${entrypoint}`)
  await visit(entry[0])
  return { cssByFile, css: [...cssByFile.values()].join('\n') }
}
