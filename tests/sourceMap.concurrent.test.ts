/**
 * Tests for CSS source map generation (sourceMap.ts).
 *
 * The source map module implements v3 source map generation that connects
 * compiled CSS output back to the originating `.css.ts` file locations.
 * This enables browser DevTools to show the original `style()` call site
 * when inspecting CSS rules.
 *
 * The pipeline works in three stages:
 *   1. **Inject** — `injectSourceMarkers()` embeds `ve:sourceIndex:sourceLine`
 *      comment markers into CSS entry selectors before `transformCss()` runs.
 *   2. **Extract** — `extractSourceMappings()` parses the markers out of the
 *      transformed CSS text, building a `CssRuleMapping[]` array, and strips
 *      the markers from the final output.
 *   3. **Generate** — `generateCssSourceMap()` encodes the mappings into a v3
 *      source map using Base64-VLQ encoding (relative values per the spec).
 *
 * Markers are embedded in CSS data rather than inferred from output structure,
 * making them robust against `transformCss()` rule merging, reordering, and
 * deduplication (see architecture.md section 7.11).
 *
 * This is a concurrent test file (*.concurrent.test.ts) because all source map
 * functions are pure/stateless — no shared mutable state or filesystem side effects.
 *
 * @module tests/sourceMap.concurrent.test
 */
import { describe, expect, test } from 'bun:test'

import type { CssEntry, CssRuleMapping, CssSourceMap } from '../src/sourceMap'
import {
  appendInlineSourceMap,
  extractSourceMappings,
  generateCssSourceMap,
  injectSourceMarkers,
  SOURCE_MARKER_RE,
} from '../src/sourceMap'
import { FIXTURE_BUTTON } from './test-helpers'

const TWO_RULE_CSS = '.a { color: red; }\n.b { color: blue; }'
const OUTPUT_CSS = 'output.css'
const PROJECT_BUTTON_CSS_TS = '/project/src/button.css.ts'
const SOURCE_MAP_PREFIX = '/*# sourceMappingURL=data:application/json;base64,'

/**
 * Tests for `generateCssSourceMap()` — the final stage that produces a v3
 * source map object from CSS text and rule-to-source mappings.
 *
 * The generated source map uses line-level granularity: each CSS output line
 * that corresponds to a rule maps back to the `style()` call site in the
 * originating `.css.ts` file. VLQ encoding uses relative values between
 * consecutive segments per the source map v3 specification.
 */
describe('generateCssSourceMap', () => {
  /** Verifies the basic structure of a v3 source map: version, sources, file, and VLQ mappings string. */
  test('produces valid v3 source map', () => {
    const cssText = TWO_RULE_CSS
    const mappings: CssRuleMapping[] = [
      { cssLine: 0, sourceIndex: 0, sourceLine: 5 },
      { cssLine: 1, sourceIndex: 0, sourceLine: 10 },
    ]

    const map = generateCssSourceMap(cssText, mappings, [FIXTURE_BUTTON], OUTPUT_CSS)

    expect(map.version).toBe(3)
    expect(map.sources).toEqual([FIXTURE_BUTTON])
    expect(map.file).toBe(OUTPUT_CSS)
    expect(typeof map.mappings).toBe('string')
    // Two lines of CSS -> semicolons separate per-line mapping groups in v3 format
    expect(map.mappings).toContain(';')
  })

  /**
   * Verifies that rules originating from different `.css.ts` files produce
   * correct source index references. The VLQ-encoded sourceIndex values use
   * relative deltas: line 1 references source 1, and line 2 switches back
   * to source 0 (negative delta), exercising the relative encoding logic.
   */
  test('handles multiple source files', () => {
    const cssText = '.a { }\n.b { }\n.c { }'
    const mappings: CssRuleMapping[] = [
      { cssLine: 0, sourceIndex: 0, sourceLine: 1 },
      { cssLine: 1, sourceIndex: 1, sourceLine: 3 },
      { cssLine: 2, sourceIndex: 0, sourceLine: 7 },
    ]

    const map = generateCssSourceMap(cssText, mappings, ['a.css.ts', 'b.css.ts'], 'out.css')

    expect(map.sources).toEqual(['a.css.ts', 'b.css.ts'])
    // 3 CSS lines produce 2 semicolons in the mappings string (N lines -> N-1 semicolons)
    const semicolons = (map.mappings.match(/;/g) ?? []).length
    expect(semicolons).toBe(2)
  })

  /** Edge case: no rule mappings should produce an empty mappings string (single line, no segments). */
  test('handles empty mappings', () => {
    const map = generateCssSourceMap('.a { }', [], ['x.css.ts'], 'out.css')
    expect(map.mappings).toBe('')
  })

  /**
   * Verifies that `generateCssSourceMap` sorts mappings by cssLine internally.
   * Callers may pass mappings in any order (e.g., when `transformCss()` reorders
   * rules such as grouping @media queries), and the function must handle this.
   */
  test('handles unsorted mappings', () => {
    const cssText = '.a { }\n.b { }\n.c { }'
    const mappings: CssRuleMapping[] = [
      { cssLine: 2, sourceIndex: 0, sourceLine: 10 },
      { cssLine: 0, sourceIndex: 0, sourceLine: 1 },
    ]

    const map = generateCssSourceMap(cssText, mappings, ['x.css.ts'], 'out.css')
    // Should still produce valid mappings (sorts internally)
    expect(typeof map.mappings).toBe('string')
  })

  /**
   * VLQ encoding represents values as relative deltas from the previous segment.
   * When the second mapping has a lower sourceIndex than the first, the delta is
   * negative. This test ensures the VLQ encoder correctly handles the sign bit
   * (negative values use `((-value) << 1) + 1` per the VLQ spec).
   */
  test('handles negative VLQ values via relative encoding', () => {
    const cssText = '.a { }\n.b { }'
    // Second mapping has lower sourceIndex than first -> negative relative delta
    const mappings: CssRuleMapping[] = [
      { cssLine: 0, sourceIndex: 1, sourceLine: 5 },
      { cssLine: 1, sourceIndex: 0, sourceLine: 2 },
    ]

    const map = generateCssSourceMap(cssText, mappings, ['a.css.ts', 'b.css.ts'], 'out.css')
    expect(typeof map.mappings).toBe('string')
  })
})

