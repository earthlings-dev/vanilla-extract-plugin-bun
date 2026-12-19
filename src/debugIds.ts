/**
 * Locate vanilla-extract calls before Bun transpiles a style file.
 *
 * Oxc parses the original JS, JSX, TS, or TSX. Resolve the imported binding first, then visit module-level declarations, default exports, and nested object values.
 * Apply edits at the original string offsets. Reprinting the module would discard formatting and could change comments, macro attributes, and source positions.
 *
 * For an imported `style`, the initializer `const button = style({})` receives `"button"` as its second argument.
 * A property such as `const card = { header: style({}) }` receives `"card_header"`. A theme tuple uses its first binding.
 * An unrelated library can also export a function named `style`. Only bindings from the CSS and recipe packages are candidates.
 *
 * When mapping is enabled, a wrapper records the source line for the duration of the style call. This works for an explicit debug ID and for short identifiers as well.
 *
 * @module debugIds
 */
import { type CallExpression, type Expression, parseSync, type Program } from 'oxc-parser'

/** Zero-based source lines for the debug arguments inserted in a single file. */
export type SourceLineMap = Record<string, number>
/** One map per resolved input path. Debug names need only be unique within their own file. */
export type SourceLineMaps = Record<string, SourceLineMap>
/** Preserve the original module text except for the planned insertions. */
export interface DebugIdResult {
  /** Source ready for file-scope wrapping. Unrecognized calls retain their original arguments. */
  code: string
  /** Lines for labels inserted by this pass. Mapped builds also track call sites without a generated label. */
  sourceLineByDebugId: SourceLineMap
}

// Each limit includes the optional debug argument. Check overloads separately before inserting it.
const maxArgs = new Map<string, number>([
  ['style', 2],
  ['createTheme', 3],
  ['styleVariants', 3],
  ['createVar', 2],
  ['fontFace', 2],
  ['keyframes', 2],
  ['createContainer', 1],
  ['createViewTransition', 1],
  ['layer', 2],
  ['recipe', 2],
])

const globals = new Set([
  'globalStyle',
  'createGlobalTheme',
  'globalKeyframes',
  'globalFontFace',
  'globalLayer',
])

function api(owner: string, name: string) {
  if (owner === '@vanilla-extract/recipes') return name === 'recipe' ? name : undefined
  if (owner === '@vanilla-extract/css' && name !== 'recipe' && (maxArgs.has(name) || globals.has(name)))
    return name
  return undefined
}

// Only module-level expressions are eligible. Function parameters and block bindings cannot shadow these imports.
function resolveCalls(ast: Program) {
  const imports = new Map<string, string>()
  const namespaces = new Map<string, string>()
  for (const item of ast.body) {
    if (item.type !== 'ImportDeclaration' || item.importKind === 'type' || item.attributes.length) continue
    const owner = item.source.value
    for (const specifier of item.specifiers) {
      const local = specifier.local.name
      if (specifier.type === 'ImportNamespaceSpecifier') namespaces.set(local, owner)
      if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') continue
      const { imported } = specifier
      const name = api(owner, imported.type === 'Identifier' ? imported.name : imported.value)
      if (name) imports.set(local, name)
    }
  }
  return ({ callee }: CallExpression) => {
    if (callee.type === 'Identifier') return imports.get(callee.name)
    if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.optional) return
    const owner = namespaces.get(callee.object.name)
    if (!owner) return
    const key = callee.property
    if (!callee.computed && key.type === 'Identifier') return api(owner, key.name)
    if (key.type === 'Literal' && typeof key.value === 'string') return api(owner, key.value)
    return
  }
}

/**
 * An overloaded function can take a string label before the maximum arity. For example, `createTheme(tokens, name)` already has a label.
 * Leave ambiguous option values and spread arguments alone. Adding a parameter can change overload selection.
 */
function acceptsId({ arguments: args }: CallExpression, name: string) {
  const limit = maxArgs.get(name)
  if (!limit || args.length >= limit || args.some((arg) => arg.type === 'SpreadElement')) return false
  const last = args.at(-1)
  if (!last) return name === 'createVar' || name === 'layer' || limit === 1
  if (name === 'createVar' || name === 'layer' || (name === 'createTheme' && args.length === 2))
    return last.type === 'ObjectExpression'
  if (name === 'styleVariants' && args.length === 2)
    return (
      last.type === 'ArrowFunctionExpression' ||
      last.type === 'FunctionExpression' ||
      last.type === 'Identifier'
    )
  return true
}

