/**
 * Describe the part of Bun's ESLint plugin API used by the local rules.
 *
 * Each visitor narrows its node before reading syntax-specific fields. A rule that needs more information should extend the relevant node and test it through Bun's linter.
 * The scope API supplies bindings and reads. It cannot prove an expression's inferred TypeScript type.
 *
 * @module eslint/rule
 */
export interface Identifier {
  type: 'Identifier'
  name: string
  typeAnnotation?: { typeAnnotation: { type: string } }
}

export interface ImportSpecifier {
  type: 'ImportSpecifier'
  parent: { type: 'ImportDeclaration'; source: { value: string } }
  imported: Identifier | Literal
  local: Identifier
}

export interface VariableDeclarator {
  type: 'VariableDeclarator'
  parent: { type: 'VariableDeclaration'; parent: { type: string }; kind: string }
  id: Identifier | { type: 'ObjectPattern' | 'ArrayPattern' }
  init: Expression | null
}

export interface CallExpression {
  type: 'CallExpression'
  callee: Expression
  arguments: (Expression | SpreadElement)[]
}

export interface ExpressionStatement {
  type: 'ExpressionStatement'
  expression: Expression
}

export interface Literal {
  type: 'Literal'
  value: unknown
}
export interface SpreadElement {
  type: 'SpreadElement'
}
export interface ObjectExpression {
  type: 'ObjectExpression'
  properties: (Property | SpreadElement)[]
}
export interface Property {
  type: 'Property'
  key: Expression
  computed: boolean
  value: Expression
}
export interface TemplateLiteral {
  type: 'TemplateLiteral'
  expressions: Expression[]
  quasis: { value: { raw: string } }[]
}
export interface BinaryExpression {
  type: 'BinaryExpression'
  operator: string
  left: Expression
  right: Expression
}

export type Expression =
  | Identifier
  | Literal
  | CallExpression
  | ObjectExpression
  | TemplateLiteral
  | BinaryExpression
  | { type: 'ArrayExpression'; elements: (Expression | SpreadElement | null)[] }
  | {
      type:
        | 'FunctionExpression'
        | 'ArrowFunctionExpression'
        | 'ClassExpression'
        | 'SequenceExpression'
        | 'MemberExpression'
        | 'ConditionalExpression'
    }

export type Node =
  Expression | VariableDeclarator | ImportSpecifier | ExpressionStatement | VariableDeclarator['id']

interface Variable {
  references: { isRead(): boolean }[]
  defs: { node: VariableDeclarator | ImportSpecifier }[]
}

interface Scope {
  upper: Scope | null
  set: Map<string, Variable>
}

export interface SourceCode {
  getCommentsInside(node: Node): unknown[]
  getScope(node: Node): Scope
  getText(node: Node): string
}

/** Stop at the closest declaration. A local variable can shadow a named import in an enclosing scope. */
export function findVariable(source: SourceCode, id: Identifier): Variable | undefined {
  for (let scope: Scope | null = source.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name)
    if (variable) return variable
  }
  return undefined
}

export interface RuleFix {
  range: [number, number]
  text: string
}
export interface RuleFixer {
  replaceText(node: Node, text: string): RuleFix
}
type Fix = (fixer: RuleFixer) => RuleFix

export interface RuleContext<Message extends string, Options extends unknown[]> {
  filename: string
  sourceCode: SourceCode
  options: Options
  report(report: {
    node: Node
    messageId: Message
    data?: Record<string, string>
    fix?: Fix
    suggest?: { messageId: Message; fix: Fix }[]
  }): void
}

interface Visitors {
  ImportSpecifier?(node: ImportSpecifier): void
  CallExpression?(node: CallExpression): void
  VariableDeclarator?(node: VariableDeclarator): void
  ExpressionStatement?(node: ExpressionStatement): void
}

export interface RuleModule<Message extends string, Options extends unknown[] = []> {
  meta: {
    type: 'problem' | 'suggestion'
    schema: unknown[]
    messages: Record<Message, string>
    fixable?: 'code'
    hasSuggestions?: boolean
  }
  create(context: RuleContext<Message, Options>): Visitors
}
