/**
 * Tests for SSR critical CSS extraction and HTML injection (criticalCss module).
 *
 * This is a concurrent test file (*.concurrent.test.ts) because `extractCriticalCss` and
 * `injectCriticalCss` are pure/stateless functions with no shared mutable state, making
 * them safe for parallel execution.
 *
 * The tests cover two key SSR utilities:
 *
 * **extractCriticalCss**: Scans JS bundle text for `vanilla-extract:virtual.css?source=...`
 * import specifiers, decodes the CSS via `deserializeCss` (base64url + optional zstd),
 * deduplicates identical CSS by serialized source string, and returns merged CSS along
 * with a per-file map. Tests verify single/multi-chunk extraction, deduplication, multi-bundle
 * scanning, and graceful handling of bundles without virtual CSS imports.
 *
 * **injectCriticalCss**: Uses Bun's HTMLRewriter to inject `<style data-vanilla-extract>`
 * into `<head>` (streaming, no full buffering), with an `onDocument` fallback for headless
 * HTML fragments. Tests are organized by input type (string, Response, BunFile) and cover:
 * - Primary `<head>` injection path
 * - `onDocument` fallback when no `<head>` exists (headless HTML fragments)
 * - Preservation of existing `<head>` content (non-destructive append)
 * - Empty `<head>` edge case
 * - Deeply nested HTML structures
 * - Streaming verification (`Response.body` is a `ReadableStream` for all input types)
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { extractCriticalCss, injectCriticalCss } from '../src/criticalCss'
import { serializeCss } from '../src/serialize'
import { FIXTURE_BUTTON } from './test-helpers'

const BUTTON_CSS = '.button { color: red; }'
const STYLE_TAG = '<style data-vanilla-extract>'

/**
 * Creates a synthetic virtual CSS import statement matching the format produced by
 * the production compilation pipeline's moduleSerializer. The import specifier encodes
 * the CSS via `serializeCss` (base64url, optionally zstd-compressed) and includes an
 * encoded file path for per-file keying. This mirrors the actual import specifiers
 * that appear in bundled JS output after `Bun.build` processes `.css.ts` files.
 *
 * @param css - Raw CSS string to encode into the import specifier
 * @param filePath - Source `.css.ts` file path to include as the `file=` query parameter
 * @returns A complete `import "vanilla-extract:virtual.css?source=...&file=...";` statement
 */
function makeVirtualImport(css: string, filePath: string): string {
  const serialized = serializeCss(css)
  const encodedSource = encodeURIComponent(serialized)
  const encodedFile = encodeURIComponent(filePath)
  return `import "vanilla-extract:virtual.css?source=${encodedSource}&file=${encodedFile}";`
}

describe('extractCriticalCss', () => {
  // Basic round-trip: encode CSS into a virtual import specifier, then extract it back.
  // Validates that serializeCss -> deserializeCss is lossless through the extraction pipeline.
  test('extracts CSS from a bundle string', () => {
    const css = BUTTON_CSS
    const bundle = makeVirtualImport(css, FIXTURE_BUTTON)

    const result = extractCriticalCss({ bundles: [bundle] })

    expect(result.css).toBe(css)
    expect(result.cssByFile.get(FIXTURE_BUTTON)).toBe(css)
  })

  test('handles encoded compressed sources', () => {
    const css = '.btn { color: red; }\n'.repeat(200)
    const bundle = makeVirtualImport(css, 'large.css.ts')

    const result = extractCriticalCss({ bundles: [bundle] })

    expect(result.css).toBe(css)
    expect(result.cssByFile.get('large.css.ts')).toBe(css)
  })

  // Verifies that multiple virtual CSS imports within a single bundle string are all
  // discovered by the global regex iteration. Each import corresponds to a different
  // .css.ts file's compiled output. The merged CSS should contain both chunks.
  test('extracts multiple CSS chunks from one bundle', () => {
    const css1 = BUTTON_CSS
    const css2 = '.card { padding: 8px; }'
    const bundle = [makeVirtualImport(css1, FIXTURE_BUTTON), makeVirtualImport(css2, 'card.css.ts')].join(
      '\n',
    )

    const result = extractCriticalCss({ bundles: [bundle] })

    expect(result.cssByFile.size).toBe(2)
    expect(result.cssByFile.get(FIXTURE_BUTTON)).toBe(css1)
    expect(result.cssByFile.get('card.css.ts')).toBe(css2)
    expect(result.css).toContain(css1)
    expect(result.css).toContain(css2)
  })

  // Verifies deduplication: when the same virtual CSS import appears multiple times
  // (e.g., shared styles imported by multiple components that end up in the same bundle),
  // the extractor includes the CSS only once. Deduplication is keyed by the serialized
  // source string — identical CSS produces identical base64url encodings.
  test('deduplicates identical CSS imports', () => {
    const css = '.shared { margin: 0; }'
    const importStr = makeVirtualImport(css, 'shared.css.ts')
    const bundle = `${importStr}\n${importStr}`

    const result = extractCriticalCss({ bundles: [bundle] })

    expect(result.cssByFile.size).toBe(1)
  })

  // Verifies extraction across multiple bundle strings, simulating code-split builds
  // where each route entry point produces a separate JS bundle. The extractor scans
  // all provided bundles and merges their CSS, which is useful for SSR where you want
  // to extract critical CSS for a specific set of route bundles.
  test('works across multiple bundles', () => {
    const css1 = '.home { background: white; }'
    const css2 = '.about { background: gray; }'

    const result = extractCriticalCss({
      bundles: [makeVirtualImport(css1, 'home.css.ts'), makeVirtualImport(css2, 'about.css.ts')],
    })

    expect(result.cssByFile.size).toBe(2)
    expect(result.css).toContain(css1)
    expect(result.css).toContain(css2)
  })

  // Verifies graceful handling of bundles that contain no virtual CSS imports.
  // This covers non-CSS JS modules or bundles where all CSS was tree-shaken away.
  test('returns empty result for bundle without virtual CSS', () => {
    const result = extractCriticalCss({ bundles: ['export const x = 42;'] })

    expect(result.css).toBe('')
    expect(result.cssByFile.size).toBe(0)
  })
})

