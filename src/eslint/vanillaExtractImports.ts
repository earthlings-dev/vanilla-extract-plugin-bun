/**
 * Resolve a call's binding through Bun's lint scope chain.
 * Import aliases keep the original exported name. A local binding with the same spelling takes precedence inside its own scope.
 * Each rule supplies its own argument-count constraints so one rule's fix cannot change another overload.
 */
import type { CallExpression, Identifier, SourceCode } from './rule'
import { findVariable } from './rule'

export const VANILLA_EXTRACT_SOURCE = '@vanilla-extract/css'

export function createRuleHelpers(sourceCode: SourceCode, opts?: { exactArgs?: number; minArgs?: number }) {
  function isImportedIdentifier(id: Identifier, name: string) {
    const node = findVariable(sourceCode, id)?.defs[0]?.node
    return (
      node?.type === 'ImportSpecifier' &&
      node.parent.source.value === VANILLA_EXTRACT_SOURCE &&
      node.imported.type === 'Identifier' &&
      node.imported.name === name
    )
  }
  return {
    isImportedIdentifier,
    isStyleCall(node: CallExpression) {
      if (node.callee.type !== 'Identifier' || !isImportedIdentifier(node.callee, 'style')) return false
      if (opts?.exactArgs !== undefined) return node.arguments.length === opts.exactArgs
      return node.arguments.length >= (opts?.minArgs ?? 0)
    },
  }
}
