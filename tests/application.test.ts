/** Verify the exact links and bytes served by an application with a split route. */
import { expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

import { assetHandler, buildStyleApplication, StyleSession } from '../src/application'
import { prepareAsset } from '../src/compression'
import { extractRouteCss, injectCriticalCss } from '../src/criticalCss'
import { rebaseCss } from '../src/manifest'
import { importGeneratedModule, uniqueOutdir } from './test-helpers'

test('both graphs share class names, preserve lazy CSS, and invalidate a changed token', async () => {
  const root = uniqueOutdir('paired')
  const path = (name: string) => resolve(root, name)
  const write = (name: string, text: string) => Bun.write(path(name), text)
  using session = new StyleSession({ concurrency: 1 })
  try {
    await write('tokens.json', '{"pad":13}')
    await write(
      'button.css.ts',
      `import {style} from '@vanilla-extract/css'
   import json from './tokens.json'
   export const unused='discard-this-unreferenced-export'
   export const button=style({padding:json.pad,backgroundImage:'url(./pattern.png)'})`,
    )
    await Bun.write(path('pattern.png'), new Uint8Array(32000))
    await write(
      'other.css.ts',
      `import {style} from '@vanilla-extract/css';export const second=style({margin:47})`,
    )
    await write('lazy.ts', "export {second} from './other.css'")
    await write('client.ts', "export {button} from './button.css';export const load=()=>import('./lazy')")
    await write('server.ts', "export {button} from './button.css'")
    const options = {
      client: { entrypoints: [path('client.ts')] },
      server: { entrypoints: [path('server.ts')] },
      styles: { session, root, isolated: true },
    }
    const build = await buildStyleApplication(options)
    const route = build.manifest.resolve(path('client.ts'))
    const css = await route.css()
    expect((await extractRouteCss(build.client, path('client.ts'))).css).toEqual(css)
    expect(css).toContain('13px')
    expect(css).not.toContain('47px')
    expect(route.stylesheets).toHaveLength(1)
    expect(route.lazy).toHaveLength(1)
    expect(await build.manifest.resolve(route.lazy[0] ?? '').css()).toContain('47px')
    expect(route.assets).toHaveLength(1)
    expect(css).toContain(route.assets[0] ?? 'missing')
    const bundle = build.server.outputs.find((file) => file.kind === 'entry-point')
    if (!bundle) throw new Error('Missing server entry')
    const mod = await importGeneratedModule<{ button: string }>(bundle)
    expect(css).toContain('.' + mod.button)
    const browser = build.files.get(route.script)?.identity
    if (!browser) throw new Error('Missing client entry')
    const client = await importGeneratedModule<{ button: string }>(new TextDecoder().decode(browser))
    expect(client.button).toBe(mod.button)
    for (const [url, asset] of build.files)
      if (url.endsWith('.js'))
        expect(new TextDecoder().decode(asset.identity)).not.toContain('discard-this-unreferenced-export')
    expect(build.stats.compilations).toBe(2)
    expect(build.stats.hits).toBe(1)
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      routes: build.routes,
      fetch: () => new Response(null, { status: 404 }),
    })
    try {
      for (const file of [route.script, ...route.assets, ...route.stylesheets, ...route.lazy]) {
        const response = await fetch(new URL(file, server.url))
        expect(response.status).toBe(200)
        expect((await response.bytes()).length).toBeGreaterThan(0)
      }
    } finally {
      await server.stop(true)
    }
    await write('tokens.json', '{"pad":23}')
    const edited = await buildStyleApplication(options)
    expect(edited.stats.compilations).toBe(3)
    expect(await edited.manifest.resolve(path('client.ts')).css()).toContain('23px')
    const drift = buildStyleApplication({
      ...options,
      server: {
        ...options.server,
        plugins: [
          {
            name: 'edit',
            setup(builder) {
              builder.onStart(async () => {
                await write('tokens.json', '{"pad":33}')
              })
            },
          },
        ],
      },
    })
    expect(await drift.catch((error: unknown) => error)).toBeInstanceOf(Error)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 15000)

test('derived CSS URLs preserve strings and remote references', () => {
  expect(
    rebaseCss(`a{content:"url(./x)";background:url(../x.png#y);mask:url(#mask)}`, '/assets/css/route.css'),
  ).toBe(`a{content:"url(./x)";background:url("/assets/x.png#y");mask:url(#mask)}`)
})

test('two entries keep their own cascade order around a shared JavaScript chunk', async () => {
  const root = uniqueOutdir('cascade')
  const path = (name: string) => resolve(root, name)
  const sheet = (value: number) => `import {globalStyle,style} from '@vanilla-extract/css'
    globalStyle('body',{padding:${value}})
    export const box=style({margin:${value}})`
  const first = path('first.ts')
  const second = path('second.ts')
  const files = {
    [first]: "export {box as left} from './left.css.ts';export {box} from './shared.css.ts'",
    [second]: "export {box} from './shared.css.ts';export {box as right} from './right.css.ts'",
    [path('left.css.ts')]: sheet(31),
    [path('shared.css.ts')]: sheet(32),
    [path('right.css.ts')]: sheet(33),
  }
  const { manifest } = await buildStyleApplication({
    files,
    styles: { root },
    client: { entrypoints: [first, second] },
    server: { entrypoints: [first] },
  })
  const a = manifest.resolve(first)
  const b = manifest.resolve(second)
  expect(a.preload.length).toBeGreaterThan(0)
  expect(a.stylesheets).toHaveLength(2)
  expect(b.stylesheets).toHaveLength(2)
  expect(a.stylesheets[1]).toBe(b.stylesheets[0])
  expect((await a.css()).match(/padding:\d+px/g)).toEqual(['padding:31px', 'padding:32px'])
  expect((await b.css()).match(/padding:\d+px/g)).toEqual(['padding:32px', 'padding:33px'])
})

test('a build with virtual sources keeps style identity across targets and rejects a server-only sheet', async () => {
  const root = uniqueOutdir('virtual')
  const path = (name: string) => resolve(root, name)
  const files = {
    [path('client.ts')]: "import './global.css.ts';export {card} from './theme.css.ts'",
    [path('server.ts')]: "export {card} from './theme.css.ts'",
    [path('theme.css.ts')]: `import {style} from '@vanilla-extract/css'
   export const card=style({padding:15,color:process.env.TONE})`,
    [path('global.css.ts')]:
      "import {globalStyle} from '@vanilla-extract/css';globalStyle('body',{margin:11})",
    [path('private.css.ts')]:
      "import {style} from '@vanilla-extract/css';export const other=style({padding:38})",
  }
  const options = {
    client: { entrypoints: [path('client.ts')] },
    server: { entrypoints: [path('server.ts')] },
    files,
    styles: { root, env: { TONE: 'blue' }, sourcemap: true },
    minify: false,
    precompress: false,
  }
  const result = await buildStyleApplication(options)
  const route = result.manifest.resolve(path('client.ts'))
  expect(route.stylesheets.length).toBe(2)
  expect(await route.css()).toContain('11px')
  expect(await route.css()).toContain('15px')
  expect(await route.css()).toMatch(/color:\s*(?:#00f|blue);/)
  expect([...result.files.keys()].some((file) => file.endsWith('.map'))).toBe(false)
  expect([...result.files.values()].every((file) => !file.br && !file.gzip)).toBe(true)
  files[path('server.ts')] = "export {other} from './private.css.ts'"
  const error: unknown = await buildStyleApplication(options).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ errors: [{ message: 'Missing browser stylesheet private.css.ts' }] })
})
test('compiled representations support negotiation, rejection, and conditional requests', async () => {
  const data = Buffer.from('.x{color:blue}'.repeat(200))
  const serve = assetHandler(prepareAsset(data, 'text/css', true))
  const get = (value: string, method = 'GET', tag = '') =>
    serve(
      new Request('http://localhost/', {
        method,
        headers: { 'Accept-Encoding': value, 'If-None-Match': tag },
      }),
    )
  const gzip = get('gzip,br;q=0.4')
  expect(gzip.headers.get('content-encoding')).toBe('gzip')
  expect(Buffer.from(Bun.gunzipSync(Buffer.from(await gzip.bytes())))).toEqual(data)
  const br = get('br, gzip')
  expect(br.headers.get('vary')).toBe('Accept-Encoding')
  expect(brotliDecompressSync(await br.bytes())).toEqual(data)
  expect(get('br', 'GET', br.headers.get('etag') ?? '').status).toBe(304)
  expect(get('gzip', 'GET', br.headers.get('etag') ?? '').status).toBe(200)
  expect(get('*;q=0').status).toBe(406)
  expect(get('br;q=0, gzip;q=0').headers.has('content-encoding')).toBe(false)
  expect(get('gzip', 'HEAD').body).toBeNull()
  expect(get('', 'PUT').status).toBe(405)
})
test('an HTTP client receives its own styled shell while two page bodies are pending', async () => {
  const tail = Promise.withResolvers<void>()
  const encoder = new TextEncoder()
  const host = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const route = new URL(request.url).pathname === '/account' ? 'account' : 'home'
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`<html><head></head><body class="${route}">${route}`))
        },
        async pull(controller) {
          await tail.promise
          controller.enqueue(encoder.encode(`<footer>${route}</footer></body></html>`))
          controller.close()
        },
      })
      return injectCriticalCss(
        new Response(stream, { headers: { 'Content-Type': 'text/html' } }),
        `.${route}{margin:8px}`,
        { nonce: route },
      )
    },
  })
  try {
    // Hold both producers at the same barrier until both clients have read the shell.
    const pages = await Promise.all(
      ['home', 'account'].map(async (route) => {
        const response = await fetch(new URL('/' + route, host.url), { signal: AbortSignal.timeout(2000) })
        const body: ReadableStream<Uint8Array> | null = response.body
        const reader = body?.getReader()
        if (!reader) throw new Error('Missing page body')
        const decoder = new TextDecoder()
        let html = ''
        while (!html.includes('</head>')) {
          const chunk = await reader.read()
          if (chunk.done) throw new Error('Response ended before the head')
          html += decoder.decode(chunk.value)
        }
        expect(html).toContain(`nonce="${route}">.${route}{margin:8px}</style>`)
        expect(html).not.toContain('<footer>')
        return { reader, html, route }
      }),
    )
    tail.resolve()
    for (const { reader, html, route } of pages) {
      let document = html
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
        document += new TextDecoder().decode(chunk.value)
      expect(document).toEndWith(`<footer>${route}</footer></body></html>`)
    }
  } finally {
    tail.resolve()
    await host.stop(true)
  }
})

