/**
 * Carry call-site locations through vanilla-extract's CSS transform.
 *
 * A single call can create several rules, and the transform can merge, nest, or reorder them. The evaluator records a source line against the actual rule object.
 * For mapped output, copy the rules and prefix each eligible selector with a temporary comment. The comment travels with the selector as vanilla-extract rewrites it.
 * After rendering, remove those comments and translate their positions into zero-based mappings for the generated CSS.
 *
 * Each stylesheet retains its originating path. {@link stylesheetText} can therefore emit a per-scope map for Bun's CSS loader or one combined map for a runtime store.
 * Rules without a tracked call or selector have no synthesized declaration location. A final bundle also depends on Bun's support for consuming input source maps.
 *
 * @module sourceMap
 */

import { relative, resolve } from 'node:path'

import { removeAdapter, setAdapter } from '@vanilla-extract/css/adapter'
import { transformCss } from '@vanilla-extract/css/transformCss'

import type { CSS, CSSCollector } from './adapter'
import { createCSSAdapter, parseFileScope } from './adapter'
import { normalizePath } from './fileScope'
const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** Map one generated line to a declaration. All indices and line numbers start at zero. */
export interface CssRuleMapping {
  cssColumn?: number
  sourceColumn?: number
  cssLine: number
  sourceIndex: number
  sourceLine: number
}
/** Version 3 source map with paths relative to the configured root. */
export interface CssSourceMap {
  file: string
  mappings: string
  sources: string[]
  sourcesContent?: (null | string)[]
  version: 3
}
/**
 * Sort by generated line and encode source positions as signed deltas from the previous segment.
 * Semicolons preserve generated lines without mappings. Segments on the same line use commas.
 * Generated columns reset on each line. Original columns carry across lines.
 *
 * @param cssText Rendered CSS after removal of the temporary comments.
 * @param ruleMappings Locations in that CSS and the corresponding original rules.
 * @param sources Ordered list of files referenced by the source indices.
 * @param outputFile The name of the generated stylesheet.
 */
export function generateCssSourceMap(
  cssText: string,
  ruleMappings: CssRuleMapping[],
  sources: string[],
  outputFile: string,
): CssSourceMap {
  const cssLineCount = cssText.split('\n').length
  const sorted = [...ruleMappings].sort(
    (a, b) => a.cssLine - b.cssLine || (a.cssColumn ?? 0) - (b.cssColumn ?? 0),
  )
  let previousColumn = 0
  let prevSourceIndex = 0
  let prevSourceLine = 0
  let mappingIdx = 0
  const lineStrings: string[] = []
  for (let line = 0; line < cssLineCount; line++) {
    const segments: string[] = []
    let generated = 0
    while (mappingIdx < sorted.length) {
      const m = sorted[mappingIdx]
      if (m?.cssLine !== line) break
      segments.push(
        encodeSegment(
          (m.cssColumn ?? 0) - generated,
          m.sourceIndex - prevSourceIndex,
          m.sourceLine - prevSourceLine,
          (m.sourceColumn ?? 0) - previousColumn,
        ),
      )
      generated = m.cssColumn ?? 0
      previousColumn = m.sourceColumn ?? 0
      prevSourceIndex = m.sourceIndex
      prevSourceLine = m.sourceLine
      mappingIdx++
    }
    lineStrings.push(segments.join(','))
  }
  return {
    version: 3,
    sources,
    mappings: lineStrings.join(';'),
    file: outputFile,
  }
}
function encodeSegment(
  outputCol: number,
  sourceIndex: number,
  sourceLine: number,
  sourceCol: number,
): string {
  return encodeVLQ(outputCol) + encodeVLQ(sourceIndex) + encodeVLQ(sourceLine) + encodeVLQ(sourceCol)
}
/** Store the sign in the low bit, then write five payload bits per Base64 digit. Bit 5 marks a continuation. */
function encodeVLQ(value: number): string {
  let vlq = value < 0 ? (-value << 1) + 1 : value << 1
  let encoded = ''
  do {
    let digit = vlq & 0x1f
    vlq >>>= 5
    if (vlq > 0) digit |= 0x20
    encoded += VLQ_CHARS[digit] ?? ''
  } while (vlq > 0)
  return encoded
}
/** The two decimal fields identify the input file and the declaration line. */
export const SOURCE_MARKER_RE = /\/\* ve:(\d+):(\d+) \*\//g
/** A selector-bearing rule can receive a location marker. Some declarations, such as font faces, have no selector. */
export interface CssEntry {
  css: Record<string, unknown> & { selector?: string }
  fileScope: { filePath: string; packageName?: string }
  sourceLine?: number
  sourceColumn?: number
}
/** Embed a map as a CSS comment. The base64 payload keeps the sheet self-contained during virtual loading. */
export function appendInlineSourceMap(css: string, sourceMap: CssSourceMap): string {
  const json = JSON.stringify(sourceMap)
  const base64 = Buffer.from(json).toString('base64')
  return `${css}\n/*# sourceMappingURL=data:application/json;base64,${base64} */`
}
/**
 * Collect every marker on each line, including multiple markers after rule merging.
 * Remove only the marker and its separator. Whitespace inside CSS values can be significant.
 */
