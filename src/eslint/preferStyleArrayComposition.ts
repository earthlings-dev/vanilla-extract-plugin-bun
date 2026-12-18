import { AST_OBJECT_EXPRESSION } from './ast-nodes'
import type * as Rule from './rule'
import { createRuleHelpers } from './vanillaExtractImports'

type MessageIds = 'preferArrayComposition' | 'suggestArrayComposition'

const isEmptyObjectExpression = (node: null | Rule.Node | undefined) =>
  node?.type === AST_OBJECT_EXPRESSION && node.properties.length === 0

const isSelectorsProperty = (node: Rule.Property) => {
  if (node.key.type === 'Identifier') return node.key.name === 'selectors'
  if (node.key.type === 'Literal') return node.key.value === 'selectors'
  return false
}

const isCompositionSelectorValue = (node: null | Rule.Node | undefined) => isEmptyObjectExpression(node)

/**
 * Extracts the class expression from a template literal selector key of the
 * form `` [`&${classRef}`] ``. Returns `null` if the template does not match.
 */
const parseTemplateLiteralKey = (key: Rule.TemplateLiteral): null | Rule.Expression => {
  if (key.expressions.length !== 1 || key.quasis.length !== 2) return null
  const [head, tail] = key.quasis
  if (!head || !tail) return null
  const headText = head.value.raw ?? ''
  const tailText = tail.value.raw ?? ''
  if (tailText !== '') return null
  if (headText !== '&') return null
  return key.expressions[0] ?? null
}

/**
 * Extracts the class expression from a binary expression selector key of the
 * form `'&' + classRef`. Returns `null` if the expression does not match.
 */
const parseBinaryExpressionKey = (key: Rule.BinaryExpression): null | Rule.Expression => {
  if (key.operator !== '+') return null
  if (key.left.type !== 'Literal' || typeof key.left.value !== 'string') return null
  const headText = key.left.value
  if (headText !== '&') return null
  if (key.right.type === 'SequenceExpression') return null
  return key.right
}

const parseSelectorKey = (node: Rule.Property): null | Rule.Expression => {
  if (!node.computed) return null
  const key = node.key

  if (key.type === 'TemplateLiteral') return parseTemplateLiteralKey(key)
  if (key.type === 'BinaryExpression') return parseBinaryExpressionKey(key)

  return null
}

/**
 * Validates that the first argument to `style()` is a selectors-only object
 * expression where every selector key is a composition pattern (`&` + classRef)
 * and every value is an empty object (`{}`). Returns the extracted class
 * expressions, or `null` if the argument does not match the pattern.
 */
const extractCompositionSelectors = (firstArg: Rule.Expression): null | Rule.Expression[] => {
  if (firstArg.type !== AST_OBJECT_EXPRESSION) return null

  const selectorsProperty = firstArg.properties.find(
    (property): property is Rule.Property => property.type === 'Property' && isSelectorsProperty(property),
  )
  if (!selectorsProperty) return null
  if (selectorsProperty.value.type !== AST_OBJECT_EXPRESSION) return null

  const otherProperties = firstArg.properties.filter((prop) => prop !== selectorsProperty)
  if (otherProperties.length > 0) return null

  const selectors = selectorsProperty.value.properties
  if (selectors.length === 0) return null

  const classExpressions: Rule.Expression[] = []
  for (const selector of selectors) {
    if (selector.type !== 'Property') return null
    if (!isCompositionSelectorValue(selector.value)) return null
    const classExpression = parseSelectorKey(selector)
    if (!classExpression) return null
    classExpressions.push(classExpression)
  }

  return classExpressions.length > 0 ? classExpressions : null
}

export const preferStyleArrayComposition: Rule.RuleModule<MessageIds> = {
  meta: {
    type: 'suggestion',
    hasSuggestions: true,
    schema: [],
    messages: {
      preferArrayComposition: 'Prefer style([classA, classB]) over selectors-only composition.',
      suggestArrayComposition: 'Replace selectors-only composition with style([classA, classB]).',
    },
  },
  create(context: Rule.RuleContext<MessageIds, []>) {
    const sourceCode = context.sourceCode
    const helpers = createRuleHelpers(sourceCode, { exactArgs: 1 })

    return {
      CallExpression(node: Rule.CallExpression) {
        if (!helpers.isStyleCall(node)) return
        const [firstArg] = node.arguments
        if (!firstArg || firstArg.type === 'SpreadElement') return

        const classExpressions = extractCompositionSelectors(firstArg)
        if (!classExpressions) return

        const classListText = classExpressions.map((expr) => sourceCode.getText(expr)).join(', ')
        const calleeText = sourceCode.getText(node.callee)
        const suggestionText = `${calleeText}([${classListText}])`

        context.report({
          node,
          messageId: 'preferArrayComposition',
          suggest: sourceCode.getCommentsInside(node).length
            ? []
            : [
                {
                  messageId: 'suggestArrayComposition',
                  fix: (fixer: Rule.RuleFixer) => fixer.replaceText(node, suggestionText),
                },
              ],
        })
      },
    }
  },
}
