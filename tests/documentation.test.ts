/**
 * Exercise the examples a consumer copies from the README. Extract the fenced code from Bun's Markdown parser so an edit to the guide changes the input to the test.
 * Validate internal links against rendered heading IDs and paths, including links between guides.
 */
import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { vanillaExtractBunPlugin } from '../src'
import { rootPath, uniqueOutdir } from './test-helpers'

const docs = ['README.md', ...new Bun.Glob('docs/*.md').scanSync({ cwd: rootPath })]
const guides = new Map<string, { ids: Set<string>; links: string[]; blocks: Map<string, string[]> }>()

for (const name of docs) {
  const path = resolve(rootPath, name)
  const source = await Bun.file(path).text()
  const ids = new Set<string>()
  const links: string[] = []
  const blocks = new Map<string, string[]>()
  let section = ''
  Bun.markdown.render(
    source,
    {
      heading(text, meta) {
        section = meta.id ?? text
        ids.add(section)
        return text
      },
      link(text, meta) {
        if (!meta.href.includes('://')) links.push(meta.href)
        return text
      },
      code(code, meta) {
        const key = section + '/' + (meta?.language ?? '')
        const examples = blocks.get(key) ?? []
        examples.push(code)
        blocks.set(key, examples)
        return code
      },
    },
    { headings: { ids: true }, tables: true },
  )
  guides.set(path, { ids, links, blocks })
}

test('links between guides resolve to real files and headings', () => {
  for (const [path, guide] of guides) {
    for (const href of guide.links) {
      const [file, fragment] = href.split('#')
      const destination = file ? resolve(dirname(path), file) : path
      expect(existsSync(destination), href).toBe(true)
      if (fragment) expect(guides.get(destination)?.ids.has(fragment), href).toBe(true)
    }
  }
})

function example(key: string, index = 0) {
  const block = guides.get(resolve(rootPath, 'README.md'))?.blocks.get(key)?.[index]
  if (!block) throw new Error(`README example missing for ${key}`)
  return block
}

test('the README button builds as a self-contained HTML document', async () => {
  const folder = uniqueOutdir('readme')
  try {
    const htmlPath = resolve(folder, 'index.html')
    await Bun.write(htmlPath, example('quick-start/html'))
    await Bun.write(resolve(folder, 'src/client.ts'), example('quick-start/ts', 1))
    await Bun.write(resolve(folder, 'src/button.css.ts'), example('quick-start/ts'))
    const result = await Bun.build({
      entrypoints: [htmlPath],
      compile: true,
      target: 'browser',
      minify: true,
      plugins: [vanillaExtractBunPlugin()],
    })
    expect(result.outputs).toHaveLength(1)
    const html = await result.outputs[0]?.text()
    expect(html).toContain('Save')
    expect(html).toContain('padding:')
    expect(html).not.toContain('./src/client.ts')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('the README macro example produces the declared color and spacing', async () => {
  const path = resolve(rootPath, 'src/badge.css.ts')
  const result = await Bun.build({
    entrypoints: [path],
    files: { [path]: example('compile-time-macros/ts') },
    plugins: [vanillaExtractBunPlugin()],
  })
  const css = await result.outputs.find((output) => output.path.endsWith('.css'))?.text()
  expect(css).toContain('8px')
  expect(css).toContain('#8874f2')
})
