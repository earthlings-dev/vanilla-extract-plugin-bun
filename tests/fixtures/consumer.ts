import { resolve } from 'node:path'

/**
 * Run this fixture as an application entry beside an installed package. It uses only public imports.
 * This catches missing files in the archive, a worker resolved from the wrong directory, and duplicate adapter state in an isolated dependency graph.
 */
import plugin, { CssStore } from '@earthlings/vanilla-extract-plugin-bun'
import { extractRouteCss, injectCriticalCss } from '@earthlings/vanilla-extract-plugin-bun/criticalCss'
import rules from '@earthlings/vanilla-extract-plugin-bun/eslint-plugin'
import { precompileDesignSystem } from '@earthlings/vanilla-extract-plugin-bun/precompile'

const entry = resolve(import.meta.dir, 'shared.css.ts')
const result = await Bun.build({
  entrypoints: [entry],
  target: 'browser',
  metafile: true,
  plugins: [plugin()],
})
const { css } = await extractRouteCss(result, entry)
const response = injectCriticalCss('<head></head>', css)
if (!(await response.text()).includes('padding'))
  throw new Error('The installed package emitted no padding rule')
if (Object.keys(rules.rules).length !== 7) throw new Error('The installed rule plugin is incomplete')
await precompileDesignSystem({
  rootPath: import.meta.dir,
  outdir: resolve(import.meta.dir, 'dist'),
  entries: [entry],
})
const standalone = (await import(resolve(import.meta.dir, 'dist/shared.css.js'))) as { sharedBox: string }
if (!(await Bun.file(resolve(import.meta.dir, 'dist/styles.css')).text()).includes(standalone.sharedBox))
  throw new Error('The precompiled class is missing from the stylesheet')
const store = new CssStore()
const runtime = plugin({ store })
try {
  await Bun.plugin(runtime)
  const live = await import('./shared.css')
  if (!store.css().includes(live.sharedBox))
    throw new Error('The installed runtime did not collect its class')
} finally {
  runtime.dispose()
}
