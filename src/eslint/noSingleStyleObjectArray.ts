import type * as Rule from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

type MessageIds = 'preferObject'

export const noSingleStyleObjectArray: Rule.RuleModule<MessageIds> = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    schema: [],
    messages: {
      preferObject: 'Use style({ ... }) instead of wrapping a single object in an array.',
    },
  },
  create(context: Rule.RuleContext<MessageIds, []>) {
    const sourceCode = context.sourceCode
    const helpers = createRuleHelpers(sourceCode, { exactArgs: 1 })

    return {
      CallExpression(node: Rule.CallExpression) {
        if (!helpers.isStyleCall(node)) return
        const [firstArg] = node.arguments
        if (firstArg?.type !== 'ArrayExpression') return
        if (firstArg.elements.length !== 1) return
        const [element] = firstArg.elements
        if (!element || element.type === 'SpreadElement') return
        if (element.type !== 'ObjectExpression') return

        const elementCode = sourceCode.getText(element)
        const calleeCode = sourceCode.getText(node.callee)

        context.report({
          node,
          messageId: 'preferObject',
          ...(!sourceCode.getCommentsInside(node).length && {
            fix: (fixer: Rule.RuleFixer) => fixer.replaceText(node, `${calleeCode}(${elementCode})`),
          }),
        })
      },
    }
  },
}
