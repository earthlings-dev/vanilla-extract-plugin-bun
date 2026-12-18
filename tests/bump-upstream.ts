/**
 * Reproduce the pinned upstream checkout and one fixture worktree per installed vanilla-extract release.
 *
 * Resolve exact tags from installed manifests after checking the declared ranges. Multiple releases can share a commit, so keep the package name and version in each worktree directory.
 * Only `--refresh` follows the remote branch. The default preserves the parent gitlink. `--teardown` removes the managed worktrees and leaves the submodule intact.
 * Use relative Git metadata so moving the parent checkout preserves the worktree links. A mismatched or dirty checkout requires inspection before removal.
 */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'

import pkg from '../package.json'

const root = resolve(import.meta.dir, '..')
const vendor = resolve(root, 'vendor')
const upstream = resolve(vendor, 'vanilla-extract')
const prefix = 'vanilla-extract--'

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(['git', ...args], { cwd, stderr: 'inherit' })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed with status ${result.exitCode}`)
  return result.stdout.toString().trim()
}

function releaseTags() {
  const packages = { ...pkg.dependencies, ...pkg.devDependencies }
  const tags = new Map<string, string>()
  for (const [name, range] of Object.entries(packages)) {
    if (!name.startsWith('@vanilla-extract/')) continue
    const manifest = Bun.resolveSync(`${name}/package.json`, root)
    const version: unknown = (require(manifest) as { version: unknown }).version
    if (typeof version !== 'string' || !Bun.semver.satisfies(version, range)) {
      throw new Error(`Run bun install to resolve ${name} at ${range}`)
    }
    tags.set(`${prefix}${name.slice('@vanilla-extract/'.length)}-${version}`, `${name}@${version}`)
  }
  return tags
}

function sync(teardown: boolean, refresh: boolean) {
  if (!teardown) {
    console.log(
      refresh ? 'Refreshing vanilla-extract from origin' : 'Checking out the pinned vanilla-extract revision',
    )
    git(
      root,
      'submodule',
      'update',
      '--init',
      '--recursive',
      ...(refresh ? ['--remote', '--merge'] : []),
      'vendor/vanilla-extract',
    )
    if (refresh) {
      console.log('Fetching vanilla-extract release tags')
      git(upstream, 'fetch', '--tags', 'origin')
    }
  }
  const desired = teardown ? new Map<string, string>() : releaseTags()
  const existing = new Set(readdirSync(vendor).filter((dir) => dir.startsWith(prefix)))
  for (const [dir, tag] of desired) {
    const commit = git(upstream, 'rev-parse', '--verify', `refs/tags/${tag}^{commit}`)
    if (!existing.has(dir)) {
      console.log(`Checking out ${tag} in vendor/${dir}`)
      git(upstream, 'worktree', 'add', '--relative-paths', '--detach', `../${dir}`, commit)
    }
    if (git(resolve(vendor, dir), 'rev-parse', 'HEAD') !== commit)
      throw new Error(`vendor/${dir} differs from ${tag}`)
    console.log(`Verified ${tag} at ${commit.slice(0, 12)}`)
  }
  for (const dir of existing) {
    if (desired.has(dir)) continue
    console.log(`Removing obsolete worktree vendor/${dir}`)
    git(upstream, 'worktree', 'remove', `../${dir}`)
  }
  console.log(`Verified ${desired.size} release worktrees`)
}

sync(Bun.argv.includes('--teardown'), Bun.argv.includes('--refresh'))
