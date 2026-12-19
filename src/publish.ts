/**
 * Build the next release beside its destination. A failed write or bytecode invocation leaves the
 * live tree untouched. Serialize the final directory swap across concurrent publishers.
 */
import { cp, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { prepareAsset } from './compression'
import type { StyleRevision } from './session'

const inventory = '.ve-outputs.json'
/** Empty discovery removes the last release only if this publisher owns it. */
export async function clearRelease(outdir: string) {
  if (await Bun.file(join(outdir, inventory)).exists()) await publish(outdir, new Map(), [], {})
}
async function existing(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    return undefined
  })
}
async function validateOutput(outdir: string, file: string) {
  const path = relative(outdir, file)
  if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep))
    throw new Error('Output must stay inside outdir')
  let current = outdir
  for (const segment of path.split(sep)) {
    current = join(current, segment)
    const info = await existing(current)
    if (info?.isSymbolicLink()) throw new Error('Output crosses a symbolic link at ' + path)
  }
}

/** Remove only files owned by the previous release, preserving unrelated consumer files. */
async function prune(dir: string) {
  const manifest = join(dir, inventory)
  await validateOutput(dir, manifest)
  if (!(await Bun.file(manifest).exists())) return
  const files: unknown = await Bun.file(manifest).json()
  if (!Array.isArray(files)) throw new Error('Invalid output inventory')
  for (const file of files) {
    if (typeof file !== 'string') throw new Error('Invalid output filename')
    const path = resolve(dir, file)
    await validateOutput(dir, path)
    await rm(path, { force: true })
  }
}

interface PublishOptions {
  bytecodeCache?: boolean
  precompress?: boolean
  minify?: boolean
}

async function stage(
  dir: string,
  outdir: string,
  files: Map<string, string | Blob>,
  entries: string[],
  options: PublishOptions,
) {
  const published: string[] = []
  async function write(path: string, source: Blob | string | Uint8Array) {
    await validateOutput(dir, path)
    await Bun.write(path, source)
    published.push(relative(dir, path))
  }
  for (const [file, source] of files) {
    const path = resolve(dir, relative(outdir, file))
    await write(path, source)
    if (options.precompress && /\.(?:js|css)$/.test(path)) {
      const asset = prepareAsset(await Bun.file(path).bytes(), Bun.file(path).type, true)
      if (asset.br) await write(path + '.br', asset.br)
      if (asset.gzip) await write(path + '.gz', asset.gzip)
    }
  }
  if (options.bytecodeCache) {
    const bytecode = await Bun.build({
      entrypoints: entries.map((file) => resolve(dir, relative(outdir, file))),
      root: dir,
      target: 'bun',
      bytecode: true,
      minify: options.minify ?? false,
    })
    for (const output of bytecode.outputs) await write(join(dir, 'bytecode', output.path), output)
  }
  await Bun.write(join(dir, inventory), JSON.stringify(published))
}

/** Exchange complete directories and restore the previous one if the second rename fails. */
export async function publish(
  outdir: string,
  files: Map<string, string | Blob>,
  entries: string[],
  options: PublishOptions,
  revision?: StyleRevision,
) {
  for (const file of files.keys()) await validateOutput(outdir, file)
  const parent = dirname(outdir)
  await mkdir(parent, { recursive: true })
  const lock = outdir + '.ve-lock'
  await mkdir(lock)
  let workspace: string | undefined
  let restore = false
  try {
    workspace = await mkdtemp(join(parent, '.' + basename(outdir) + '-'))
    const next = join(workspace, 'next')
    const previous = join(workspace, 'previous')
    const present = await existing(outdir)
    if (present) {
      if (present.isSymbolicLink()) throw new Error('Refusing to replace a linked output directory')
      if (!present.isDirectory()) throw new Error('Expected an output directory')
      await cp(outdir, next, { recursive: true, verbatimSymlinks: true })
      await prune(next)
    } else await mkdir(next)
    await stage(next, outdir, files, entries, options)
    await revision?.verify()
    if (present) {
      await rename(outdir, previous)
      restore = true
    }
    try {
      await rename(next, outdir)
      restore = false
    } catch (error) {
      if (restore) {
        try {
          await rename(previous, outdir)
          restore = false
        } catch (rollback) {
          throw new AggregateError(
            [error, rollback],
            'Publication failed. Recover the previous release from ' + basename(workspace) + '/previous',
            { cause: rollback },
          )
        }
      }
      throw error
    }
  } finally {
    try {
      if (!restore && workspace) await rm(workspace, { recursive: true, force: true })
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
  }
}
