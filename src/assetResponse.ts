/** HTTP delivery stays independent of the compiler. An executable can embed these bytes directly. */
export interface PublicAsset {
  type: string
  identity: Uint8Array
  br?: Uint8Array
  gzip?: Uint8Array
}

type Coding = 'br' | 'gzip' | 'identity'
function selectEncoding(header: string | null, file: PublicAsset) {
  const weights = new Map<string, number>()
  for (const part of (header ?? '').toLowerCase().split(',')) {
    const [name, ...parameters] = part.trim().split(';')
    if (!name) continue
    const q = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(parameters.join(';').trim())
    const weight = parameters.length ? Number(q?.[1] ?? 0) : 1
    weights.set(name.trim() === 'x-gzip' ? 'gzip' : name.trim(), weight)
  }
  let best: Coding | undefined
  let quality = 0
  for (const coding of ['br', 'gzip', 'identity'] as const) {
    if (!file[coding]) continue
    const wildcard = weights.get('*')
    const fallback = coding === 'identity' ? 0 : (wildcard ?? 0)
    const q = weights.get(coding) ?? fallback
    if (q > quality) {
      best = coding
      quality = q
    }
  }
  if (!best && !weights.has('identity') && weights.get('*') !== 0) return 'identity'
  return best
}

/** Create a reusable Bun route for a content-addressed file. Identity is available unless explicitly excluded. */
export function assetHandler(file: PublicAsset, immutable = true) {
  const representations = new Map<Coding, { tag: string; body: Blob }>()
  for (const name of ['identity', 'br', 'gzip'] as const) {
    const bytes = file[name]
    if (bytes)
      representations.set(name, {
        tag: `"${name}-${Bun.hash(bytes).toString(36)}"`,
        body: new Blob([Uint8Array.from(bytes)]),
      })
  }
  return (request: Request) => {
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    const encoding = selectEncoding(request.headers.get('accept-encoding'), file)
    const headers = new Headers({ Vary: 'Accept-Encoding' })
    const representation = encoding && representations.get(encoding)
    if (!encoding || !representation) return new Response(null, { status: 406, headers })
    const { tag, body } = representation
    headers.set('ETag', tag)
    headers.set('Content-Type', file.type)
    headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
    if (encoding !== 'identity') headers.set('Content-Encoding', encoding)
    if (
      request.headers
        .get('if-none-match')
        ?.split(',')
        .some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === tag)
    )
      return new Response(null, { status: 304, headers })
    headers.set('Content-Length', String(body.size))
    return new Response(request.method === 'HEAD' ? null : body, { headers })
  }
}