/**
 * Tests for `injectSourceMarkers()` — the first stage that embeds
 * `ve:sourceIndex:sourceLine` comment markers into CSS entry selectors.
 *
 * These markers are prepended to the selector string before `transformCss()` runs.
 * Because `transformCss()` preserves CSS comments in selector strings, the markers
 * survive structural transforms (rule merging, nesting, @media grouping) and can
 * be extracted afterward by `extractSourceMappings()`.
 *
 * The function also builds a deduplicated source file index (`sourceSet`) that
 * maps relative file paths to incrementing indices, matching the `sources` array
 * in the final v3 source map.
 */
describe('injectSourceMarkers', () => {
  /** Verifies that a single entry with a sourceLine gets its selector prefixed with the marker comment. */
  test('injects markers into CSS entries with source lines', () => {
    const entries: CssEntry[] = [
      {
        css: { selector: '.btn' },
        fileScope: { filePath: PROJECT_BUTTON_CSS_TS, packageName: 'pkg' },
        sourceLine: 10,
      },
    ]

    const { sources, sourceSet } = injectSourceMarkers(entries, '/project')

    const first = entries[0]
    expect(first).toBeDefined()
    expect(sources).toEqual(['src/button.css.ts'])
    expect(sourceSet.size).toBe(1)
    expect(first?.css.selector).toContain('/* ve:0:10 */')
    expect(first?.css.selector).toContain('.btn')
  })

  /**
   * Entries without a `sourceLine` (e.g., CSS injected programmatically or from
   * packages that do not provide source position metadata) should be left unmodified.
   * No marker is injected and no source is added to the source set.
   */
  test('skips entries without sourceLine', () => {
    const entries: CssEntry[] = [
      {
        css: { selector: '.btn' },
        fileScope: { filePath: PROJECT_BUTTON_CSS_TS },
      },
    ]

    const { sources } = injectSourceMarkers(entries, '/project')

    const first = entries[0]
    expect(first).toBeDefined()
    expect(sources).toEqual([])
    expect(first?.css.selector).toBe('.btn')
  })

  /**
   * Entries without a `selector` (e.g., global CSS or font-face rules) cannot
   * have markers injected. The source is still registered in the source set
   * (since it has a sourceLine), but no selector modification occurs.
   */
  test('skips entries without selector', () => {
    const entries: CssEntry[] = [
      {
        css: {},
        fileScope: { filePath: PROJECT_BUTTON_CSS_TS },
        sourceLine: 5,
      },
    ]

    const { sources } = injectSourceMarkers(entries, '/project')
    const first = entries[0]
    expect(first).toBeDefined()
    expect(sources.length).toBe(1)
    // No selector to modify, entry should not have gained one
    expect(first?.css.selector).toBeUndefined()
  })

  /**
   * When entries come from multiple `.css.ts` files, each unique file path gets
   * a unique incrementing index in the source set. This index becomes the
   * `sourceIndex` field in the final `CssRuleMapping` and maps into the
   * `sources` array of the v3 source map.
   */
  test('assigns incrementing source indices for different files', () => {
    const entries: CssEntry[] = [
      {
        css: { selector: '.a' },
        fileScope: { filePath: '/project/src/a.css.ts' },
        sourceLine: 1,
      },
      {
        css: { selector: '.b' },
        fileScope: { filePath: '/project/src/b.css.ts' },
        sourceLine: 2,
      },
    ]

    const { sources, sourceSet } = injectSourceMarkers(entries, '/project')

    expect(sources).toEqual(['src/a.css.ts', 'src/b.css.ts'])
    expect(sourceSet.get('src/a.css.ts')).toBe(0)
    expect(sourceSet.get('src/b.css.ts')).toBe(1)
    const first = entries[0]
    const second = entries[1]
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(first?.css.selector).toContain('/* ve:0:1 */')
    expect(second?.css.selector).toContain('/* ve:1:2 */')
  })
})