describe('injectCriticalCss', () => {
  // Track temp files created by BunFile input wrapper for cleanup after all tests.
  const tmpPaths: string[] = []
  afterAll(async () => {
    await Promise.all(
      tmpPaths.map((p) =>
        Bun.file(p)
          .delete()
          .catch(() => null),
      ),
    )
  })

  // Shared HTML fixtures covering the key structural variants:
  // - fullHtml: standard document with populated <head> (primary injection path)
  // - headlessHtml: HTML fragment with no <head> (onDocument fallback path)
  // - richHeadHtml: <head> with existing meta/link elements (non-destructive append)
  // - emptyHeadHtml: <head></head> with no children (edge case: append into empty element)
  // - nestedHtml: deeply nested body structure (verifies HTMLRewriter doesn't corrupt deep DOM)
  const fullHtml = '<!DOCTYPE html><html><head><title>Test</title></head><body></body></html>'
  const headlessHtml = '<div>Hello</div>'
  const richHeadHtml =
    '<html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head><body></body></html>'
  const emptyHeadHtml = '<html><head></head><body><p>Content</p></body></html>'
  const nestedHtml =
    '<html><head><title>Nested</title></head><body><div><section><article><p>Deep</p></article></section></div></body></html>'

  /** Helper to create a unique temp file path for BunFile tests. */
  async function writeTmpBunFile(html: string): Promise<Bun.BunFile> {
    const tmpPath = join(
      tmpdir(),
      `ve-inject-${String(Date.now())}-${Math.random().toString(36).slice(2)}.html`,
    )
    await Bun.write(tmpPath, html)
    tmpPaths.push(tmpPath)
    return Bun.file(tmpPath)
  }

  // The same five injection scenarios are tested across all three input types
  // (string, Response, BunFile). All three go through the same HTMLRewriter
  // pipeline; the input type determines how the HTML is wrapped into a Response
  // internally.
  describe.each([
    {
      label: 'string input',
      wrap: (html: string) => html as Bun.BunFile | Response | string,
    },
    {
      label: 'Response input',
      wrap: (html: string) =>
        new Response(html, { headers: { 'Content-Type': 'text/html' } }) as Bun.BunFile | Response | string,
    },
    {
      label: 'BunFile input',
      wrap: (html: string) => writeTmpBunFile(html) as Promise<Bun.BunFile | Response | string>,
    },
  ])('$label', ({ wrap }) => {
    test('injects <style> into <head>', async () => {
      const css = BUTTON_CSS
      const input = await Promise.resolve(wrap(fullHtml))
      const response = injectCriticalCss(input, css)
      const result = await response.text()

      expect(result).toContain(STYLE_TAG)
      expect(result).toContain(css)
      expect(result).toContain('</head>')
    })

    test('falls back to document end when no <head> exists', async () => {
      const css = '.card { padding: 8px; }'
      const input = await Promise.resolve(wrap(headlessHtml))
      const response = injectCriticalCss(input, css)
      const result = await response.text()

      expect(result).toContain(STYLE_TAG)
      expect(result).toContain(css)
    })

    test('preserves existing <head> content', async () => {
      const css = '.injected { color: blue; }'
      const input = await Promise.resolve(wrap(richHeadHtml))
      const response = injectCriticalCss(input, css)
      const result = await response.text()

      expect(result).toContain('meta charset="utf-8"')
      expect(result).toContain('app.css')
      expect(result).toContain(css)
    })

    test('injects into empty <head>', async () => {
      const css = '.empty { margin: 0; }'
      const input = await Promise.resolve(wrap(emptyHeadHtml))
      const response = injectCriticalCss(input, css)
      const result = await response.text()

      expect(result).toContain(STYLE_TAG)
      expect(result).toContain(css)
      expect(result).toContain('<p>Content</p>')
    })

    test('handles deeply nested HTML structure', async () => {
      const css = '.nested { display: block; }'
      const input = await Promise.resolve(wrap(nestedHtml))
      const response = injectCriticalCss(input, css)
      const result = await response.text()

      expect(result).toContain(STYLE_TAG)
      expect(result).toContain(css)
      expect(result).toContain('<article><p>Deep</p></article>')
    })
  })

  // Verifies that HTMLRewriter operates in streaming mode -- the returned Response
  // has a ReadableStream body rather than a buffered string. This is the core
  // performance benefit of HTMLRewriter over string-based replace().
  describe('streaming behavior', () => {
    test('sends the head before the last body chunk and preserves response headers', async () => {
      const stream = new TransformStream<Uint8Array, Uint8Array>()
      const writer = stream.writable.getWriter()
      const source = new Response(stream.readable, {
        headers: { 'Content-Type': 'text/html', 'X-Route': 'account' },
        status: 202,
      })
      const result = injectCriticalCss(source, BUTTON_CSS)
      expect(result.status).toBe(202)
      expect(result.headers.get('X-Route')).toBe('account')
      const body: ReadableStream<Uint8Array> | null = result.body
      const reader = body?.getReader()
      if (!reader) throw new Error('Missing response body')
      const first = reader.read()
      const written = writer.write(
        new TextEncoder().encode('<html><head></head><body>' + 'abc'.repeat(24000)),
      )
      const chunk = await first
      expect(new TextDecoder().decode(chunk.value)).toContain(BUTTON_CSS)
      await written
      const rest = writer.write(new TextEncoder().encode('end</body></html>')).then(() => writer.close())
      let tail = ''
      for (let next = await reader.read(); !next.done; next = await reader.read())
        tail += new TextDecoder().decode(next.value)
      await rest
      expect(tail.endsWith('end</body></html>')).toBe(true)
    })
    test.each([
      {
        label: 'string',
        makeInput: () => Promise.resolve(fullHtml as Bun.BunFile | Response | string),
      },
      {
        label: 'Response',
        makeInput: () =>
          Promise.resolve(
            new Response(fullHtml, { headers: { 'Content-Type': 'text/html' } }) as
              Bun.BunFile | Response | string,
          ),
      },
      {
        label: 'BunFile',
        makeInput: () => writeTmpBunFile(fullHtml) as Promise<Bun.BunFile | Response | string>,
      },
    ])('returns a Response with a ReadableStream body from $label input', async ({ makeInput }) => {
      const css = '.stream { color: red; }'
      const input = await makeInput()
      const response = injectCriticalCss(input, css)

      expect(response).toBeInstanceOf(Response)
      expect(response.body).toBeInstanceOf(ReadableStream)
    })
  })

  describe('CSS content sanitization', () => {
    test('escapes </style> to prevent style tag breakout', async () => {
      const maliciousCss = '.x { content: "</style><script>alert(1)</script><style>"; }'
      const response = injectCriticalCss(fullHtml, maliciousCss)
      const result = await response.text()

      expect(result).not.toContain('</style><script>')
      expect(result).toContain('<\\/style')
      expect(result).toContain(STYLE_TAG)
    })

    test('escapes </STYLE> case-insensitively', async () => {
      const maliciousCss = '.x { content: "</STYLE><script>alert(1)</script>"; }'
      const response = injectCriticalCss(fullHtml, maliciousCss)
      const result = await response.text()

      expect(result).not.toContain('</STYLE>')
      expect(result).toContain('<\\/STYLE')
    })

    test('escapes </style> in onDocument fallback path', async () => {
      const maliciousCss = '.x { content: "</style><img src=x onerror=alert(1)>"; }'
      const response = injectCriticalCss(headlessHtml, maliciousCss)
      const result = await response.text()

      expect(result).not.toContain('</style><img')
      expect(result).toContain('<\\/style')
    })
  })
})
