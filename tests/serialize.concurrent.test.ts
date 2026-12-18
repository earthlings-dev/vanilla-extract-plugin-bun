/**
 * Tests for the CSS serialization module (`src/serialize.ts`).
 *
 * Validates the `serializeCss` / `deserializeCss` round-trip for both
 * compressed (zstd + base64url) and uncompressed (plain base64url) paths.
 * The compression threshold is 1000 bytes -- CSS below this size is encoded
 * without compression, CSS above it is zstd-compressed before encoding.
 *
 * These tests are stateless and run concurrently (`.concurrent.test.ts`).
 * They verify:
 * - Lossless round-trip for small, large, empty, unicode, and boundary-case CSS
 * - Correct application of the `'#'` compression flag prefix
 * - Compression actually reduces size vs. uncompressed base64url
 * - Output is URL-safe (no `+`, `/`, or `=` characters)
 *
 * @module tests/serialize.concurrent.test
 */
import { describe, expect, test } from 'bun:test'

import { deserializeCss, serializeCss } from '../src/serialize'

describe('serializeCss / deserializeCss', () => {
  // Verifies round-trip losslessness and correct compression flag for CSS
  // at various sizes relative to the 1000-byte compression threshold.
  // Below threshold: plain base64url (no '#' prefix). Above: zstd + base64url ('#' prefix).
  test.each([
    { label: 'small CSS (below threshold)', css: '.foo { color: red; }', compressed: false },
    { label: 'large CSS (above threshold)', css: '.a { color: red; }\n'.repeat(200), compressed: true },
    { label: 'at exactly threshold (1000 bytes)', css: 'x'.repeat(1000), compressed: false },
    { label: 'just above threshold (1001 bytes)', css: 'x'.repeat(1001), compressed: true },
  ])('$label: round-trips and has correct compression flag', ({ css, compressed }) => {
    const serialized = serializeCss(css)
    expect(deserializeCss(serialized)).toBe(css)
    expect(serialized.startsWith('#')).toBe(compressed)
  })

  // Validates that zstd compression actually reduces the encoded size
  // compared to plain base64url. This is the whole reason for compression:
  // shorter import specifier URLs in the bundled output.
  test('compressed output is smaller than uncompressed base64url', () => {
    const css = '.a { color: red; }\n'.repeat(200)
    const serialized = serializeCss(css)
    const uncompressedBase64 = Buffer.from(new TextEncoder().encode(css)).toString('base64url')
    expect(serialized.length).toBeLessThan(uncompressedBase64.length)
  })

  // Edge case: empty CSS should round-trip without error. This can
  // happen when a .css.ts file has no style() calls (e.g., only exports).
  test('round-trips empty string', () => {
    const serialized = serializeCss('')
    expect(deserializeCss(serialized)).toBe('')
  })

  // Unicode correctness: ensures that CSS `content` properties with
  // unicode escape sequences survive the UTF-8 encode -> base64url -> decode
  // pipeline without corruption.
  test('round-trips CSS with unicode characters', () => {
    const css = '.foo::before { content: "\\2714 \\2603"; }'
    const serialized = serializeCss(css)
    expect(deserializeCss(serialized)).toBe(css)
  })

  // URL safety: the serialized output must not contain `+`, `/`, or `=`
  // characters (standard base64 alphabet), since it is embedded directly in
  // import specifier query strings. base64url uses `-` and `_` instead.
  test('output is URL-safe (base64url encoding)', () => {
    const css = '.foo { color: red; }'
    const serialized = serializeCss(css)
    expect(serialized).not.toMatch(/[+/=]/)
  })
})