export function extractSourceMappings(
  cssText: string,
  prefix = 've',
): {
  cleanCss: string
  mappings: CssRuleMapping[]
} {
  const mappings: CssRuleMapping[] = []
  let cleanCss = ''
  let cursor = 0
  let line = 0
  let column = 0
  // Consume strings, escapes, and whole comments before considering a marker.
  const tokens = /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\//g
  for (const token of cssText.matchAll(tokens)) {
    const match = /^\/\* (\w+):(\d+):(\d+)(?::(\d+))? \*\/$/.exec(token[0])
    if (!match || match[1] !== prefix) continue
    const preceding = cssText.slice(cursor, token.index)
    cleanCss += preceding
    const parts = preceding.split('\n')
    line += parts.length - 1
    column = parts.length === 1 ? column + preceding.length : (parts.at(-1)?.length ?? 0)
    mappings.push({
      cssLine: line,
      sourceIndex: Number(match[2]),
      sourceLine: Number(match[3]),
      ...(column && { cssColumn: column }),
      ...(match[4] !== undefined && { sourceColumn: Number(match[4]) }),
    })
    cursor = token.index + token[0].length
    if (cssText[cursor] === ' ') cursor++
  }
  cleanCss += cssText.slice(cursor)
  return { cleanCss, mappings }
}
/**
 * Allocate one source index per path and prefix eligible selectors in place.
 * Pass copies here so later renders and export serialization can still use the original rules.
 */
export function injectSourceMarkers(
  cssEntries: CssEntry[],
  rootPath: string,
  prefix = 've',
): { sources: string[]; sourceSet: Map<string, number> } {
  const sourceSet = new Map<string, number>()
  for (const entry of cssEntries) {
    if (entry.sourceLine == null) continue
    const relPath = normalizePath(relative(rootPath, resolve(rootPath, entry.fileScope.filePath)))
    if (!sourceSet.has(relPath)) {
      sourceSet.set(relPath, sourceSet.size)
    }
    const sourceIndex = sourceSet.get(relPath)
    if (sourceIndex == null) continue
    const marker = `/* ${prefix}:${sourceIndex}:${entry.sourceLine}${entry.sourceColumn === undefined ? '' : ':' + String(entry.sourceColumn)} */`
    if (entry.css.selector) {
      entry.css.selector = `${marker} ${entry.css.selector}`
    }
  }
  return { sources: [...sourceSet.keys()], sourceSet }
}

