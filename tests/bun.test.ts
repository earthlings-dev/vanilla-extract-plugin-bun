/**
 * Check the plugin at the Bun API boundary. A separate runtime process keeps global registrations out of the test runner.
 * These builds exercise virtual sources, macro subpaths, and failure cleanup without relying on captured builder callbacks.
 */
import { expect, spyOn, test } from 'bun:test'
import { resolve } from 'node:path'

import { hasFileScope } from '@vanilla-extract/css/fileScope'

import { vanillaExtractBunPlugin } from '../src'
import { compileDev } from '../src/compiler'
import { CompilationError, WorkerPool } from '../src/workerPool'
import { compileOpts, FIXTURE_SHARED, fixturesDir, importGeneratedModule } from './test-helpers'

test('Bun.plugin returns a callable recipe and collects CSS in a fresh process', async () => {
  const result = Bun.spawn([process.execPath, resolve(fixturesDir, 'runtime.ts')], {
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 2500,
  })
  const [code, stderr] = await Promise.all([result.exited, result.stderr.text()])
  expect(code, stderr).toBe(0)
})

test('Bun inlines the published theme and CSS macros', async () => {
  const entry = resolve(fixturesDir, 'macros.ts')
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    minify: true,
    files: {
      [entry]: `
      import { token } from '@earthlings/vanilla-extract-plugin-bun/macros/theme' with { type: 'macro' }
      import { mixColors } from '@earthlings/vanilla-extract-plugin-bun/macros/css' with { type: 'macro' }
      export const color = mixColors(token({ brand: '#ff0000' }, 'brand'), '#0000ff', 0.5)
    `,
    },
  })
  const [output] = result.outputs
  if (!output) throw new Error('Missing macro entry point')
  const code = await output.text()
  expect(new Bun.Transpiler({ loader: 'js' }).scanImports(code)).toEqual([])
  const module = await importGeneratedModule<{ color: string }>(code)
  expect(module.color).toBe('#800080')
})

test('Bun.build compiles in-memory styles, imports, and environment overrides', async () => {
  const path = resolve(fixturesDir, 'memory.css.ts')
  const result = await Bun.build({
    entrypoints: [path],
    files: {
      [path]: new Blob([
        `import { style } from '@vanilla-extract/css'
        import { space } from './tokens.ts'
        export const demo = style({ color: import.meta.env.ACCENT, padding: space })`,
      ]),
      [resolve(fixturesDir, 'tokens.ts')]: Buffer.from("export const space = '17px'"),
    },
    plugins: [vanillaExtractBunPlugin({ env: { ACCENT: 'tomato' } })],
  })
  const css = await result.outputs.find((output) => output.path.endsWith('.css'))?.text()
  expect(css).toContain('memory_demo')
  expect(css).toContain('17px')
  expect(css).toMatch(/tomato|#ff6347/)
})

test('a failed build reports the source location and releases its own worker pool', async () => {
  using terminate = spyOn(WorkerPool.prototype, 'terminate')
  const entry = resolve(fixturesDir, 'invalid.css.ts')
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: 'export const invalid = ;' },
    plugins: [vanillaExtractBunPlugin({ identOption: 'short' })],
    throw: false,
  })
  expect(result.success).toBe(false)
  expect(terminate).toHaveBeenCalledTimes(1)
  const pool = new WorkerPool(1)
  try {
    const failure: unknown = await pool
      .bundle({
        ...compileOpts('invalid.css.ts', 'short'),
        files: { [entry]: 'export const invalid = ;' },
      })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CompilationError)
    if (!(failure instanceof CompilationError)) throw new Error('Expected a compilation error')
    expect(failure.buildLogs?.[0]?.line).toBe(1)
    expect(failure.buildLogs?.[0]?.file).toEndWith('invalid.css.ts')
    expect((await pool.compile(compileOpts(FIXTURE_SHARED))).styles[0]?.css).toContain('padding')
  } finally {
    pool.terminate()
  }
})

test('a throwing module leaves the runtime ready for the next file', async () => {
  const pool = new WorkerPool(1)
  try {
    const options = compileOpts('throws.css.ts')
    const failure: unknown = await compileDev(pool, {
      ...options,
      files: { [options.filePath]: "throw new Error('bad style')" },
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(hasFileScope()).toBe(false)
    const valid = await compileDev(pool, compileOpts(FIXTURE_SHARED))
    expect(valid.css).toContain(String(valid.exports['sharedBox']))
    expect(hasFileScope()).toBe(false)
  } finally {
    pool.terminate()
  }
})

test('Oxc diagnostics point to the transitive source before wrapping', async () => {
  const pool = new WorkerPool(1)
  try {
    const entry = compileOpts('entry.css.ts')
    const dep = resolve(fixturesDir, 'bad.css.ts')
    const error: unknown = await pool
      .compile({
        ...entry,
        files: {
          [entry.filePath]: "import './bad.css.ts'",
          [dep]: '// alpha\nexport const invalid = ;',
        },
      })
      .catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CompilationError)
    if (error instanceof CompilationError)
      expect(error.buildLogs?.[0]).toMatchObject({
        file: dep,
        line: 2,
        column: 24,
        lineText: 'export const invalid = ;',
      })
  } finally {
    pool.terminate()
  }
})
