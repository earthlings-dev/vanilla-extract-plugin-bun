import type * as Rule from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

type MessageIds = 'disallowedName'

type RuleOptions = [
  {
    disallowedNames?: string[]
  }?,
]

const defaultDisallowedNames = [
  'style',
  'styles',
  'class',
  'classes',
  'className',
  'classNames',
  'css',
  'stylesheet',
  'theme',
]

export const styleExportName: Rule.RuleModule<MessageIds, RuleOptions> = {
  meta: {
    type: 'suggestion',
    schema: [
      {
        type: 'object',
        properties: {
          disallowedNames: {
            type: 'array',
            items: { type: 'string' },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      disallowedName: 'Exported style identifier "{{name}}" is too generic. Use a descriptive name.',
    },
  },
  create(context: Rule.RuleContext<MessageIds, RuleOptions>) {
    const options = context.options[0]
    const disallowed = new Set(
      (options?.disallowedNames ?? defaultDisallowedNames).map((name: string) => name.toLowerCase()),
    )
    const helpers = createRuleHelpers(context.sourceCode)

    return {
      VariableDeclarator(node: Rule.VariableDeclarator) {
        if (node.id.type !== 'Identifier') return
        if (node.init?.type !== 'CallExpression') return
        if (!helpers.isStyleCall(node.init)) return
        if (node.parent?.type !== 'VariableDeclaration') return
        if (node.parent.parent?.type !== 'ExportNamedDeclaration') return

        const name = node.id.name
        if (!disallowed.has(name.toLowerCase())) return

        context.report({
          node: node.id,
          messageId: 'disallowedName',
          data: { name },
        })
      },
    }
  },
}