test('concurrent responses keep nonces and CSS separate and skip bodyless redirects', async () => {
  await Promise.all(
    ['one', 'two'].map(async (name) => {
      const response = injectCriticalCss(
        new Response('<head></head>', { headers: { etag: 'stale', 'Content-Length': '13' } }),
        name,
        { nonce: name },
      )
      expect(response.headers.has('etag')).toBe(false)
      expect(response.headers.has('content-length')).toBe(false)
      expect(await response.text()).toBe(
        `<head><style data-vanilla-extract nonce="${name}">${name}</style></head>`,
      )
    }),
  )
  for (const raw of [new Response(null, { status: 204 }), Response.redirect('https://example.org/')])
    expect(injectCriticalCss(raw, '')).toBe(raw)
})

test('canceling an injected document stops a pending body producer', async () => {
  let canceled = false
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('<head></head><body>first'))
    },
    cancel() {
      canceled = true
    },
  })
  const response = injectCriticalCss(new Response(source), '.styled{}')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing stream')
  const first = await reader.read()
  if (first.done || !(first.value instanceof Uint8Array)) throw new Error('Missing shell')
  expect(new TextDecoder().decode(first.value)).toContain('.styled{}')
  await reader.cancel()
  await Bun.sleep(10)
  expect(canceled).toBe(true)
})
