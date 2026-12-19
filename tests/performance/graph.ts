/** Generate identical graphs for all engines. A single edited entry and a shared token have distinct costs. */
import { join } from 'node:path'
export async function graph(dir: string, count: number, labels = 8) {
  const write = (name: string, code: string) => Bun.write(join(dir, name), code)
  const ids = Array.from({ length: count }, (_, i) => i)
  const declarations = Array.from({ length: labels }, (_, i) => i)
  const component = (id: number, value: number) =>
    write(
      'part' + String(id) + '.css.ts',
      `import {style} from '@vanilla-extract/css'
 import {gap} from './tokens'
 ${declarations.map((n) => `export const item${id}_${n}=style({padding:gap,margin:${id + 1},borderRadius:${n + 1},width:${value}})`).join('\n')}`,
    )
  const token = (gap: number) => write('tokens.ts', 'export const gap=' + String(gap))
  await write('package.json', JSON.stringify({ name: 'style-graph', type: 'module' }))
  await token(11)
  await Promise.all(ids.map((i) => component(i, 108)))
  const entry = join(dir, 'index.ts')
  await write('index.ts', ids.map((i) => `export * from './part${i}.css.ts'`).join('\n'))
  return { entry, component, token }
}
