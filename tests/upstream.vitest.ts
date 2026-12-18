/**
 * Run upstream assertions with this plugin handling the style imports that Vitest discovers.
 * The pre-load hook uses the upstream root and package identity so class names match the existing snapshots. DOM tests also need the emitted stylesheet.
 * The two Node-specific files are covered by the separate command in docs/upstream-testing.md.
 */
import { resolve } from 'node:path'

import { vanillaExtractBunPlugin } from '../src/index'
import { CSS_TS_FILTER, findPackageName } from '../src/utils'

const root = resolve(import.meta.dir, '../vendor/vanilla-extract')
const packageName = await findPackageName(resolve(root, 'package.json'))

export default {
  root,
  plugins: [
    {
      name: 'upstream-bun-styles',
      enforce: 'pre',
      async load(id: string) {
        if (!CSS_TS_FILTER.test(id)) return
        const result = await Bun.build({
          entrypoints: [id],
          target: 'browser',
          plugins: [vanillaExtractBunPlugin({ root, packageName, identOption: 'debug' })],
        })
        const entry = result.outputs.find((output) => output.path.endsWith('.js'))
        if (!entry) throw new Error(`No JavaScript emitted for ${id}`)
        const code = await entry.text()
        const css = result.outputs.find((output) => output.path.endsWith('.css'))
        if (!css) return code
        return `${code}\nif (typeof document !== "undefined") {
        const sheet = document.createElement("style")
        sheet.textContent = ${JSON.stringify(await css.text())}
        document.head.append(sheet)
      }`
      },
    },
  ],
  test: {
    // Vitest cannot see changes inside the Bun workers that compile the style modules.
    fsModuleCache: false,
    // These tests run upstream's Node VM evaluator. The Node command runs both files separately.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'packages/integration/src/processVanillaFile.test.ts',
      'packages/rollup-plugin/test/rollup-plugin.test.ts',
    ],
    maxWorkers: 4,
    update: false,
  },
}