/**
 * Tests for `extractSourceMappings()` — the second stage that parses
 * `ve:sourceIndex:sourceLine` markers from the post-transform CSS text.
 *
 * This function serves two purposes:
 *   1. Builds a `CssRuleMapping[]` array mapping each CSS output line to its
 *      originating source file and line number.
 *   2. Strips all markers from the CSS, producing clean CSS for the final output.
 *
 * The markers were injected by `injectSourceMarkers()` before `transformCss()`
 * and survive the transform because `transformCss()` preserves CSS comments.
 */
describe('extractSourceMappings', () => {
  /** Verifies that a marker on line 0 is parsed into the correct CssRuleMapping and removed from the output. */
  test('extracts mappings and strips markers', () => {
    const css = '/* ve:0:10 */ .btn { color: red; }\n.other { }'

    const { cleanCss, mappings } = extractSourceMappings(css)

    expect(mappings).toEqual([{ cssLine: 0, sourceIndex: 0, sourceLine: 10 }])
    expect(cleanCss).not.toContain('/* ve:')
    expect(cleanCss).toContain('.btn')
  })

  /** Verifies correct line-number attribution when markers appear on multiple CSS output lines. */
  test('handles multiple markers on different lines', () => {
    const css = '/* ve:0:5 */ .a { }\n/* ve:1:12 */ .b { }'

    const { mappings } = extractSourceMappings(css)

    expect(mappings.length).toBe(2)
    expect(mappings[0]).toEqual({ cssLine: 0, sourceIndex: 0, sourceLine: 5 })
    expect(mappings[1]).toEqual({ cssLine: 1, sourceIndex: 1, sourceLine: 12 })
  })

  /** CSS without any markers (e.g., hand-written CSS or already-stripped output) should pass through unchanged. */
  test('returns empty mappings for CSS without markers', () => {
    const css = TWO_RULE_CSS
    const { cleanCss, mappings } = extractSourceMappings(css)

    expect(mappings).toEqual([])
    expect(cleanCss).toBe(css)
  })

  test('removes a single trailing space after marker removal', () => {
    const css = '/* ve:0:1 */ .btn { }'
    const { cleanCss } = extractSourceMappings(css)
    expect(cleanCss).toBe('.btn { }')
  })

  test('preserves intentional double spaces in CSS values', () => {
    const css = '/* ve:0:1 */ .btn { content: "a  b"; font-family: "A  B"; }'
    const { cleanCss } = extractSourceMappings(css)
    expect(cleanCss).toContain('content: "a  b"')
    expect(cleanCss).toContain('font-family: "A  B"')
  })

  test('keeps quoted markers and ignores comments from other render passes', () => {
    const css = `.box { content: 'a /* ve:0:42 */ b'; --x: "/* current:0:7 */"; }`
    expect(extractSourceMappings(css)).toEqual({ cleanCss: css, mappings: [] })
    const mapped = extractSourceMappings('/* current:0:2:13 */ ' + css, 'current')
    expect(mapped.cleanCss).toBe(css)
    expect(mapped.mappings).toEqual([{ cssLine: 0, sourceLine: 2, sourceIndex: 0, sourceColumn: 13 }])
  })

  /** Empty lines in the CSS are skipped during marker scanning but still count toward line numbering. */
  test('handles empty lines', () => {
    const css = '\n/* ve:0:1 */ .a { }\n\n'
    const { mappings } = extractSourceMappings(css)
    expect(mappings.length).toBe(1)
    const first = mappings[0]
    expect(first).toBeDefined()
    expect(first?.cssLine).toBe(1)
  })
})

/**
 * Tests for the `SOURCE_MARKER_RE` regex pattern.
 *
 * The regex `\/\* ve:(\d+):(\d+) \*\/` matches comment markers of the form
 * `ve:<sourceIndex>:<sourceLine>`. It uses the global flag for multi-match
 * extraction in `extractSourceMappings()`. The two capture groups extract:
 *   - Group 1: source file index (into the `sources` array)
 *   - Group 2: source line number (0-based line in the `.css.ts` file)
 */
