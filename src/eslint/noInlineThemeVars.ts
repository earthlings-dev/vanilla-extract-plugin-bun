import { AST_OBJECT_EXPRESSION, AST_SPREAD_ELEMENT } from './ast-nodes'
import type * as Rule from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

type MessageIds = 'noInlineThemeVar'

const isInlineVar = (value: string) => value.includes('var(--') || value.startsWith('--')

const collectObjectExpressions = (node: Rule.Expression): Rule.ObjectExpression[] => {
  if (node.type === AST_OBJECT_EXPRESSION) return [node]
  if (node.type === 'ArrayExpression') {
    return node.elements.flatMap((element) => {
      if (!element || element.type === AST_SPREAD_ELEMENT) return []
      return collectObjectExpressions(element)
    })
  }
  return []
}

const walkArrayElements = (
  elements: (null | Rule.Expression | Rule.SpreadElement)[],
  onLiteral: (literal: Rule.Literal) => void,
) => {
  for (const element of elements) {
    if (!element || element.type === AST_SPREAD_ELEMENT) continue
    if (element.type === AST_OBJECT_EXPRESSION) {
      walkObjectExpression(element, onLiteral)
    }
  }
}

const walkObjectExpression = (node: Rule.ObjectExpression, onLiteral: (literal: Rule.Literal) => void) => {
  for (const property of node.properties) {
    if (property.type !== 'Property') continue
    const value = property.value
    if (value.type === 'Literal' && typeof value.value === 'string') {
      onLiteral(value)
      continue
    }
    if (value.type === AST_OBJECT_EXPRESSION) {
      walkObjectExpression(value, onLiteral)
      continue
    }
    if (value.type === 'ArrayExpression') {
      walkArrayElements(value.elements, onLiteral)
    }
  }
}

export const noInlineThemeVars: Rule.RuleModule<MessageIds> = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      noInlineThemeVar:
        'Avoid inline theme variable strings; use createTheme/createThemeContract references instead.',
    },
  },
  create(context: Rule.RuleContext<MessageIds, []>) {
    const helpers = createRuleHelpers(context.sourceCode, { minArgs: 1 })

    const isGlobalStyleCall = (node: Rule.CallExpression) =>
      node.callee.type === 'Identifier' &&
      helpers.isImportedIdentifier(node.callee, 'globalStyle') &&
      node.arguments.length >= 2

    return {
      CallExpression(node: Rule.CallExpression) {
        const objectExpressions: Rule.ObjectExpression[] = []
        if (helpers.isStyleCall(node)) {
          const [firstArg] = node.arguments
          if (firstArg && firstArg.type !== AST_SPREAD_ELEMENT) {
            objectExpressions.push(...collectObjectExpressions(firstArg))
          }
        } else if (isGlobalStyleCall(node)) {
          const [, styleArg] = node.arguments
          if (styleArg && styleArg.type !== AST_SPREAD_ELEMENT && styleArg.type === AST_OBJECT_EXPRESSION) {
            objectExpressions.push(styleArg)
          }
        } else {
          return
        }

        for (const objectExpression of objectExpressions) {
          walkObjectExpression(objectExpression, (literal) => {
            if (!isInlineVar(literal.value as string)) return
            context.report({
              node: literal,
              messageId: 'noInlineThemeVar',
            })
          })
        }
      },
    }
  },
}
