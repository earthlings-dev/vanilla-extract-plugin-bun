/**
 * Drive the callbacks registered by the generated runtime module. Observe its pending and committed CSS separately so a premature write cannot pass as a completed batch.
 * The browser suite covers real delivery through Bun's HTML server. The cases here isolate the optional runtime handler protocol.
 */
import { expect, test } from 'bun:test'

import { createCollector } from '../src/adapter'
import { generateHmrModule } from '../src/hmr'
import { importGeneratedModule } from './test-helpers'

const file = 'components/button.css.ts'
const css = '.button { color: red }'
const theme = 'tokens/theme.css.ts'
const shared = 'components/base.css.ts'

interface HotModule {
  button: string
  vars: { color: string }
  __ve_css: string
  state: { __cssMap: Map<string, string>; __pendingUpdates: Map<string, string>; __previousCss?: string }
  accepts: [string | string[], (value: unknown) => void]
  events: Map<string, (value?: unknown) => void>
  self: (value: unknown) => void
  dispose: () => void
}

async function load(deps: string[] = []) {
  const source = generateHmrModule(
    file,
    { button: 'button', vars: { color: 'var(--red)' } },
    css,
    createCollector(),
    deps,
  )
  const runtime = `
    export const state={}, events=new Map()
    export let self, accepts, dispose
    Object.defineProperty(import.meta,"testHot",{value:{
      data:state,
      dispose(callback){dispose=callback},
      on(name,callback){events.set(name,callback)},
      accept(...args){if(args.length===1)self=args[0];else accepts=args}
    }})
  `
  // Bun removes import.meta.hot in the test runner. Give the generated module a local event source.
  return importGeneratedModule<HotModule>(
    runtime,
    source.replaceAll('import.meta.hot', 'import.meta.testHot'),
  )
}

test('a replacement commits its CSS after the update and preserves it for disposal', async () => {
  const mod = await load()
  expect(mod.button).toBe('button')
  expect(mod.vars.color).toBe('var(--red)')
  expect(mod.__ve_css).toBe(css)
  expect(mod.state.__cssMap.get(file)).toBe(css)
  expect(mod.accepts).toBeUndefined()
  mod.self(undefined)
  expect(mod.state.__pendingUpdates.size).toBe(0)
  mod.self({ __ve_css: 'blue' })
  expect(mod.state.__cssMap.get(file)).toBe(css)
  mod.events.get('bun:afterUpdate')?.()
  expect(mod.state.__cssMap.get(file)).toBe('blue')
  mod.dispose()
  expect(mod.state.__previousCss).toBe('blue')
  expect(mod.state.__cssMap.has(file)).toBe(false)
})

test('one dependency registers a relative path and flushes before a reload', async () => {
  const mod = await load([shared, shared])
  const [path, update] = mod.accepts
  expect(path).toBe('./base.css.ts')
  update?.(undefined)
  expect(mod.state.__pendingUpdates.size).toBe(0)
  update?.({ __ve_css: 'blue' })
  mod.events.get('bun:beforeFullReload')?.()
  expect(mod.state.__cssMap.get(shared)).toBe('blue')
  mod.events.get('bun:beforePrune')?.({ paths: [file] })
  expect(mod.state.__cssMap.has(file)).toBe(false)
})

test('a sparse update preserves unchanged dependencies and discards stale writes', async () => {
  const mod = await load([shared, theme])
  const [paths, update] = mod.accepts
  expect(paths).toEqual(['./base.css.ts', '../tokens/theme.css.ts'])
  update?.([undefined, { __ve_css: 'orange' }])
  mod.events.get('bun:afterUpdate')?.()
  expect(mod.state.__cssMap.get(theme)).toBe('orange')
  expect(mod.state.__cssMap.has(shared)).toBe(false)
  for (const event of ['bun:beforeUpdate', 'bun:invalidate']) {
    update?.([{ __ve_css: 'stale' }, undefined])
    expect(mod.state.__pendingUpdates.size).toBe(1)
    mod.events.get(event)?.()
    expect(mod.state.__pendingUpdates.size).toBe(0)
  }
  expect(mod.events.has('bun:error')).toBe(true)
})

test('a production bundle removes the direct HMR callbacks', async () => {
  const source = generateHmrModule(file, { button: 'button' }, css, createCollector(), [shared])
  const result = await Bun.build({ entrypoints: ['client.ts'], files: { 'client.ts': source }, minify: true })
  const [entry] = result.outputs
  if (!entry) throw new Error('Missing production output')
  const mod = await importGeneratedModule<Pick<HotModule, 'button' | '__ve_css'>>(entry)
  expect(mod.button).toBe('button')
  expect(mod.__ve_css).toBe(css)
})