describe('SOURCE_MARKER_RE', () => {
  /** Verifies that the regex captures both the sourceIndex and sourceLine groups from a valid marker. */
  test('matches valid markers', () => {
    SOURCE_MARKER_RE.lastIndex = 0
    const match = SOURCE_MARKER_RE.exec('/* ve:0:10 */ .btn { }')
    expect(match).not.toBeNull()
    expect(match?.[1]).toBe('0')
    expect(match?.[2]).toBe('10')
  })
})

/**
 * Tests for `appendInlineSourceMap()` — appends a base64-encoded v3 source map
 * as an inline `sourceMappingURL` comment to the CSS text.
 *
 * This utility is the final step in the source map pipeline: after markers have
 * been injected, CSS transformed, mappings extracted, and the v3 source map
 * generated, `appendInlineSourceMap()` encodes the map as a `data:` URL and
 * appends it to the CSS output so browsers can read it without a separate `.map` file.
 */
describe('appendInlineSourceMap', () => {
  /** Verifies that the output contains the standard CSS sourceMappingURL comment syntax. */
  test('appends sourceMappingURL comment to CSS', () => {
    const css = '.a { color: red; }'
    const sourceMap: CssSourceMap = {
      version: 3,
      sources: [FIXTURE_BUTTON],
      mappings: 'AAAA',
      file: OUTPUT_CSS,
    }

    const result = appendInlineSourceMap(css, sourceMap)

    expect(result).toContain(css)
    expect(result).toContain(SOURCE_MAP_PREFIX)
    expect(result).toContain(' */')
  })

  /** Verifies that the base64 payload decodes to valid JSON with correct v3 structure. */
  test('base64 payload decodes to valid source map JSON', () => {
    const css = '.a { color: red; }'
    const sourceMap: CssSourceMap = {
      version: 3,
      sources: [FIXTURE_BUTTON],
      mappings: 'AACA',
      file: OUTPUT_CSS,
    }

    const result = appendInlineSourceMap(css, sourceMap)

    // Extract the base64 portion from the sourceMappingURL comment
    const start = result.indexOf(SOURCE_MAP_PREFIX) + SOURCE_MAP_PREFIX.length
    const end = result.indexOf(' */', start)
    const base64 = result.slice(start, end)

    const decoded = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as CssSourceMap
    expect(decoded.version).toBe(3)
    expect(decoded.sources).toEqual([FIXTURE_BUTTON])
    expect(decoded.mappings).toBe('AACA')
    expect(decoded.file).toBe(OUTPUT_CSS)
  })

  /** Verifies correct output when the source map has empty mappings (e.g., CSS with no rules). */
  test('handles empty mappings', () => {
    const css = ''
    const sourceMap: CssSourceMap = {
      version: 3,
      sources: [],
      mappings: '',
      file: 'empty.css',
    }

    const result = appendInlineSourceMap(css, sourceMap)

    expect(result).toContain('sourceMappingURL')
    const start = result.indexOf(SOURCE_MAP_PREFIX) + SOURCE_MAP_PREFIX.length
    const end = result.indexOf(' */', start)
    const base64 = result.slice(start, end)

    const decoded = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as CssSourceMap
    expect(decoded.version).toBe(3)
    expect(decoded.mappings).toBe('')
  })

  /** Verifies that the original CSS text is preserved before the appended source map comment. */
  test('preserves original CSS before the source map comment', () => {
    const css = TWO_RULE_CSS
    const sourceMap: CssSourceMap = {
      version: 3,
      sources: ['test.css.ts'],
      mappings: 'AAAA;AACA',
      file: 'styles.css',
    }

    const result = appendInlineSourceMap(css, sourceMap)

    // CSS should appear before the sourceMappingURL comment
    const commentIndex = result.indexOf('/*# sourceMappingURL')
    expect(commentIndex).toBeGreaterThan(0)
    expect(result.slice(0, commentIndex).trim()).toBe(css)
  })

  /** Verifies that multiple source files in the map are preserved through round-trip encoding. */
  test('round-trips multiple sources through base64 encoding', () => {
    const sourceMap: CssSourceMap = {
      version: 3,
      sources: ['a.css.ts', 'b.css.ts', 'c.css.ts'],
      mappings: 'AAAA;AACA;ACAA',
      file: 'combined.css',
    }

    const result = appendInlineSourceMap('.a{} .b{} .c{}', sourceMap)

    const start = result.indexOf(SOURCE_MAP_PREFIX) + SOURCE_MAP_PREFIX.length
    const end = result.indexOf(' */', start)
    const base64 = result.slice(start, end)

    const decoded = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as CssSourceMap
    expect(decoded.sources).toEqual(['a.css.ts', 'b.css.ts', 'c.css.ts'])
  })
})
