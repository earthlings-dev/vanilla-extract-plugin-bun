/** Run from a private copy of the application. Solid's coordinator consumes the exact same
 * precompiled module and stylesheet for both graphs, including when embedding the application. */
import { buildApplication, loadApplication } from '@earthlings/solid-bun-plugin/application'
import { compileApplication } from '@earthlings/solid-bun-plugin/executable'
import { serveApplication } from '@earthlings/solid-bun-plugin/server'

import { precompileDesignSystem } from '../../src/precompile'

await precompileDesignSystem({ rootPath: 'src', entries: ['button.css.ts'], outdir: 'dist', minify: true })
const build = await buildApplication({
  client: './src/client.tsx',
  server: './src/server.tsx',
  conditions: ['solid'],
  packages: ['@solidjs/router'],
})
const mode = process.argv[2]
if (mode === 'jit' || mode === 'aot') {
  await compileApplication(build, { outfile: './dist/booking', aot: mode === 'aot' })
} else {
  const server = serveApplication(await loadApplication(build), { hostname: '127.0.0.1', port: 0 })
  console.log(server.url.href)
}
