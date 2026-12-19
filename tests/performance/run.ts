/** Produce machine-readable qualified samples. Failed semantic checks prevent a timing from entering the report. */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

import { version as cssVersion } from '@vanilla-extract/css/package.json'

import { dependencies, version as pluginVersion } from '../../package.json'
import { StyleSession, vanillaExtractBunPlugin, WorkerPool } from '../../src'
import { importGeneratedModule } from '../test-helpers'
import { graph } from './graph'

const args = process.argv.slice(2)
function arg(key: string, defaultValue = '') {
  const i = args.indexOf('--' + key)
  if (i < 0) return defaultValue
  const value = args[i + 1]
  if (!value || value.startsWith('--')) throw new Error('Expected a value for ' + key)
  return value
}
function count(value: string) {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Expected a positive count')
  return n
}
const sizes = arg('sizes', '1,32,128,512').split(',').map(count)
const workers = arg('workers', '4').split(',').map(count)
const runs = count(arg('runs', '5'))
const native = args.includes('--native')
const compare = args.includes('--compare')
const engines = native ? ['debug', 'native'] : compare ? ['bun', 'esbuild', 'vite'] : ['bun']
const labels = count(arg('labels', native ? '32' : '8'))
const node = arg('node', '27.0.0-alpha.0.4.0')
const versions: Record<string, Record<string, string>> = {}
const samples: Record<string, number[]> = {}
const metrics: Record<string, { median: number; p95: number }> = {}
const start = performance.now()
function progress(text: string) {
  console.error(`[${Math.round(performance.now() - start)}ms] ${text}`)
}
function record(key: string, value: number) {
  assert(Number.isFinite(value) && value >= 0, key)
  ;(samples[key] ??= []).push(value)
}

async function check(output: string, expected: number) {
  let raw = 0,
    gzip = 0,
    br = 0
  let css = ''
  let names: string[] = []
  for (const file of new Bun.Glob('**/*.{css,js,mjs}').scanSync({ cwd: output, absolute: true })) {
    const bytes = await Bun.file(file).bytes()
    raw += bytes.length
    gzip += Bun.gzipSync(bytes).length
    br += brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length
    if (file.endsWith('.css')) css += new TextDecoder().decode(bytes)
    else
      names = Object.values(
        await importGeneratedModule<Record<string, string>>(new TextDecoder().decode(bytes)),
      )
  }
  assert.equal(names.length, expected)
  assert(/\bpadding:\s*11px\b/.test(css) && /\bwidth:\s*108px\b/.test(css))
  for (const name of names)
    assert.equal(css.includes('.' + name), true, 'Missing exported selector ' + String(name))
  return { raw, gzip, br }
}

async function cold(dir: string, engine: string, size: number, pool: number, measured: boolean) {
  const runtime = ['esbuild', 'vite'].includes(engine)
    ? ['fnm', 'exec', '--using=' + node, 'node']
    : [process.execPath]
  const output = join(dir, 'out')
  const before = performance.now()
  const child = Bun.spawn(
    [...runtime, resolve(import.meta.dir, 'target.ts'), engine, dir, output, String(pool)],
    {
      stdout: 'pipe',
      stderr: 'inherit',
      timeout: 180000,
      env: { ...process.env, NODE_ENV: 'production' },
    },
  )
  const [status, log] = await Promise.all([child.exited, child.stdout.text()])
  const wall = performance.now() - before
  assert.equal(status, 0, engine + ' failed ' + log)
  const result = JSON.parse(log.trim().split('\n').at(-1) ?? '') as {
    versions: Record<string, string>
    ms: number
    hostBytes: number
    workerBytes: number
  }
  if (runtime[0] === process.execPath)
    assert.equal(result.versions['revision'], Bun.revision, 'Bun changed during the benchmark')
  const prior = versions[engine]
  if (prior) assert.deepEqual(result.versions, prior, engine + ' changed during the benchmark')
  versions[engine] = result.versions
  const bytes = await check(output, size * labels)
  await rm(output, { recursive: true, force: true })
  if (measured) {
    const key = `${size}.${pool}.${engine}`
    for (const [name, value] of Object.entries({
      wallMs: wall,
      buildMs: result.ms,
      hostBytes: result.hostBytes,
      workerBytes: result.workerBytes,
      ...bytes,
    }))
      record(key + '.' + name, value)
  }
  return bytes
}

async function edits(dir: string, size: number, capacity: number) {
  const app = await graph(dir, size, labels)
  const pool = new WorkerPool(capacity, true)
  using session = new StyleSession({ pool })
  const plugin = vanillaExtractBunPlugin({ session, root: dir, identOption: 'short' })
  async function build(expected: number, value: number, metric?: string) {
    const previous = session.stats.compilations
    const before = performance.now()
    const output = await Bun.build({ entrypoints: [app.entry], minify: true, plugins: [plugin] })
    const elapsed = performance.now() - before
    assert.equal(session.stats.compilations - previous, expected)
    const css = await output.outputs.find((file) => file.path.endsWith('.css'))?.text()
    const property = metric === 'shared' ? 'padding' : 'width'
    const matches = css?.match(new RegExp('(?:^|[;{])' + property + ':' + String(value) + 'px(?:;|})'))
    assert(matches, `Missing changed ${property} of ${value}px`)
    if (metric) record(`${size}.${capacity}.edit.${metric}Ms`, elapsed)
  }
  try {
    await build(size, 108)
    for (let i = 1; i <= runs; i++) {
      await build(0, 107 + i, 'unchanged')
      await app.component(0, 108 + i)
      await build(1, 108 + i, 'leaf')
      await app.token(11 + i)
      await build(size, 11 + i, 'shared')
    }
  } finally {
    pool.terminate()
  }
}

