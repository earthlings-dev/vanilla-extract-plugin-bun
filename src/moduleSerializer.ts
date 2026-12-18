/**
 * Turn evaluated values into the JavaScript declarations needed by a consumer.
 *
 * String exports hold class names. Theme contracts contain nested arrays and objects. Recipes and sprinkles return functions decorated with instructions for recreating them.
 * The serializer imports each factory once, encodes its arguments, and calls it from the output module. An ordinary closure cannot cross this boundary.
 *
 * Export references form a dependency graph. Each declaration appears after the bindings it reads, including references inside nested values.
 * Class lists drop unused composition identifiers except inside factory arguments, where recipes can expose those identifiers through `classNames`.
 *
 * The bundler adds CSS and watch imports with {@link renderModule}. Precompilation can render exactly the same declarations without those imports.
 *
 * @module moduleSerializer
 */
import type { CSSCollector } from './adapter'

/** The upstream serializer supplies the named factory export, the module to import it from, and the arguments needed to reconstruct its value. */
interface FunctionSerializerMeta {
  args: unknown[]
  importName: string
  importPath: string
}

interface Factory {
  __function_serializer__?: FunctionSerializerMeta
  __recipe__?: FunctionSerializerMeta
}

/** Recognize both the current function serializer and the older recipe metadata. Validate their contents before emitting code. */
export function hasSerializationMeta(value: unknown): value is Factory {
  return typeof value === 'function' && ('__function_serializer__' in value || '__recipe__' in value)
}

/** Accept object literals and dictionaries with a null prototype. Serializing a class as a literal would lose its methods. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/** Track which exported binding must already exist when another binding initializes. */
export class DependencyGraph {
  private readonly edges = new Map<string, Set<string>>()

  /** Record that the initializer for `key` reads `dependency`, even if the read occurs inside a nested object. */
  addDependency(key: string, dependency: string) {
    const dependencies = this.edges.get(key)
    if (dependencies) dependencies.add(dependency)
    else this.edges.set(key, new Set([dependency]))
  }

  /** Follow direct and indirect reads. Visit a binding only once so cyclic input cannot recurse indefinitely. */
  dependsOn(key: string, dependency: string, seen = new Set<string>()): boolean {
    const edges = this.edges.get(key)
    if (!edges || seen.has(key)) return false
    seen.add(key)
    if (edges.has(dependency)) return true
    for (const child of edges) {
      if (this.dependsOn(child, dependency, seen)) return true
    }
    return false
  }

  /** Consume the declaration map in dependency order. A cycle throws before either initializer can read an uninitialized binding. */
  order(declarations: Map<string, string>): string[] {
    const ordered: string[] = []
    const visiting = new Set<string>()
    const visit = (key: string) => {
      const statement = declarations.get(key)
      if (statement === undefined) return
      if (visiting.has(key)) throw new Error(`Circular export dependency at ${key}`)
      visiting.add(key)
      for (const dependency of this.edges.get(key) ?? []) visit(dependency)
      visiting.delete(key)
      declarations.delete(key)
      ordered.push(statement)
    }
    for (const key of declarations.keys()) visit(key)
    return ordered
  }
}

/** Send plain source fragments across IPC. The outer loader decides how to link styles and watch dependencies. */
export interface SerializedExports {
  /** Local declarations and exports, ordered so references point to initialized bindings. */
  exportStatements: string[]
  /** Named factory imports needed to recreate recipes, sprinkles, and other decorated functions. */
  functionImports: string[]
}

/** Assemble a module for a caller that already has an encoded virtual CSS import. */
export function generateModuleSource(
  exports: Record<string, unknown>,
  virtualCssImport: string,
  collector: CSSCollector,
  watchFiles: string[],
): string {
  return renderModule(
    serializeExports(exports, collector),
    virtualCssImport ? [virtualCssImport] : [],
    watchFiles,
  )
}

/** Put CSS in dependency order before the factory imports and sorted export declarations. Omit both input lists to emit standalone ESM. */
export function renderModule(
  { functionImports, exportStatements }: SerializedExports,
  styles: string[] = [],
  watchFiles: string[] = [],
) {
  const imports = [...styles, ...watchFiles.map((path) => path + '?ve-watch-dep')].map(
    (path) => `import ${JSON.stringify(path)};`,
  )
  return [...imports, ...functionImports, ...exportStatements].join('\n')
}

const identifier = /^[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*$/u
const reserved = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
)

