/** Compile styles in a worker with and without the native visitor. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { renderModule } from '../src/moduleSerializer'
import { nativeLabels } from '../src/native'
import { importGeneratedModule, withWorkerPool } from '../tests/test-helpers'

const nativeAddon = resolve(import.meta.dir, 'labels.node')
const filePath = resolve(import.meta.dir, 'badge.css.ts')
const worker = withWorkerPool(1)
beforeAll(worker.setup)
afterAll(worker.teardown)

async function compileStyles(text: string) {
  const input = {
    filePath,
    files: { [filePath]: text },
    rootPath: process.cwd(),
    identOption: 'debug' as const,
    packageName: 'fixture',
  }
  const ordinary = await worker.pool.compile(input)
  const native = await worker.pool.compile({ ...input, nativeAddon })
  expect(native.styles).toEqual(ordinary.styles)
  expect(native.sourceLineMaps).toEqual(ordinary.sourceLineMaps)
  return { native, ordinary }
}

test('native aliases and comments preserve exported class identities', async () => {
  const source = `// 🌱
 import {style as create} from '@vanilla-extract/css'
 export const badge = create({padding:14}, /*keep*/)
 export const item = create({color:"red"},"named")
 export const card = create({padding:8})`
  expect(nativeLabels(nativeAddon, source)?.sourceLineByDebugId).toEqual({ badge: 2, card: 4 })
  for (const text of [source, source + '\nexport const nested={item:create({padding:9})}']) {
    const { native, ordinary } = await compileStyles(text)
    const run = (job: typeof native) =>
      importGeneratedModule<{ badge: string; item: string; card: string }>(renderModule(job.module))
    const output = await run(native)
    const expected = await run(ordinary)
    expect(output.badge).toBe(expected.badge)
    expect(output.item).toContain('named')
    expect(output.card).toBe(expected.card)
  }
})

test('the general visitor labels both styles and recipes in a mixed module', async () => {
  const source = `import {style} from '@vanilla-extract/css'
export const badge = style({padding:14})
import {recipe as make} from '@vanilla-extract/recipes'
export const chip = make({base:{display:'flex'}})`
  expect(nativeLabels(nativeAddon, source)).toBeUndefined()
  const { native } = await compileStyles(source)
  expect(native.sourceLineMaps[filePath]).toEqual({ badge: 1, chip: 3 })
  const { badge, chip } = await importGeneratedModule<{ badge: string; chip: () => string }>(
    renderModule(native.module),
  )
  const css = native.styles.map((sheet) => sheet.css).join('\n')
  expect(css).toContain('.' + badge)
  expect(css).toContain('.' + chip())
})
