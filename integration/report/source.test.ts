/** Check the full suite's report in a second process. A partial test run may leave modules out of LCOV. */
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

test('LCOV covers every source module without generated or test modules', async () => {
  const root = resolve(import.meta.dir, '../..')
  const expected = [...new Bun.Glob('src/**/*.ts').scanSync({ cwd: root })].sort()
  const report = await Bun.file(resolve(root, 'cov/lcov.info')).text()
  const files = [...report.matchAll(/^SF:(.+)$/gm)].map((match) => match[1]).sort()
  expect(files).toEqual(expected)
  const sum = (key: string) =>
    [...report.matchAll(new RegExp('^' + key + ':(\\d+)$', 'gm'))].reduce(
      (total, row) => total + Number(row[1]),
      0,
    )
  const functions = sum('FNH') / sum('FNF')
  const lines = sum('LH') / sum('LF')
  console.info({ files: files.length, functions, lines })
  expect(functions).toBeGreaterThanOrEqual(0.9)
  expect(lines).toBeGreaterThanOrEqual(0.9)
})
