/**
 * Verify the argument selected by the import binding, including aliases and unrelated functions with identical syntax.
 * Each successful transformation is parsed again and replayed. An extra argument on replay can change the overload even if the first output looked correct.
 * The fixture variants move calls across filenames, syntax modes, line endings, and comments while retaining the same binding contract.
 */
import { expect, test } from 'bun:test'

import { type Expression, parseSync } from 'oxc-parser'

import { addDebugIds, StyleParseError } from '../src/debugIds'

const css = '@vanilla-extract/css'
const recipes = '@vanilla-extract/recipes'

// Inspect the actual arguments after the edit, including the untouched calls.
function inspect(source: string, path = 'example.css.ts') {
  const { code, sourceLineByDebugId } = addDebugIds(source, path)
  const parsed = parseSync(path, code)
  expect(parsed.errors).toEqual([])
  expect(addDebugIds(code, path).sourceLineByDebugId).toEqual({})
  expect(addDebugIds(code, path).code).toBe(code)
  const calls: Record<string, unknown[]> = {}
  function read(expression: Expression | null, key: string): void {
    if (!expression) return
    if (expression.type === 'CallExpression') {
      calls[key] = expression.arguments.map((arg) => (arg.type === 'Literal' ? arg.value : arg.type))
    } else if (expression.type === 'ObjectExpression') {
      for (const property of expression.properties) {
        if (property.type !== 'Property' || property.method) continue
        const name =
          property.key.type === 'Identifier'
            ? property.key.name
            : property.key.type === 'Literal'
              ? String(property.key.value)
              : undefined
        if (name) read(property.value, key + '.' + name)
      }
    } else if (
      expression.type === 'TSAsExpression' ||
      expression.type === 'TSSatisfiesExpression' ||
      expression.type === 'ParenthesizedExpression'
    )
      read(expression.expression, key)
  }
  for (const item of parsed.program.body) {
    if (item.type === 'ExportDefaultDeclaration' && item.declaration.type !== 'TSInterfaceDeclaration')
      read(item.declaration, 'default')
    const decl = item.type === 'ExportNamedDeclaration' ? item.declaration : item
    if (decl?.type === 'VariableDeclaration') {
      for (const variable of decl.declarations) {
        const id = variable.id.type === 'ArrayPattern' ? variable.id.elements[0] : variable.id
        if (id?.type === 'Identifier') read(variable.init, id.name)
      }
    }
  }
  return {
    calls,
    lines: sourceLineByDebugId,
    comments: parsed.comments,
    imports: parsed.module.staticImports,
  }
}

test.each([
  ['createVar', ''],
  ['createContainer', ''],
  ['createViewTransition', ''],
  ['style', '{}'],
  ['createVar', '{}'],
  ['layer', ''],
  ['layer', '{}'],
  ['styleVariants', '{}'],
  ['styleVariants', '{}, x=>x'],
  ['recipe', '{}'],
  ['createTheme', '{}'],
  ['createTheme', 'vars, {}'],
  ['fontFace', '{}'],
  ['keyframes', '{}'],
])('adds the debug argument to %s(%s)', (name, args) => {
  const { calls, lines } = inspect(`import { ${name} } from '${name === 'recipe' ? recipes : css}'
export const label = ${name}(${args})`)
  expect(calls['label']?.at(-1)).toBe('label')
  expect(lines).toEqual({ label: 1 })
})

test.each([
  "style({}, 'existing')",
  "createTheme(vars, {}, 'existing')",
  "createTheme({}, 'existing')",
  "createVar('existing')",
  "layer('name')",
  "styleVariants({}, 'name')",
  'style(...values)',
  'createGlobalTheme({})',
  'createGlobalThemeContract({})',
  'createThemeContract({})',
  'globalKeyframes({})',
  'globalLayer({})',
  'globalFontFace({})',
])('preserves %s', (call) => {
  const source = `import { ${call.split('(')[0]} } from '${css}'; const x=${call}`
  expect(addDebugIds(source, 'module.css.ts')).toEqual({ code: source, sourceLineByDebugId: {} })
})

test.each(['one.css.ts', 'nested/two.css.tsx', 'moved.css.mjs'])(
  'resolves bindings across reordered imports in %s',
  (path) => {
    for (const swap of [true, false]) {
      const source = `// 🦊
const a = box({}, /* keep */)
const b = style({})
import { style as box } from '${swap ? css : 'other'}'
import { style } from '${swap ? 'other' : css}'
import { tokens } from './tokens' with { type: "macro" }
export default tokens("red")`.replaceAll('\n', '\r\n')
      const { calls, lines, comments, imports } = inspect(source, path)
      expect(calls).toEqual({
        a: swap ? ['ObjectExpression', 'a'] : ['ObjectExpression'],
        b: swap ? ['ObjectExpression'] : ['ObjectExpression', 'b'],
        default: ['red'],
      })
      expect(lines).toEqual(swap ? { a: 1 } : { b: 2 })
      expect(comments.map((c) => c.value.trim())).toEqual(['🦊', 'keep'])
      expect(imports.at(-1)?.moduleRequest.value).toBe('./tokens')
    }
  },
)

test('tracks nested properties, array destructuring, aliases, and default exports', () => {
  const { calls, lines } = inspect(
    `

/* 😀 */ import * as ve from '${css}'

export const s = { card: { 'header': (ve.style({}) as string) }, btn: ve['style']({}) } satisfies Styles
export const [theme, vars] = ve.createTheme({})
const color = ve.createVar(), other=ve.style({})
export default ve.style({color:'red'})
const element=<span />`,
    'component.css.tsx',
  )
  expect(calls['s.card.header']).toEqual(['ObjectExpression', 's_card_header'])
  expect(calls['s.btn']).toEqual(['ObjectExpression', 's_btn'])
  expect(calls['theme']).toEqual(['ObjectExpression', 'theme'])
  expect(calls['default']).toEqual(['ObjectExpression', 'default'])
  expect(lines).toEqual({ s_card_header: 4, s_btn: 4, theme: 5, color: 6, other: 6, default: 7 })
})

test.each([
  'const x = 42, y = other({})',
  'const x = style({})',
  'function style(){}; const x=style({})',
  'import type {style} from "@vanilla-extract/css";const x=style({})',
  'import { type style } from "@vanilla-extract/css";const x=style({})',
  'import {style} from "@vanilla-extract/recipes";const x=style({})',
  'import {style} from "@vanilla-extract/css";function f(style){const x=style({})}',
  'import {style} from "@vanilla-extract/css";const { x } = {x:style({})}',
  'const x="const y = style({})"',
  'const x=`style({})`',
  '/* const x=style({}) */ const y=42',
  'const x=(getStyleFn())({})',
])('preserves unrelated syntax in %s', (source) => {
  expect(addDebugIds(source, 'module.css.ts')).toEqual({ code: source, sourceLineByDebugId: {} })
})

test('reports conflicting imports and malformed syntax at the original file', () => {
  const file = 'invalid.css.ts'
  for (const source of [
    `import {style} from '${css}';import {style} from 'other';const x=style({})`,
    '// 🦊\nexport const bad = ;',
  ]) {
    expect(() => addDebugIds(source, file)).toThrow(StyleParseError)
  }
})