async function replacements(dir: string, total: number) {
  const pool = new WorkerPool(1, true)
  const filePath = join(dir, 'replace.css.ts')
  const rss: number[] = []
  try {
    for (let i = 0; i < total; i++) {
      if (i % 500 === 0)
        progress(`Evaluating isolated graphs ${i + 1}–${Math.min(total, i + 500)} of ${total}`)
      const before = performance.now()
      const result = await pool.compile({
        filePath,
        packageName: 'graph',
        rootPath: dir,
        identOption: 'short',
        isolated: true,
        files: {
          [filePath]: `import {style} from '@vanilla-extract/css'
     if(globalThis.activated)throw new Error('Stale graph')
     globalThis.activated=true
     export const item=style({padding:${i + 1}})`,
        },
      })
      record('replacement.ms', performance.now() - before)
      assert(result.styles[0]?.css.includes(`padding: ${i + 1}px`))
      rss.push(pool.stats.workerBytes)
    }
    record(
      'replacement.workerGrowthBytes',
      Math.max(0, (rss.at(-1) ?? 0) - (rss[Math.floor(total / 4)] ?? 0)),
    )
    record('replacement.workerPeakBytes', Math.max(...rss))
    return rss
  } finally {
    pool.terminate()
  }
}

const directory = await mkdtemp(join(import.meta.dir, '.tmp-graph-'))
try {
  for (const size of sizes)
    for (const capacity of workers) {
      progress(`${size} modules, ${capacity} workers, ${engines.join(', ')}`)
      const dir = join(directory, String(size))
      await graph(dir, size, labels)
      for (let run = 0; run <= runs; run++) {
        progress(`${size} modules, round ${run}/${runs} (0 warms the caches)`)
        let ordinary: Awaited<ReturnType<typeof check>> | undefined
        for (const engine of run % 2 ? [...engines].reverse() : engines) {
          const bytes = await cold(dir, engine, size, capacity, run > 0)
          if (native && ordinary) assert.deepEqual(bytes, ordinary)
          ordinary = bytes
        }
      }
      if (!native && !compare) await edits(dir, size, capacity)
    }
  const graphs = count(arg('replacements', '200'))
  const memory = native || compare ? [] : await replacements(directory, graphs)
  for (const [key, values] of Object.entries(samples)) {
    const sorted = values.toSorted((a, b) => a - b)
    const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1] ?? 0
    metrics[key] = { median: percentile(0.5), p95: percentile(0.95) }
  }
  const workload = {
    protocol: 1,
    sizes,
    workers,
    runs,
    labels,
    engines,
    graphs,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model,
  }
  if (native) {
    const cwd = resolve(import.meta.dir, '../../native')
    const compiler = Bun.spawnSync(['rustc', '--version'], { cwd, stderr: 'inherit' })
    assert.equal(compiler.exitCode, 0)
    const lock = await Bun.file(join(cwd, 'Cargo.lock')).text()
    const parser = /name = "oxc_parser"\nversion = "([^"]+)"/.exec(lock)?.[1]
    assert(parser)
    versions['native'] = {
      ...versions['native'],
      rust: compiler.stdout.toString().trim(),
      parser,
      binary: Bun.hash(await Bun.file(join(cwd, 'labels.node')).bytes()).toString(36),
    }
  }
  const report = {
    workload,
    versions: {
      ...versions,
      bun: {
        ...versions['bun'],
        revision: Bun.revision,
        css: cssVersion,
        plugin: pluginVersion,
        parser: dependencies['oxc-parser'],
      },
    },
    metrics,
    samples,
    memory,
  }
  const baseline = arg('baseline')
  if (baseline) {
    const previous = (await Bun.file(baseline).json()) as typeof report
    assert.deepEqual(previous.workload, workload)
    for (const [key, value] of Object.entries(previous.metrics)) {
      const next = metrics[key]
      assert(next, 'Missing metric ' + key)
      if (next.median > value.median * 1.15 && next.median - value.median > (/ms$/i.test(key) ? 1 : 0)) {
        progress('Regression ' + key + ' ' + String(value.median) + ' -> ' + String(next.median))
        process.exitCode = 1
      }
    }
  }
  const output = arg('output')
  const json = JSON.stringify(report, null, 2)
  if (output) await writeFile(output, json + '\n', { flag: 'wx' })
  else console.log(json)
  progress('Completed ' + String(Object.keys(metrics).length) + ' measurements')
} finally {
  await rm(directory, { recursive: true, force: true })
}
