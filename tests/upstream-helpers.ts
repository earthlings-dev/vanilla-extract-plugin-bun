import { resolve } from 'node:path'

export const upstream = resolve(import.meta.dir, '../vendor/vanilla-extract')

/** These packages live inside the upstream pnpm workspace. */
export function fixtureAliases(root: string) {
  const dependency = resolve(root, 'fixtures/thirdparty/thirdparty-dep')
  return {
    '@fixtures/thirdparty-dep': resolve(dependency, 'index.mjs'),
    '@fixtures/thirdparty-dep-dep': resolve(dependency, 'thirdparty-dep-dep/index.mjs'),
  }
}