function quote(value: string): string {
  return /['\\\p{Cc}\u2028\u2029\ud800-\udfff]/u.test(value) ? JSON.stringify(value) : `'${value}'`
}

function propertyName(key: string): string {
  if (key === '__proto__') return "['__proto__']"
  return identifier.test(key) ? key : quote(key)
}

/**
 * Reserve public export names before allocating any internal aliases. Escaped names and the default export use a separate local binding.
 * Emit literals for plain data, keep shared references to other exports, and recreate decorated functions from their factory descriptions.
 *
 * @throws When the export graph contains a cycle, an unsupported value, or invalid factory metadata.
 */
export function serializeExports(
  exports: Record<string, unknown>,
  collector: CSSCollector,
): SerializedExports {
  const entries = Object.entries(exports)
  const names = new Set(Object.keys(exports))
  const allocate = (base: string) => {
    let name = base
    while (names.has(name)) name += '_'
    names.add(name)
    return name
  }
  const bindings = entries.map(([key, value]) => {
    const name =
      key === 'default'
        ? allocate('__default__')
        : identifier.test(key) && !reserved.has(key) && !key.startsWith('__')
          ? key
          : allocate('_export')
    return { key, value, name }
  })
  const lookup = new Map(bindings.map(({ value, name }) => [value, name]))
  const graph = new DependencyGraph()
  const declarations = new Map<string, string>()
  const imports = new Map<string, string>()
  const unused = new Set(
    collector.composedClassLists
      .map(({ identifier }) => identifier)
      .filter((id) => !collector.usedCompositions.has(id)),
  )
  const active = new Set<object>()

  function encode(value: unknown, owner: string, factoryArgument = false): string {
    if (value === null) return 'null'
    switch (typeof value) {
      case 'undefined':
        return 'void 0'
      case 'boolean':
        return String(value)
      case 'number':
        if (Object.is(value, -0)) return '-0'
        if (Number.isFinite(value)) return String(value)
        return Number.isNaN(value) ? '(0/0)' : value < 0 ? '(-1/0)' : '(1/0)'
      case 'string':
        if (factoryArgument || !unused.size || !value.includes(' ')) return quote(value)
        return quote(
          value
            .split(' ')
            .filter((word) => !unused.has(word))
            .join(' '),
        )
      case 'function':
      case 'object': {
        const reference = lookup.get(value)
        if (reference && reference !== owner) {
          graph.addDependency(owner, reference)
          return reference
        }
        if (active.has(value)) throw new Error(`Circular export dependency at ${owner}`)
        active.add(value)
        try {
          if (hasSerializationMeta(value)) {
            const meta = value.__function_serializer__ ?? value.__recipe__
            if (
              !meta ||
              typeof meta.importPath !== 'string' ||
              typeof meta.importName !== 'string' ||
              !identifier.test(meta.importName) ||
              !Array.isArray(meta.args)
            ) {
              throw new Error('Invalid function serialization params')
            }
            const specifier = quote(meta.importPath)
            const key = `${meta.importName}:${specifier}`
            let alias = imports.get(key)
            if (!alias) {
              alias = allocate(`_${Bun.hash(key).toString(36).slice(0, 5)}`)
              imports.set(key, alias)
              functionImports.push(`import { ${meta.importName} as ${alias} } from ${specifier};`)
            }
            // Recipe factories expose composition identifiers through their public classNames object.
            return `${alias}(${meta.args.map((arg) => encode(arg, owner, true)).join(',')})`
          }
          if (Array.isArray(value))
            return `[${value.map((v: unknown) => encode(v, owner, factoryArgument)).join(',')}]`
          if (isPlainObject(value) || (typeof value === 'object' && Symbol.toStringTag in value)) {
            return `{${Object.entries(value)
              .map(([key, v]) => `${propertyName(key)}:${encode(v, owner, factoryArgument)}`)
              .join(',')}}`
          }
        } finally {
          active.delete(value)
        }
      }
    }
    throw new Error(
      'Invalid exports. Export plain data or functions with vanilla-extract serialization metadata.',
    )
  }

  const functionImports: string[] = []
  for (const { key, name, value } of bindings) {
    const declaration = `var ${name} = ${encode(value, name)};`
    if (key === name) declarations.set(name, `export ${declaration}`)
    else if (key === 'default') declarations.set(name, `${declaration}\nexport default ${name};`)
    else declarations.set(name, `${declaration}\nexport { ${name} as ${JSON.stringify(key)} };`)
  }
  return { functionImports, exportStatements: graph.order(declarations) }
}