/** Preserve the first parser diagnostic before the file-scope header shifts its coordinates. */
export class StyleParseError extends SyntaxError {
  constructor(
    readonly file: string,
    readonly line: number,
    readonly column: number,
    readonly lineText: string,
    message: string,
  ) {
    super(`${file}:${line}:${column} ${message}`)
    this.name = 'StyleParseError'
  }
}

interface TransformOptions {
  debug?: boolean
  sourcemap?: boolean
}

/**
 * Collect every eligible call before editing the string. Oxc uses UTF-16 offsets, including after multibyte characters.
 * Insert after the last argument so a trailing comma and any following comment keep their original order.
 *
 * @param source Original contents before file-scope wrapping.
 * @param filePath Source name used for syntax selection and errors.
 * @throws {@link StyleParseError} when the parser cannot unambiguously interpret the module.
 */
export function addDebugIds(
  source: string,
  filePath: string,
  { debug = true, sourcemap = false }: TransformOptions = {},
): DebugIdResult {
  const lang = filePath.endsWith('.tsx') ? 'tsx' : /\.jsx?$/.test(filePath) ? 'jsx' : 'ts'
  const parsed = parseSync(filePath, source, {
    lang,
    astType: 'ts',
    sourceType: 'module',
    showSemanticErrors: true,
  })
  const error = parsed.errors[0]
  if (error) {
    const offset = error.labels[0]?.start ?? 0
    const lines = source.slice(0, offset).split(/\r\n?|\n/)
    throw new StyleParseError(
      filePath,
      lines.length,
      (lines.at(-1)?.length ?? 0) + 1,
      source.split(/\r\n?|\n/)[lines.length - 1] ?? '',
      error.message,
    )
  }
  const program = parsed.program
  const resolveCall = resolveCalls(program)
  const edits: { offset: number; text: string }[] = []
  const lines = new Map<string, number>()
  let at = '__veAt'
  while (source.includes(at)) at += '_'
  let cursor = 0
  let line = 0
  let lineStart = 0
  let mapped = false
  function visit(expression: Expression | null, id?: string): void {
    if (!expression) return
    switch (expression.type) {
      case 'CallExpression': {
        if (expression.optional) return
        const name = resolveCall(expression)
        if (!name) return
        for (; cursor < expression.start; cursor++) {
          const char = source[cursor]
          if (
            char === '\n' ||
            (char === '\r' && source[cursor + 1] !== '\n') ||
            char === '\u2028' ||
            char === '\u2029'
          ) {
            line++
            lineStart = cursor + 1
          }
        }
        if (sourcemap) {
          mapped = true
          edits.push(
            { offset: expression.callee.start, text: `${at}(${line}, ` },
            { offset: expression.callee.end, text: `,${expression.start - lineStart})` },
          )
        }
        if (!id || !debug || !acceptsId(expression, name)) return
        const last = expression.arguments.at(-1)
        const offset = last?.end ?? expression.end - 1
        if (source[expression.end - 1] !== ')' || offset >= expression.end)
          throw new SyntaxError(`Invalid call span in ${filePath}`)
        edits.push({ offset, text: (last ? ', ' : '') + JSON.stringify(id) })
        lines.set(id, line)
        return
      }
      case 'ObjectExpression':
        for (const property of expression.properties) {
          if (property.type !== 'Property' || property.kind !== 'init' || property.method) continue
          const key = property.key
          const name =
            !property.computed && key.type === 'Identifier'
              ? key.name
              : key.type === 'Literal' && typeof key.value === 'string'
                ? key.value
                : undefined
          if (name !== undefined) visit(property.value, id && `${id}_${name}`)
        }
        return
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'TSTypeAssertion':
      case 'ParenthesizedExpression':
        visit(expression.expression, id)
    }
  }

  for (const item of program.body) {
    if (item.type === 'ExportDefaultDeclaration' && item.declaration.type !== 'TSInterfaceDeclaration')
      visit(item.declaration, 'default')
    if (item.type === 'ExpressionStatement' && sourcemap) visit(item.expression)
    const declaration = item.type === 'ExportNamedDeclaration' ? item.declaration : item
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const { id, init } of declaration.declarations) {
      const binding = id.type === 'ArrayPattern' ? id.elements[0] : id
      if (binding?.type === 'Identifier') visit(init, binding.name)
    }
  }

  const parts: string[] = []
  cursor = 0
  for (const edit of edits) {
    if (edit.offset < cursor) throw new SyntaxError(`Overlapping calls in ${filePath}`)
    parts.push(source.slice(cursor, edit.offset), edit.text)
    cursor = edit.offset
  }
  parts.push(source.slice(cursor))
  if (mapped) parts.push(`\nimport { at as ${at} } from 've:rule-location';`)
  return { code: parts.join(''), sourceLineByDebugId: Object.fromEntries(lines) }
}
