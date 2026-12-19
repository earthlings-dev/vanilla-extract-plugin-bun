/** Type-check and run a packed consumer outside the checkout to prevent fallback to the developer's dependencies. */
import { expect, test } from 'bun:test'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { compilerOptions } from '../../tsconfig.json'
import { devDependencies } from '../solid/package.json'

const root = resolve(import.meta.dir, '../..')
async function bun(cwd: string, ...args: string[]) {
  const proc = Bun.spawn([process.execPath, ...args], {
    cwd,
    stderr: 'inherit',
    stdout: 'inherit',
    timeout: 60000,
  })
  expect(await proc.exited).toBe(0)
}

for (const version of ['1.4.5', '1.5.0'])
  test(
    'packed consumer with Bun ' + version + ' declarations',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 've-installed-'))
      try {
        await bun(root, 'pm', 'pack', '--filename', join(dir, 'plugin.tgz'), '--quiet')
        const solid = version === '1.5.0'
        await Bun.write(
          join(dir, 'package.json'),
          JSON.stringify({
            name: 've-installed',
            private: true,
            type: 'module',
            dependencies: {
              ...(solid && devDependencies),
              '@types/bun': version,
              '@vanilla-extract/css': '1.21.3',
              '@earthlings/vanilla-extract-plugin-bun': 'file:./plugin.tgz',
            },
          }),
        )
        await Bun.write(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*.ts'] }))
        for (const file of ['consumer.ts', 'shared.css.ts'])
          await copyFile(join(root, 'tests/fixtures', file), join(dir, file))
        await Bun.write(
          join(dir, 'entry.ts'),
          `
   import {buildStyleApplication} from '@earthlings/vanilla-extract-plugin-bun/application'
   import {registerVanillaExtract} from '@earthlings/vanilla-extract-plugin-bun/runtime'
   export {buildStyleApplication,registerVanillaExtract}
   ${solid ? "export {solid} from '@earthlings/solid-bun-plugin'" : ''}`,
        )
        await bun(dir, 'install', '--ignore-scripts')
        const tar = new Bun.Archive(await Bun.file(join(dir, 'plugin.tgz')).bytes())
        const contents = [...(await tar.files()).keys()].map((path) => path.replace(/^package\//, ''))
        expect(contents).toContain('src/application.ts')
        expect(contents).toContain('docs/applications.md')
        expect(contents).toContain('native/src/lib.rs')
        const allowed =
          /^(?:src\/.+\.ts|docs\/[^/]+\.md|native\/(?:Cargo\.lock|(?:Cargo|clippy|deny|rust-toolchain|rustfmt)\.toml|src\/[^/]+\.rs)|package\.json|LICENSE|README\.md)$/
        expect(contents.filter((name) => !allowed.test(name))).toEqual([])
        const pkg: unknown = await Bun.file(join(dir, 'node_modules/bun-types/package.json')).json()
        expect(pkg).toMatchObject({ version })
        await bun(dir, 'check')
        await bun(dir, 'consumer.ts')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    120000,
  )
