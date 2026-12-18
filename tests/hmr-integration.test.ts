/**
 * Exercise runtime registration with the same compiler and serializer used by the application.
 * The captured loader isolates registration from Bun's global module cache. Import the resulting module to verify callable data and CSS exports.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { CssStore, vanillaExtractBunPlugin } from '../src'
import {
  createMockBuild,
  fixturesDir,
  getHandler,
  importGeneratedModule,
  rootPath,
  withWorkerPool,
} from './test-helpers'

const workers = withWorkerPool(1)
beforeAll(workers.setup)
afterAll(workers.teardown)

async function load(name: string, hmr?: boolean) {
  const path = resolve(fixturesDir, name + '.css.ts')
  const store = new CssStore()
  const options = { pool: workers.pool, root: rootPath, store, ...(hmr === undefined ? {} : { hmr }) }
  const { build, loadHandlers } = createMockBuild({})
  await vanillaExtractBunPlugin(options).setup(build as never)
  const result = (await getHandler(loadHandlers, 0).callback({ path })) as
    { loader: 'js'; contents: string } | { loader: 'object'; exports: Record<string, unknown> }
  const css = store.get(path)
  if (!css) throw new Error('Expected the runtime to collect CSS')
  return { result, css }
}

test.each([false, undefined])('the runtime returns live exports when hmr is %s', async (hmr) => {
  const { result, css } = await load('shared', hmr)
  expect(result.loader).toBe('object')
  if (result.loader === 'object') expect(css).toContain(String(result.exports['sharedBox']))
})

test.each(['shared', 'theme'])('the hot module retains the CSS and exports for %s', async (name) => {
  const { result, css } = await load(name, true)
  if (result.loader !== 'js') throw new Error('Expected a JavaScript module')
  expect('exports' in result).toBe(false)
  const mod = await importGeneratedModule<{
    __ve_css: string
    vars: object
    sharedBox: string
    lightTheme: string
    darkTheme: string
  }>(result.contents)
  expect(mod.__ve_css).toBe(css)
  if (name === 'theme') {
    expect(mod.vars).toHaveProperty('color.primary')
    expect(css).toContain(mod.lightTheme)
    expect(css).toContain(mod.darkTheme)
  } else {
    expect(css).toContain(mod.sharedBox)
    expect(css).toContain('padding')
  }
})
