/**
 * Portable CSS encoding for compiler output and SSR consumers.
 *
 * Plain CSS uses unpadded base64url. A leading `#` identifies a Zstandard payload because that character cannot occur in base64url.
 * The codec is specific to this package. The upstream gzip implementation uses a different format.
 * The bundler's short virtual IDs refer to a live registry and do not carry encoded CSS.
 *
 * @module serialize
 */

const COMPRESSION_THRESHOLD = 1000
const COMPRESSION_FLAG = '#'
/** Decode a payload after URL decoding it. Obtain the value with `URLSearchParams.get('source')` or `decodeURIComponent`. */
export function deserializeCss(source: string): string {
  if (source.startsWith(COMPRESSION_FLAG)) {
    const compressed = Buffer.from(source.slice(1), 'base64url')
    const decompressed = Bun.zstdDecompressSync(compressed)
    return new TextDecoder().decode(decompressed)
  }
  return Buffer.from(source, 'base64url').toString('utf-8')
}
/**
 * Compress CSS above 1,000 UTF-8 bytes when the compressed payload plus its flag is shorter.
 * Escape the flag with `encodeURIComponent` before embedding the result in a URL or it will start a fragment.
 *
 * @example
 * const source = serializeCss('.button { padding: 8px }')
 * const specifier = 'vanilla-extract:virtual.css?source=' + encodeURIComponent(source)
 */
export function serializeCss(source: string): string {
  const bytes = new TextEncoder().encode(source)
  if (bytes.length > COMPRESSION_THRESHOLD) {
    const compressed = Bun.zstdCompressSync(bytes)
    const encoded = Buffer.from(compressed).toString('base64url')
    if (encoded.length + COMPRESSION_FLAG.length < Math.ceil((bytes.length * 4) / 3))
      return COMPRESSION_FLAG + encoded
  }
  return Buffer.from(bytes).toString('base64url')
}
