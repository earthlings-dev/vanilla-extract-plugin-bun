/** Exercise edits through Bun's actual module cache and watcher. The entry stays untouched between updates. */
import { expect, spyOn, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { CssStore } from '../src'
import { registerVanillaExtract } from '../src/runtime'
import { createMockBuild, uniqueOutdir } from './test-helpers'

test('registration detaches its handler without clearing the caller store', async () => {
  const { build, loadHandlers } = createMockBuild({})
  const runtime: { plugin(plugin: Bun.BunPlugin): void | Promise<void> } = Bun
  using registration = spyOn(runtime, 'plugin').mockImplementation((plugin) => plugin.setup(build as never))
  const store = new CssStore()
  using instance = await registerVanillaExtract({ store })
  expect(registration).toHaveBeenCalledTimes(1)
  expect(instance.store).toBe(store)
  const handler = loadHandlers[0]
  if (!handler) throw new Error('Missing registration')
  const path = join(import.meta.dir, 'fixtures/shared.css.ts')
  const result: unknown = await handler.callback({ path })
  expect(result).toMatchObject({ loader: 'object' })
  instance.dispose()
  expect(handler.callback({ path })).toBeUndefined()
  expect(instance.css()).toContain('padding')
})

test('a refreshed owner updates a shared theme without changing the cascade order', () => {
  const store = new CssStore()
  const sheet = (css: string) => ({ file: 'theme', css, mappings: [] })
  store.set('a', [sheet('old'), { ...sheet('second'), file: 'other' }], false)
  store.set('b', [sheet('old')], false)
  store.set('a', [sheet('new'), { ...sheet('second'), file: 'other' }], false)
  expect(store.css()).toBe('new\nsecond')
  store.delete('a')
  expect(store.css()).toBe('old')
})

test('a preload owns static imports and leaves unrelated loaders intact', async () => {
  const root = uniqueOutdir('preload')
  try {
    await Bun.write(
      join(root, 'preload.ts'),
      `import {registerVanillaExtract} from '../../src/runtime'
      Bun.plugin({name:'other',setup(build){build.onLoad({filter:/other[.]ts$/},()=>({loader:'object',exports:{n:23}}))}})
      const stale=await registerVanillaExtract()
      const current=await registerVanillaExtract()
      stale.dispose()
      globalThis.styles=current
    `,
    )
    await Bun.write(join(root, 'other.ts'), 'export const n=0')
    await Bun.write(
      join(root, 'main.ts'),
      `import {chipRecipe} from '../fixtures/recipe.css';import {n} from './other'
      if(n!==23||!chipRecipe()||!globalThis.styles.css().includes('inline-flex'))throw new Error('Missing preloaded styles or unrelated loader')
      globalThis.styles.dispose()
    `,
    )
    const child = Bun.spawn([process.execPath, '--preload', './preload.ts', 'main.ts'], {
      cwd: root,
      stderr: 'pipe',
      timeout: 3000,
    })
    const errors = await child.stderr.text()
    expect(await child.exited, errors).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

for (const mode of ['--hot', '--watch'])
  for (const registration of ['preload', 'dynamic']) {
    test(
      mode +
        ' reloads the ' +
        registration +
        ' style entry and its transitive theme, TypeScript, and JSON inputs',
      async () => {
        const root = uniqueOutdir('watch-live')
        const write = (file: string, body: string) => Bun.write(join(root, file), body)
        const theme = (factor: number) => `import {gap} from './tokens'; export const space=gap*${factor}`
        const tokens = (factor: number) =>
          `import json from './base.json'; export const gap=json.value*${factor}`
        const style = (
          factor: number,
        ) => `import {recipe} from '@vanilla-extract/recipes'; import {space} from './theme.css'
 export const badge=recipe({base:{padding:space*${factor}}})`
        await write('style.css.ts', style(1))
        await write('theme.css.ts', theme(1))
        await write('tokens.ts', tokens(1))
        await write('base.json', '{"value":11}')
        const register = `import { registerVanillaExtract } from '../../src/runtime'
 const current=await registerVanillaExtract()`
        const check = `const name=badge()
 if(!current.css().includes(name)) throw new Error('Missing recipe '+name+' in '+current.css())
 console.log(current.css())`
        const command = [process.execPath, mode, '--no-clear-screen']
        if (registration === 'preload') {
          // Keep the registration live. Bun decides which preload and entry modules run again on each save.
          await write('preload.ts', register + '\nglobalThis.styles=current')
          await write(
            'main.ts',
            "import {badge} from './style.css'\nconst current=globalThis.styles\n" + check,
          )
          command.push('--preload', './preload.ts')
        } else {
          await write(
            'main.ts',
            register + "\nconst {badge}=await import('./style.css')\n" + check + '\ncurrent.dispose()',
          )
        }
        const child = Bun.spawn([...command, 'main.ts'], {
          cwd: root,
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const error = child.stderr.text()
        const reader = child.stdout.getReader()
        const timer = setTimeout(() => child.kill(), 8500)
        async function observe(padding: number) {
          let output = ''
          while (!output.includes(`padding: ${padding}px`)) {
            const { done, value } = await reader.read()
            if (done) throw new Error(`Missing ${padding}px in ${output} ${await error}`)
            output += new TextDecoder().decode(value)
          }
          expect(output).toContain(`padding: ${padding}px`)
        }
        try {
          await observe(11)
          await write('theme.css.ts', theme(2))
          await observe(22)
          await write('tokens.ts', tokens(3))
          await observe(66)
          await write('base.json', '{"value":13}')
          await observe(78)
          await write('style.css.ts', style(2))
          await observe(156)
          await write('style.css.ts', style(1))
          await observe(78)
        } finally {
          clearTimeout(timer)
          child.kill()
          await child.exited
          await rm(root, { recursive: true, force: true })
        }
      },
      11000,
    )
  }
