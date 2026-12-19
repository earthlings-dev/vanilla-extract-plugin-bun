/**
 * Collect the rules registered by vanilla-extract while evaluating a style graph.
 *
 * Each evaluation starts with an empty collector. The adapter receives calls from the installed CSS package through its active adapter stack.
 * Rules stay grouped by file scope. Class names and compositions span the whole graph because selectors in one file can refer to classes from another.
 *
 * The same collector must receive composition usage during `transformCss` and export serialization. See {@link renderStyles} and {@link serializeExports}.
 *
 * @module adapter
 */

import type { Adapter, FileScope } from '@vanilla-extract/css'
/** The adapter writes these collections in vanilla-extract evaluation order. */
export interface CSSCollector {
  /** A composition identifier and the list of classes it represents. */
  composedClassLists: Composition[]
  /** Associate an emitted rule with its call site even when the class name is a short hash. */
  sourceLines: WeakMap<CSS, number>
  sourceColumns: WeakMap<CSS, number>
  /** Keep the order in which each scope first emitted a rule. */
  cssByFileScope: Map<string, CSS[]>
  /** All local names that vanilla-extract may need to rewrite in a selector. */
  localClassNames: Set<string>
  /** Preserve a composition identifier when a selector actually depends on it. */
  usedCompositions: Set<string>
}
/** Select readable labels or compact class hashes. Both use the same file-scope identity. */
export type IdentOption = 'debug' | 'short'
// The upstream adapter signature owns the rule and composition shapes.
type Composition = Parameters<Adapter['registerComposition']>[0]
type CSS = Parameters<Adapter['appendCss']>[0]
export type { Composition, CSS }
/** Allocate separate state for one evaluation. Reusing a collector would carry rules into unrelated builds. */
export function createCollector(): CSSCollector {
  return {
    sourceLines: new WeakMap(),
    sourceColumns: new WeakMap(),
    cssByFileScope: new Map(),
    localClassNames: new Set(),
    composedClassLists: [],
    usedCompositions: new Set(),
  }
}
/** Bind the vanilla-extract callbacks to this collector. The caller pairs each `setAdapter` with a `removeAdapter` in a finally block. */
export function createCSSAdapter(collector: CSSCollector, identOption: IdentOption = 'debug'): Adapter {
  return {
    appendCss(css: CSS, fileScope: FileScope) {
      if ('__veLine' in fileScope && typeof fileScope.__veLine === 'number')
        collector.sourceLines.set(css, fileScope.__veLine)
      if ('__veColumn' in fileScope && typeof fileScope.__veColumn === 'number')
        collector.sourceColumns.set(css, fileScope.__veColumn)
      const key = stringifyFileScope(fileScope)
      const existing = collector.cssByFileScope.get(key) ?? []
      existing.push(css)
      collector.cssByFileScope.set(key, existing)
    },
    registerClassName(className: string) {
      collector.localClassNames.add(className)
    },
    registerComposition(composition: Composition) {
      collector.composedClassLists.push(composition)
    },
    markCompositionUsed(identifier: string) {
      collector.usedCompositions.add(identifier)
    },
    onBeginFileScope() {},
    onEndFileScope() {},
    getIdentOption() {
      return identOption
    },
  }
}
/** Recover the originating path and optional package name from a collector key. */
export function parseFileScope(serialised: string): FileScope {
  const parts = serialised.split('$$$')
  const filePath = parts[0] ?? serialised
  const packageName = parts[1]
  return packageName === undefined ? { filePath } : { filePath, packageName }
}
/** Separate the path and optional package name with the upstream `$$$` delimiter. An unnamed scope uses the path alone. */
export function stringifyFileScope({ packageName, filePath }: FileScope): string {
  return packageName ? `${filePath}$$$${packageName}` : filePath
}
