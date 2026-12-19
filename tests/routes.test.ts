/**
 * Exercise final build artifacts at the SSR boundary. The two routes deliberately share a theme with a relative image URL.
 * The combined route tests deduplication and cascade order. Separate routes catch accidental inclusion of a sibling's private styles.
 * Read both in-memory and disk output because Bun reports relative metafile keys for both variants.
 */
import { expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { SourceMap } from 'node:module'
import { resolve } from 'node:path'

import { extractRouteCss, injectCriticalCss, vanillaExtractBunPlugin, WorkerPool } from '../src'
import { compileProd } from '../src/compiler'
import { uniqueOutdir } from './test-helpers'
import { upstream } from './upstream-helpers'

test('shared CSS loads once and routes select their own emitted assets', async () => {
  const root = uniqueOutdir('route')
  const file = (name: string) => resolve(root, name)
  const cssImport = "import {globalStyle} from '@vanilla-extract/css'"
  try {
    await Bun.write(file('theme/tokens.json'), '{"color":"#0cdbcd"}')
    await Bun.write(
      file('theme/shared.css.ts'),
      `${cssImport}
      import tokens from "./tokens.json"
      globalStyle("body",{backgroundColor:tokens.color,backgroundImage:"url(./logo.svg)"})`,
    )
    await Bun.write(file('theme/logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    for (const name of ['alpha', 'beta']) {
      await Bun.write(
        file(name + '.css.ts'),
        `${cssImport}
        import "./theme/shared.css.ts"
        globalStyle(".${name}",{color:"red"})`,
      )
      await Bun.write(file(name + '.ts'), `import "./${name}.css.ts"`)
    }
    await Bun.write(file('both.ts'), 'import "./alpha.css.ts"; import "./beta.css.ts"')
    for (const disk of [true, false]) {
      const result = await Bun.build({
        ...(disk && { outdir: file('out') }),
        entrypoints: ['alpha.ts', 'beta.ts', 'both.ts'].map(file),
        metafile: true,
        splitting: true,
        plugins: [vanillaExtractBunPlugin({ root })],
      })

      for (const name of ['alpha', 'beta', 'both']) {
        const { css } = await extractRouteCss(result, file(name + '.ts'))
        const response = injectCriticalCss('<head></head><body></body>', css)
        const html = await response.text()
        expect(html.match(/body\s*\{/g)).toHaveLength(1)
        expect(html).toContain('data:image/svg+xml')
        expect(html.includes('.alpha')).toBe(name !== 'beta')
        expect(html.includes('.beta')).toBe(name !== 'alpha')
        expect(html).not.toContain(root)
        if (name === 'both') expect(html.indexOf('.alpha')).toBeLessThan(html.indexOf('.beta'))
      }
      const unknown: unknown = await extractRouteCss(result, 'absent.ts').catch((cause: unknown) => cause)
      expect(unknown).toBeInstanceOf(Error)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// The compiler map is available on both releases. Bun 1.5 also composes the final CSS map.
test.each(['short', 'debug'] as const)('maps %s classes to source declarations', async (identOption) => {
  const entry = resolve(import.meta.dir, 'fixtures/locations.css.ts')
  const input = {
    entrypoints: [entry],
    files: {
      [entry]: `// 🐾
import {createTheme,style,styleVariants} from '@vanilla-extract/css'
export const [theme,vars]=createTheme({color:'blue'})
export const item=style({color:vars.color})
export const sizes=styleVariants({small:{width:'8px'},large:{width:'32px'}})`,
    },
    sourcemap: 'external' as const,
    inputSourcemaps: true,
    plugins: [vanillaExtractBunPlugin({ identOption })],
  }
  const result = await Bun.build(input)
  const pool = new WorkerPool(1)
  try {
    const compiled = await compileProd(pool, {
      identOption,
      filePath: entry,
      rootPath: process.cwd(),
      packageName: 'map-test',
      files: input.files,
      sourcemap: true,
    })
    const map = compiled.css.split('base64,')[1]?.split(' ')[0]
    if (!map) throw new Error('Expected compiler source map')
    const emitted = result.outputs.find((o) => o.path.endsWith('.css.map'))
    if (Bun.semver.satisfies(Bun.version, '>=1.5.0-canary.1')) expect(emitted).toBeDefined()
    const maps = [Buffer.from(map, 'base64').toString()]
    const original = new SourceMap(JSON.parse(maps[0] ?? '') as ConstructorParameters<typeof SourceMap>[0])
    expect(original.payload.sourcesContent).toContain(input.files[entry] ?? '')
    expect(original.findEntry(0, 0)).toMatchObject({ originalLine: 2, originalColumn: 26 })
    if (emitted) maps.push(await emitted.text())
    for (const text of maps) {
      const payload = JSON.parse(text) as ConstructorParameters<typeof SourceMap>[0]
      const sourceMap = new SourceMap(payload)
      expect(payload.sources).toContain('tests/fixtures/locations.css.ts')
      const mapped = new Set<number>()
      for (const [line, segment] of payload.mappings.split(';').entries()) {
        if (!segment) continue
        const loc = sourceMap.findEntry(line, 0)
        if ('originalLine' in loc) mapped.add(loc.originalLine)
      }
      expect([...mapped]).toEqual([2, 3, 4])
    }
  } finally {
    pool.terminate()
  }
})

test('the upstream duplication fixture emits one global background in production', async () => {
  const entry = resolve(upstream, 'fixtures/next-16-app-pages-router/src/app/duplication-test/page.tsx')
  const result = await Bun.build({
    entrypoints: [entry],
    plugins: [vanillaExtractBunPlugin({ root: upstream })],
    minify: true,
    metafile: true,
  })
  const { css } = await extractRouteCss(result, entry)
  expect(css.match(/body\s*\{\s*background-color:\s*#0cdbcd;?\s*\}/g)).toHaveLength(1)
})

// A JavaScript import would keep the first copy of the repeated rule. The CSS cascade needs its last occurrence.
test('a repeated global rule still wins over an intervening declaration', async () => {
  const entry = resolve(import.meta.dir, 'fixtures/cascade.ts')
  const files: Record<string, string> = {}
  const imports = ['#123456', '#654321', '#123456'].map((color, i) => {
    const name = `./cascade-${i}.css.ts`
    files[resolve(import.meta.dir, 'fixtures', name)] = `
      import { globalStyle } from '@vanilla-extract/css'
      globalStyle('body', { color: '${color}' })
      globalStyle('.item${i}', { padding: 1 })
    `
    return `import '${name}'`
  })
  files[entry] = imports.join('\n')
  const result = await Bun.build({
    entrypoints: [entry],
    files,
    plugins: [vanillaExtractBunPlugin()],
    minify: true,
    metafile: true,
  })
  const { css } = await extractRouteCss(result, entry)
  expect(css.match(/#123456/g)).toHaveLength(1)
  expect(css.lastIndexOf('#123456')).toBeGreaterThan(css.lastIndexOf('#654321'))
  for (const i of [0, 1, 2]) expect(css).toContain(`.item${i}`)
})

// The same URL in two directories resolves to different bytes. Surround it with shared rules to exercise nested CSS imports on Bun 1.4.
test('minified global rules keep the asset directory of each file scope', async () => {
  const root = uniqueOutdir('global-assets')
  const entry = resolve(root, 'index.ts')
  try {
    const folders = ['first', 'second']
    await Bun.write(entry, folders.map((name) => `import './${name}/style.css.ts'`).join('\n'))
    for (const name of folders) {
      await Bun.write(
        resolve(root, name, 'icon.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg"><title>${name}</title></svg>`,
      )
      await Bun.write(
        resolve(root, name, 'style.css.ts'),
        `
        import { globalStyle } from '@vanilla-extract/css'
        globalStyle('body', { padding: 2 })
        globalStyle('.icon', { backgroundImage: 'url(./icon.svg)' })
        globalStyle('main', { margin: 3 })
      `,
      )
    }
    const result = await Bun.build({
      entrypoints: [entry],
      plugins: [vanillaExtractBunPlugin({ root })],
      metafile: true,
      minify: true,
    })
    const { css } = await extractRouteCss(result, entry)
    const images = css.match(/data:image\/svg\+xml[^)"'\s]+/g)
    expect(new Set(images).size).toBe(2)
    expect(css).not.toContain('vanilla-extract:')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
