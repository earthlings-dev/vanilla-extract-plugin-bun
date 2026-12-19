/** Observe worker behavior in this process for source coverage and again through the pool in worker.test.ts. */
import { expect, test } from 'bun:test'
import { mkdir, rm, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

import { endFileScope, getFileScope, setFileScope } from '@vanilla-extract/css/fileScope'

import { vanillaExtractBunPlugin } from '../src'
import { DevelopmentGraph } from '../src/development'
import { nativeLabels } from '../src/native'
import { at } from '../src/ruleLocation'
import { StyleSession } from '../src/session'
import { processStyle } from '../src/worker'
import {
  compileOpts,
  createMockBuild,
  fixturesDir,
  importGeneratedModule,
  uniqueOutdir,
} from './test-helpers'

test('an unrelated module cannot serve as a native transformer', () => {
  expect(() => nativeLabels('node:fs', '')).toThrow('labelStyles')
})

test('a worker resolves nested imports and reports failed dependencies', async () => {
  const file = compileOpts('job.css.ts')
  const dep = compileOpts('palette.css.ts')
  const files = {
    [file.filePath]: `import {tone} from 'palette';import {style} from '@vanilla-extract/css'
 export const box=style({color:tone,padding:process.env.X,content:'"a /* ve:0:42 */ b"'})`,
    [dep.filePath]: "export const tone='red'",
  }
  const payload = {
    ...file,
    aliases: { palette: dep.filePath },
    files,
    sourcemap: true,
    observe: true,
    discoverPackages: true,
    snapshot: true,
    env: { X: '19px' },
  }
  const response = await processStyle({ type: 'compile', payload })
  if (!response.ok || response.data.type !== 'compile') throw new Error(JSON.stringify(response))
  expect(response.data.styles[0]?.css).toContain('19px')
  expect(response.data.styles[0]?.css).toContain('a /* ve:0:42 */ b')
  const plain = await processStyle({ type: 'compile', payload: { ...payload, sourcemap: false } })
  if (!plain.ok || plain.data.type !== 'compile') throw new Error('Missing plain stylesheet')
  expect(plain.data.styles[0]?.css).toBe(response.data.styles[0]?.css)
  expect(response.data.watchFiles).toContain(dep.filePath)
  files[dep.filePath] = 'export const tone=;'
  const failed = await processStyle({ type: 'compile', payload })
  expect(failed).toMatchObject({ ok: false, error: { name: 'BundleError' } })
  if (failed.ok) throw new Error('Expected a diagnostic')
  expect(failed.error.watchFiles).toContain(dep.filePath)
  const broken = await processStyle({
    type: 'bundle',
    payload: { ...payload, identOption: 'short', sourcemap: false },
  })
  expect(broken).toMatchObject({ ok: false, error: { name: 'BundleError' } })
  const invalid = await processStyle({ type: 'bundle', payload: { ...payload, env: 'invalid' } })
  expect(invalid).toMatchObject({ ok: false, error: { name: 'TypeError' } })
})

test('nested mapping callbacks restore both positions after a throw', () => {
  setFileScope('source.css.ts', 'test')
  try {
    const inner = at(
      3,
      () => {
        expect(getFileScope()).toMatchObject({ __veLine: 3, __veColumn: 14 })
        throw new Error('fail')
      },
      14,
    )
    at(
      2,
      () => {
        expect(inner).toThrow('fail')
        expect(getFileScope()).toMatchObject({ __veLine: 2, __veColumn: 8 })
      },
      8,
    )()
    expect(getFileScope()).not.toHaveProperty('__veLine')
  } finally {
    endFileScope()
  }
})

test('isolated jobs dispose timers and globals before the next replacement', async () => {
  const options = compileOpts('scope.css.ts')
  let fired = false
  const observe = () => {
    fired = true
  }
  process.on('ve-timer', observe)
  try {
    for (let i = 0; i < 4; i++) {
      const job = await processStyle({
        type: 'compile',
        payload: {
          ...options,
          isolated: true,
          files: {
            [options.filePath]: `
    globalThis.veIteration=(globalThis.veIteration??0)+1
    export const iteration=globalThis.veIteration
    setTimeout(()=>{process.emit("ve-timer")},50)
   `,
          },
        },
      })
      if (!job.ok || job.data.type !== 'compile') throw new Error('Missing isolated output')
      const module = await importGeneratedModule<{ iteration: number }>(
        job.data.module.exportStatements.join('\n'),
      )
      expect(module.iteration).toBe(1)
    }
    await Bun.sleep(75)
    expect(fired).toBe(false)
  } finally {
    process.off('ve-timer', observe)
  }
  expect(globalThis).not.toHaveProperty('veIteration')
})

test('session hits respect overlays, configuration, invalidation, and disposal', async () => {
  const session = new StyleSession({ concurrency: 1 })
  const file = compileOpts('cached.css.ts')
  const payload = {
    ...file,
    files: {
      [file.filePath]:
        "import {style} from '@vanilla-extract/css';export const label=style({color:process.env.TONE})",
    },
    env: { TONE: 'red' },
  }
  try {
    const [first, second] = await Promise.all([session.compile(payload), session.compile(payload)])
    expect(second.styles).toEqual(first.styles)
    expect((await session.compile({ ...payload, env: { TONE: 'blue' } })).styles[0]?.css).toContain('blue')
    session.invalidate(file.filePath)
    expect(session.stats.entries).toBe(0)
    const edited = await session.compile({
      ...payload,
      files: { [file.filePath]: "export const label='other'" },
    })
    expect(edited.styles).toEqual([])
    expect(session.stats.compilations).toBe(3)
  } finally {
    session.dispose()
  }
  expect(await session.compile(payload).catch((error: unknown) => error)).toBeInstanceOf(Error)
})

test('a virtual leaf edit reuses its sibling until a shared token changes', async () => {
  using session = new StyleSession({ concurrency: 1 })
  const entries = ['left.css.ts', 'right.css.ts'].map((name) => compileOpts(name))
  const shared = compileOpts('shared-token.ts').filePath
  const source = (n: number) => `import {style} from '@vanilla-extract/css'
    import {gap} from './shared-token.ts'
    export const badge=style({padding:gap,margin:${n}})`
  const files = Object.fromEntries(entries.map((input) => [input.filePath, source(2)]))
  files[shared] = 'export const gap=12'
  const build = () => Promise.all(entries.map((input) => session.compile({ ...input, files: { ...files } })))
  await build()
  files[compileOpts('left.css.ts').filePath] = source(3)
  const changed = await build()
  expect(changed[0]?.styles[0]?.css).toContain('margin: 3px')
  expect(changed[1]?.styles[0]?.css).toContain('margin: 2px')
  expect(session.stats).toMatchObject({ compilations: 3, hits: 1 })
  files[shared] = 'export const gap=13'
  for (const result of await build()) expect(result.styles[0]?.css).toContain('padding: 13px')
  expect(session.stats).toMatchObject({ compilations: 5, hits: 1 })
})

test('a development graph releases stale dependencies and removes its trigger on disposal', async () => {
  const folder = uniqueOutdir('subscriptions')
  const entry = resolve(folder, 'main.css.ts')
  const dep = resolve(folder, 'palette', 'value.json')
  await mkdir(resolve(folder, 'palette'), { recursive: true })
  await Bun.write(entry, 'export const value=42')
  await Bun.write(dep, '{}')
  const graph = new DevelopmentGraph()
  const { build, loadHandlers, resolveHandlers } = createMockBuild({})
  try {
    graph.setup(build as never, (path) => Promise.resolve(path))
    const resolveEntry = () =>
      resolveHandlers[0]?.callback({ path: entry, importer: resolve(fixturesDir, 'app.ts') }) as {
        path: string
      }
    const proxy = resolveEntry().path
    expect(resolveEntry().path).toBe(proxy)
    expect(await loadHandlers[0]?.callback({ path: proxy })).toMatchObject({ contents: entry })
    expect(resolveHandlers[1]?.callback({ path: '@vanilla-extract/css', importer: proxy })).toBeDefined()
    graph.track(entry, [dep])
    const before = (await stat(proxy, { bigint: true })).mtimeNs
    await Bun.sleep(5)
    await Bun.write(dep, '{"n":1}')
    const until = performance.now() + 1500
    while ((await stat(proxy, { bigint: true })).mtimeNs === before && performance.now() < until)
      await Bun.sleep(5)
    expect((await stat(proxy, { bigint: true })).mtimeNs).toBeGreaterThan(before)
    graph.track(entry, [resolve(folder, 'missing/a.ts')], true)
    graph.track(entry, [])
    graph.dispose()
    expect(await Bun.file(proxy).exists()).toBe(false)
  } finally {
    graph.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})

test('the HTML host can release a registered server twice', async () => {
  const plugin = vanillaExtractBunPlugin()
  const { build } = createMockBuild({ root: fixturesDir, target: 'browser' })
  await plugin.setup(build as never)
  plugin.dispose()
  plugin.dispose()
  expect(process.listeners('exit')).not.toContain(plugin.dispose)
})
