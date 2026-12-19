/** Exercise the actual visitors in the coverage process. The CLI tests independently check Bun's scope resolution. */
import { expect, test } from 'bun:test'

import { parseSync } from 'oxc-parser'

import plugin from '../src/eslint-plugin'
import type { Node, RuleContext, RuleFixer, SourceCode } from '../src/eslint/rule'

type RuleName = keyof typeof plugin.rules
interface Span {
  start: number
  end: number
}
function span(node: Node): Span {
  if (
    !('start' in node) ||
    !('end' in node) ||
    typeof node.start !== 'number' ||
    typeof node.end !== 'number'
  )
    throw new Error('Missing parser positions')
  return { start: node.start, end: node.end }
}

/** Visit module declarations and calls. Nested scopes are covered by the native linter. */
function inspect(rule: RuleName, code: string) {
  const { program, comments, errors } = parseSync('input.ts', code)
  expect(errors).toEqual([])
  const scope: ReturnType<SourceCode['getScope']> = { set: new Map(), upper: null }
  const fixes: string[] = []
  const diagnostics: string[] = []
  const sourceCode: SourceCode = {
    getScope: () => scope,
    getText(node) {
      return code.slice(span(node).start, span(node).end)
    },
    getCommentsInside(node) {
      return comments.filter((comment) => comment.start >= span(node).start && comment.end <= span(node).end)
    },
  }
  const fixer: RuleFixer = {
    replaceText(node, text) {
      return { range: [span(node).start, span(node).end], text }
    },
  }
  const context: RuleContext<string, []> = {
    filename: 'input.ts',
    options: [],
    sourceCode,
    report({ messageId, fix, suggest }) {
      diagnostics.push(messageId)
      if (fix) fixes.push(fix(fixer).text)
      for (const item of suggest ?? []) fixes.push(item.fix(fixer).text)
    },
  }
  const visitor = plugin.rules[rule].create(context)
  function walk(value: unknown, parent?: object) {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) walk(item, parent)
      return
    }
    if (!('type' in value)) return
    Object.defineProperty(value, 'parent', { value: parent })
    const node = value as Node
    if (node.type === 'ImportSpecifier' || node.type === 'VariableDeclarator') {
      const id = node.type === 'ImportSpecifier' ? node.local : node.id
      if (id.type === 'Identifier') scope.set.set(id.name, { references: [], defs: [{ node }] })
    }
    switch (node.type) {
      case 'CallExpression':
        visitor.CallExpression?.(node)
        break
      case 'ImportSpecifier':
        visitor.ImportSpecifier?.(node)
        break
      case 'VariableDeclarator':
        visitor.VariableDeclarator?.(node)
        break
      case 'ExpressionStatement':
        visitor.ExpressionStatement?.(node)
        break
    }
    for (const child of Object.values(value)) walk(child, value)
  }
  walk(program)
  return { fixes, diagnostics }
}
const imports = "import {style as s,globalStyle} from '@vanilla-extract/css';"
test('rule visitors resolve module aliases and preserve comments', () => {
  expect(inspect('no-global-style-outside-css', imports).diagnostics).toEqual(['noGlobalOutsideCss'])
  expect(
    inspect('no-unused-style', imports + 's({});const local=s({});export const used=s({})').diagnostics,
  ).toEqual(['unusedStyleCall', 'unusedStyleExport'])
  expect(inspect('style-export-name', imports + 'export const styles=s({})').diagnostics).toEqual([
    'disallowedName',
  ])
  expect(inspect('no-single-style-object-array', imports + 's([{}]);s([/*keep*/{}])').fixes).toEqual([
    's({})',
  ])
  expect(
    inspect(
      'no-inline-theme-vars',
      imports + `s([{x:{color:'var(--x)'},y:[{z:'--y'}]}]);globalStyle('body',{color:'green'})`,
    ).diagnostics,
  ).toEqual(['noInlineThemeVar', 'noInlineThemeVar'])
})
test('rule visitors distinguish two composition forms and preserve undecidable overloads', () => {
  expect(
    inspect('prefer-style-array-composition', imports + "s({selectors:{[`&${a}`]:{},['&'+b]:{}}})").fixes,
  ).toEqual(['s([a, b])'])
  expect(
    inspect(
      'omit-redundant-style',
      imports + "const a:string='a';s([a]);s(['b']);s([external]);s([{}]);s([a,b])",
    ),
  ).toEqual({
    fixes: ['a', "'b'", 's(external)', 's({})'],
    diagnostics: ['redundantSafe', 'redundantSafe', 'redundantNeedsTypeInfo', 'redundant'],
  })
})
