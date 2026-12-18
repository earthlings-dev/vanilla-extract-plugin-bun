import type * as Rule from './rule'
import { findVariable } from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

type MessageIds = 'unusedStyleCall' | 'unusedStyleExport'

export const noUnusedStyle: Rule.RuleModule<MessageIds> = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unusedStyleCall: 'style() call is unused. Assign it to a variable or export it.',
      unusedStyleExport: 'style() result is never used in this module.',
    },
  },
  create(context: Rule.RuleContext<MessageIds, []>) {
    const sourceCode = context.sourceCode
    const helpers = createRuleHelpers(sourceCode)

    const isExportedDeclaration = (node: Rule.VariableDeclarator) =>
      node.parent?.type === 'VariableDeclaration' && node.parent.parent?.type === 'ExportNamedDeclaration'

    const isUnusedLocalVariable = (node: Rule.VariableDeclarator) => {
      if (node.id.type !== 'Identifier') return false
      const variable = findVariable(sourceCode, node.id)
      if (!variable) return false
      return !variable.references.some((ref) => ref.isRead())
    }

    return {
      ExpressionStatement(node: Rule.ExpressionStatement) {
        if (node.expression.type !== 'CallExpression') return
        if (!helpers.isStyleCall(node.expression)) return
        context.report({
          node,
          messageId: 'unusedStyleCall',
        })
      },
      VariableDeclarator(node: Rule.VariableDeclarator) {
        if (node.init?.type !== 'CallExpression') return
        if (!helpers.isStyleCall(node.init)) return
        if (isExportedDeclaration(node)) return
        if (!isUnusedLocalVariable(node)) return

        context.report({
          node: node.id,
          messageId: 'unusedStyleExport',
        })
      },
    }
  },
}
