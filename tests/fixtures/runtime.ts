import { CssStore, getCss, vanillaExtractBunPlugin } from '../../src'
const store = new CssStore()
const plugin = vanillaExtractBunPlugin({ store })
await Bun.plugin(plugin)
try {
  const { chipRecipe } = await import('./recipe.css')
  if (!chipRecipe({ color: 'primary' }) || !store.css().includes('inline-flex') || getCss())
    throw new Error('Expected a callable recipe and isolated CSS')
} finally {
  plugin.dispose()
}
