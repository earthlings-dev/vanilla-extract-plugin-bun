import type * as Rule from './rule'
import { findVariable } from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

const MODE_AGGRESSIVE = 'aggressive' as const

export type OmitRedundantStyleMessageIds =
  'redundant' | 'redundantNeedsTypeInfo' | 'redundantSafe' | 'suggestUseStyle'

export type OmitRedundantStyleOptions = [RuleOptions?]

interface RuleOptions {
  allowTemplateWithExpressions?: boolean
  mode?: 'safe' | typeof MODE_AGGRESSIVE
  reportOnly?: boolean
  requireTypeInfoForFix?: boolean
}

const defaultOptions = {
  mode: 'safe',
  reportOnly: false,
  allowTemplateWithExpressions: false,
  requireTypeInfoForFix: false,
} as const satisfies Required<RuleOptions>

const getSingleArrayElement = (node: Rule.Expression) => {
  if (node.type !== 'ArrayExpression') return null
  if (node.elements.length !== 1) return null
  const [element] = node.elements
  if (!element || element.type === 'SpreadElement') return null
  return element
}

const isSafeStringLiteral = (node: Rule.Node) => {
  if (node.type === 'Literal') return typeof node.value === 'string'
  if (node.type === 'TemplateLiteral') return node.expressions.length === 0
  return false
}

const isTemplateWithExpressions = (node: Rule.Node) =>
  node.type === 'TemplateLiteral' && node.expressions.length > 0

const isPotentiallyStringExpression = (node: Rule.Expression) =>
  node.type !== 'ObjectExpression' &&
  node.type !== 'ArrayExpression' &&
  node.type !== 'FunctionExpression' &&
  node.type !== 'ArrowFunctionExpression' &&
  node.type !== 'ClassExpression'

// Bun passes the TypeScript syntax tree to local rules. An unannotated binding can hold a style object.
function hasStringAnnotation(sourceCode: Rule.SourceCode, node: Rule.Expression) {
  if (node.type !== 'Identifier') return false
  const declaration = findVariable(sourceCode, node)?.defs[0]?.node
  return (
    declaration?.type === 'VariableDeclarator' &&
    declaration.id.type === 'Identifier' &&
    declaration.id.typeAnnotation?.typeAnnotation.type === 'TSStringKeyword'
  )
}

function buildFix(
  canDropStyle: boolean,
  canWrapStyle: boolean,
  node: Rule.CallExpression,
  singleElementCode: string,
  calleeText: string,
): ((fixer: Rule.RuleFixer) => Rule.RuleFix) | undefined {
  if (canDropStyle) {
    return (fixer: Rule.RuleFixer) => fixer.replaceText(node, singleElementCode)
  }
  if (canWrapStyle) {
    return (fixer: Rule.RuleFixer) => fixer.replaceText(node, `${calleeText}(${singleElementCode})`)
  }
  return undefined
}

function buildSuggestions(
  reportOnly: boolean,
  canDropStyle: boolean,
  canWrapStyle: boolean,
  node: Rule.CallExpression,
  singleElementCode: string,
  calleeText: string,
) {
  if (reportOnly || canDropStyle || canWrapStyle) return
  return [
    {
      messageId: 'suggestUseStyle' as const,
      fix: (fixer: Rule.RuleFixer) => fixer.replaceText(node, `${calleeText}(${singleElementCode})`),
    },
  ]
}

function computeMessageId(
  canDropStyle: boolean,
  canWrapStyle: boolean,
  reportOnly: boolean,
  hasTypeInfo: boolean,
  requireTypeInfoForFix: boolean,
  singleElement: Rule.Expression,
): OmitRedundantStyleMessageIds {
  if (canDropStyle) return 'redundantSafe'
  const shouldExplainTypeInfo =
    !canWrapStyle &&
    !reportOnly &&
    !hasTypeInfo &&
    (requireTypeInfoForFix ||
      (!isSafeStringLiteral(singleElement) && isPotentiallyStringExpression(singleElement)))
  return shouldExplainTypeInfo ? 'redundantNeedsTypeInfo' : 'redundant'
}

export const omitRedundantStyle: Rule.RuleModule<OmitRedundantStyleMessageIds, OmitRedundantStyleOptions> = {
  meta: {
    type: 'problem',
    fixable: 'code',
    hasSuggestions: true,
    schema: [
      {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['safe', MODE_AGGRESSIVE] },
          reportOnly: { type: 'boolean' },
          allowTemplateWithExpressions: { type: 'boolean' },
          requireTypeInfoForFix: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      redundant: 'style() wrapping a single-element array is redundant.',
      redundantSafe: 'The element is a class name string. Remove the style wrapper.',
      redundantNeedsTypeInfo: 'Redundant array wrapper, but not auto-fixable without type info.',
      suggestUseStyle: 'Replace style([x]) with style(x) to remove the array wrapper.',
    },
  },
  create(context: Rule.RuleContext<OmitRedundantStyleMessageIds, OmitRedundantStyleOptions>) {
    const sourceCode = context.sourceCode
    const options = { ...defaultOptions, ...context.options[0] }
    const helpers = createRuleHelpers(sourceCode, { exactArgs: 1 })

    return {
      CallExpression(node: Rule.CallExpression) {
        if (!helpers.isStyleCall(node)) return

        const [firstArg] = node.arguments
        if (!firstArg || firstArg.type === 'SpreadElement') return

        const singleElement = getSingleArrayElement(firstArg)
        if (!singleElement) return

        if (sourceCode.getCommentsInside(node).length) {
          context.report({ node, messageId: 'redundant' })
          return
        }
        const singleElementCode = sourceCode.getText(singleElement)
        const calleeText = sourceCode.getText(node.callee)
        const hasTypeInfo =
          hasStringAnnotation(sourceCode, singleElement) ||
          (options.allowTemplateWithExpressions && isTemplateWithExpressions(singleElement))
        const canApplyFixes = !options.reportOnly && (!options.requireTypeInfoForFix || hasTypeInfo)
        const canDropStyle = canApplyFixes && (hasTypeInfo || isSafeStringLiteral(singleElement))
        const canWrapStyle = canApplyFixes && !canDropStyle && options.mode === MODE_AGGRESSIVE

        const messageId = computeMessageId(
          canDropStyle,
          canWrapStyle,
          options.reportOnly,
          hasTypeInfo,
          options.requireTypeInfoForFix,
          singleElement,
        )

        const fix = buildFix(canDropStyle, canWrapStyle, node, singleElementCode, calleeText)
        const suggest = buildSuggestions(
          options.reportOnly,
          canDropStyle,
          canWrapStyle,
          node,
          singleElementCode,
          calleeText,
        )

        context.report({
          node,
          messageId,
          ...(fix ? { fix } : {}),
          ...(suggest ? { suggest } : {}),
        })
      },
    }
  },
}
