/** Compress once during artifact preparation. Keep only encodings smaller than identity. */
import { brotliCompressSync, constants } from 'node:zlib'

import type { PublicAsset } from './assetResponse'

export function prepareAsset(identity: Uint8Array, type: string, compress: boolean): PublicAsset {
  if (!compress || !/(?:text\/|javascript|json|svg|xml|wasm)/i.test(type)) return { type, identity }
  const gzip = Bun.gzipSync(Buffer.from(identity))
  const br = brotliCompressSync(identity, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
  return {
    type,
    identity,
    ...(gzip.length < identity.length && { gzip }),
    ...(br.length < identity.length && { br }),
  }
}