/** One rendered file scope. Its mappings refer to the sheet's own text before concatenation. */
export interface StyleSheet {
  source?: string
  file: string
  css: string
  mappings: CssRuleMapping[]
  /** Half-open offsets of complete, location-independent global rules in the rendered text. */
  globalRules?: [number, number][]
}

/**
 * Use the boundaries returned by vanilla-extract. Splitting CSS at a closing brace can break strings and nested rules.
 * Only share unconditional global selectors. Keep functions, strings, and escapes with the file that resolves their URLs.
 */
function globalRuleRanges(rules: CSS[], parts: string[]) {
  const selectors = new Set(rules.flatMap((rule) => (rule.type === 'global' ? [rule.selector] : [])))
  const ranges: [number, number][] = []
  let start = 0
  for (const part of parts) {
    const end = start + part.length
    const brace = part.indexOf(' {')
    if (brace > 0 && !part.startsWith('@') && selectors.has(part.slice(0, brace)) && !/[(\\'"]/.test(part))
      ranges.push([start, end])
    start = end + 1
  }
  return ranges
}

/** Group the rules before rendering so a shared dependency has the same identity in every entry. */
export function renderStyles(
  collector: CSSCollector,
  rootPath: string,
  sourcemap = false,
  shareGlobals = false,
  contents?: Record<string, string>,
): StyleSheet[] {
  const sheets: StyleSheet[] = []
  const localClassNames = [...collector.localClassNames]
  // transformCss reports composition usage through the active adapter.
  setAdapter(createCSSAdapter(collector))
  try {
    for (const [key, rules] of collector.cssByFileScope) {
      const fileScope = parseFileScope(key)
      const file = normalizePath(relative(rootPath, resolve(rootPath, fileScope.filePath)))
      const cssObjs = sourcemap ? rules.map((rule) => ({ ...rule })) : rules
      const prefix = sourcemap ? 've' + crypto.randomUUID().replaceAll('-', '') : ''
      if (sourcemap) {
        const entries = cssObjs.map((css, i) => {
          const rule = rules[i]
          const sourceLine = rule && collector.sourceLines.get(rule)
          const sourceColumn = rule && collector.sourceColumns.get(rule)
          return {
            css,
            fileScope,
            ...(sourceLine !== undefined && { sourceLine }),
            ...(sourceColumn !== undefined && { sourceColumn }),
          }
        })
        injectSourceMarkers(entries, rootPath, prefix)
      }
      const parts = transformCss({
        localClassNames,
        composedClassLists: collector.composedClassLists,
        cssObjs,
      })
      const text = parts.join('\n')
      const { cleanCss: css, mappings } = sourcemap
        ? extractSourceMappings(text, prefix)
        : { cleanCss: text, mappings: [] }
      if (css) {
        const sheet: StyleSheet = { file, css, mappings }
        const source = contents?.[resolve(rootPath, file)]
        if (source !== undefined) sheet.source = source
        if (shareGlobals && !sourcemap) sheet.globalRules = globalRuleRanges(rules, parts)
        sheets.push(sheet)
      }
    }
  } finally {
    removeAdapter()
  }
  return sheets
}

/** Compose line offsets once for the requested set of sheets. */
export function stylesheetText(sheets: StyleSheet[], sourcemap = false) {
  const css = sheets.map((sheet) => sheet.css).join('\n')
  if (!css || !sourcemap) return css
  let offset = 0
  const mappings: CssRuleMapping[] = []
  const sources = sheets.map((sheet, sourceIndex) => {
    for (const mapping of sheet.mappings)
      mappings.push({ ...mapping, sourceIndex, cssLine: offset + mapping.cssLine })
    offset += sheet.css.split('\n').length
    return sheet.file
  })
  const map = generateCssSourceMap(css, mappings, sources, 'styles.css')
  if (sheets.some((sheet) => sheet.source !== undefined))
    map.sourcesContent = sheets.map((sheet) => sheet.source ?? null)
  return appendInlineSourceMap(css, map)
}
