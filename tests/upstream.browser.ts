/**
 * Compare Bun's output with upstream's unchanged Chromium images and font fixtures.
 * The first group uses standalone HTML. The React group runs each component once through server rendering and once through a browser root.
 * Both paths read actual emitted CSS, while the Next.js server, routing, and framework-managed asset transforms stay outside this harness.
 */
import { resolve } from 'node:path'

import { expect, type Page, test } from '@playwright/test'

import { extractRouteCss, injectCriticalCss, vanillaExtractBunPlugin } from '../src/index'
import { importGeneratedModule } from './test-helpers'
import { fixtureAliases, upstream } from './upstream-helpers'

const fontModule = resolve(upstream, 'tests/e2e/fonts.ts')
const { usePlatformAgnosticFonts } = (await import(fontModule)) as {
  usePlatformAgnosticFonts: (page: Page) => Promise<void>
}

for (const name of [
  'features',
  'layers',
  'low-level',
  'recipes',
  'sprinkles',
  'template-string-paths',
  'themed',
  'thirdparty',
]) {
  for (const minify of [false, true]) {
    test(`${name} in ${minify ? 'minified' : 'unminified'} HTML`, async ({ page }) => {
      const output = await Bun.build({
        entrypoints: [resolve(upstream, 'fixtures', name, 'index.html')],
        target: 'browser',
        compile: true,
        minify,
        plugins: [vanillaExtractBunPlugin({ root: upstream, aliases: fixtureAliases(upstream) })],
      })
      expect(output.outputs).toHaveLength(1)
      const [html] = output.outputs
      if (!html) throw new Error('Expected a standalone HTML bundle')
      const errors: Error[] = []
      page.on('pageerror', (error) => errors.push(error))
      await usePlatformAgnosticFonts(page)
      const url = 'http://localhost/index.html'
      await page.route(url, async (route) =>
        route.fulfill({ contentType: 'text/html', body: await html.text() }),
      )
      await page.goto(url)
      expect(errors).toEqual([])
      expect(await page.screenshot()).toMatchSnapshot(`${name}.png`)
    })
  }
}

const reactRoot = resolve(upstream, 'fixtures/next-16-app-pages-router/src')
const sharedRoutes = ['features', 'recipes', 'sprinkles']
const routes = [
  ...[...sharedRoutes, 'function-serializer', 'duplication-test'].map((name) => ({
    name,
    path: `app/${name}/page`,
  })),
  ...sharedRoutes.map((name) => ({ name, path: `pages/pages-router/${name}/index` })),
]

for (const { name, path } of routes) {
  test(`React SSR and client rendering of ${path}`, async ({ page }) => {
    await usePlatformAgnosticFonts(page)
    const errors: Error[] = []
    page.on('pageerror', (err) => errors.push(err))
    const entry = resolve(reactRoot, 'test-render.tsx')
    const url = 'http://localhost/'
    const render = async (client: boolean) => {
      const code = client
        ? 'import {createRoot} from "react-dom/client"; createRoot(document.getElementById("root")).render(<App />)'
        : 'import {renderToStaticMarkup} from "react-dom/server"; export default renderToStaticMarkup(<App />)'
      const build = await Bun.build({
        entrypoints: [entry],
        files: { [entry]: `import App from './${path}';${code}` },
        plugins: [vanillaExtractBunPlugin({ root: upstream })],
        target: client ? 'browser' : 'bun',
        metafile: true,
        minify: true,
      })
      const js = build.outputs.find((o) => o.path.endsWith('.js'))
      if (!js) throw new Error('Expected a React entry')
      const { css } = await extractRouteCss(build, entry)
      expect(css.length).toBeGreaterThan(0)
      const body = client
        ? '<div id="root"></div><script type="module" src="/client.js"></script>'
        : (await importGeneratedModule<{ default: string }>(js)).default
      if (client)
        await page.route(url + 'client.js', async (route) =>
          route.fulfill({ body: await js.text(), contentType: 'text/javascript' }),
        )
      const html = await injectCriticalCss(
        `<!doctype html><html><head></head><body>${body}</body></html>`,
        css,
      ).text()
      const routeUrl = url + (client ? 'client' : 'server')
      await page.route(routeUrl, (route) => route.fulfill({ body: html, contentType: 'text/html' }))
      await page.goto(routeUrl)
      if (client) await page.locator('#root > *').first().waitFor({ state: 'attached' })
      await page.evaluate('document.fonts.ready')
      expect(errors).toEqual([])
      expect(await page.screenshot()).toMatchSnapshot(`${name}.png`)
    }
    await render(false)
    await render(true)
  })
}
