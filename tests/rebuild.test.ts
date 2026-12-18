/**
 * Reuse one caller-owned subprocess to reveal state leaking between builds. Compile the same theme graph before and after unrelated styles.
 * The normal test checks output identity. Timing samples are opt-in and never determine the correctness result.
 */
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { vanillaExtractBunPlugin } from '../src'
import { WorkerPool } from '../src/workerPool'
import { fixturesDir, rootPath } from './test-helpers'

for (const identOption of ['debug', 'short'] as const) {
  test(`a reused worker preserves ${identOption} output across unrelated builds`, async () => {
    const pool = new WorkerPool(1)
    const plugin = vanillaExtractBunPlugin({ pool, root: rootPath, identOption })
    const build = async (name: string) => {
      const output = await Bun.build({
        entrypoints: [resolve(fixturesDir, name + '.css.ts')],
        plugins: [plugin],
        target: 'browser',
      })
      const css = await output.outputs.find((o) => o.path.endsWith('.css'))?.text()
      expect(css).toBeTruthy()
      return css
    }
    try {
      const start = performance.now()
      const initial = await build('basic')
      const warm = performance.now()
      const count = process.env['VE_BENCH'] ? 8 : 1
      for (let run = 0; run < count; run++) {
        await build('shared')
        await build('large')
        await build('sprinkles')
        expect(await build('basic')).toBe(initial)
      }
      if (process.env['VE_BENCH'])
        console.info({
          identOption,
          coldMs: warm - start,
          warmBatchMs: (performance.now() - warm) / count,
          peakKiB: process.resourceUsage().maxRSS,
        })
    } finally {
      pool.terminate()
    }
  })
}
