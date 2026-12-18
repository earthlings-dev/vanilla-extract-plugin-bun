/**
 * @file Concurrent tests for the module serializer.
 *
 * The module serializer (`src/moduleSerializer.ts`) converts the live runtime
 * exports of an evaluated `.css.ts` module into static JavaScript source code.
 * It handles string classname exports, object/array exports, recipe/sprinkles
 * function serialization, unused composition stripping, and cross-export
 * dependency ordering via topology sort.
 *
 * These tests exercise `serializeExports` and `generateModuleSource` directly
 * with mock data. Both functions are pure and stateless (each invocation
 * creates its own internal DependencyGraph, Set, and Map), so tests run
 * concurrently.
 *
 * @module tests/moduleSerializer.concurrent.test
 */

import { describe, expect, mock, test } from 'bun:test'

import { createCollector } from '../src/adapter'
import {
  DependencyGraph,
  generateModuleSource,
  hasSerializationMeta,
  isPlainObject,
  serializeExports,
} from '../src/moduleSerializer'

const VE_RECIPES_IMPORT = '@vanilla-extract/recipes'
const COMPOSED_CLASS_LIST = 'comp_abc btn_123'
const VIRTUAL_CSS_URL = 'vanilla-extract:virtual.css?source=abc&file=def'

// ── DependencyGraph ─────────────────────────────────────────────────

describe('DependencyGraph', () => {
  test('tracks direct dependencies', () => {
    const graph = new DependencyGraph()
    graph.addDependency('b', 'a')
    expect(graph.dependsOn('b', 'a')).toBe(true)
    expect(graph.dependsOn('a', 'b')).toBe(false)
  })

  test('tracks transitive dependencies', () => {
    const graph = new DependencyGraph()
    graph.addDependency('c', 'b')
    graph.addDependency('b', 'a')
    expect(graph.dependsOn('c', 'a')).toBe(true)
    expect(graph.dependsOn('a', 'c')).toBe(false)
  })

  test('returns false for unknown keys', () => {
    const graph = new DependencyGraph()
    expect(graph.dependsOn('x', 'y')).toBe(false)
  })

  test('addDependency appends to existing dependency set', () => {
    const graph = new DependencyGraph()
    graph.addDependency('c', 'a')
    graph.addDependency('c', 'b')
    expect(graph.dependsOn('c', 'a')).toBe(true)
    expect(graph.dependsOn('c', 'b')).toBe(true)
  })
})

// ── isPlainObject ───────────────────────────────────────────────────

describe('isPlainObject', () => {
  test('returns true for plain objects', () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject({ a: 1 })).toBe(true)
    expect(isPlainObject(Object.create(null))).toBe(true)
  })

  test('returns false for non-plain values', () => {
    expect(isPlainObject(null)).toBe(false)
    expect(isPlainObject([])).toBe(false)
    expect(isPlainObject(new Date())).toBe(false)
    expect(isPlainObject('string')).toBe(false)
  })
})

// ── hasSerializationMeta ────────────────────────────────────────────

describe('hasSerializationMeta', () => {
  test('returns true for function with __function_serializer__', () => {
    const fn = Object.assign(mock(), {
      __function_serializer__: { importPath: 'x', importName: 'y', args: [] },
    })
    expect(hasSerializationMeta(fn)).toBe(true)
  })

  test('returns true for function with __recipe__', () => {
    const fn = Object.assign(mock(), {
      __recipe__: { importPath: 'x', importName: 'y', args: [] },
    })
    expect(hasSerializationMeta(fn)).toBe(true)
  })

  test('returns false for plain function', () => {
    expect(hasSerializationMeta(mock())).toBe(false)
  })

  test('returns false for non-function', () => {
    expect(hasSerializationMeta({ __function_serializer__: {} })).toBe(false)
    expect(hasSerializationMeta('string')).toBe(false)
    expect(hasSerializationMeta(42)).toBe(false)
  })
})

// ── serializeExports ────────────────────────────────────────────────

describe('serializeExports', () => {
  // ── String / primitive exports ──────────────────────────────────

  describe('string exports', () => {
    test('single string export', () => {
      const collector = createCollector()
      const { functionImports, exportStatements } = serializeExports({ btn: 'btn_abc123' }, collector)
      expect(functionImports).toHaveLength(0)
      expect(exportStatements).toHaveLength(1)
      expect(exportStatements[0]).toBe("export var btn = 'btn_abc123';")
    })

    test('multiple string exports', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ btn: 'btn_abc', card: 'card_def' }, collector)
      expect(exportStatements).toHaveLength(2)
      expect(exportStatements.join('\n')).toContain('btn_abc')
      expect(exportStatements.join('\n')).toContain('card_def')
    })

    test('default export uses __default__ alias', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ default: 'default_class' }, collector)
      expect(exportStatements).toHaveLength(1)
      expect(exportStatements[0]).toContain("var __default__ = 'default_class'")
      expect(exportStatements[0]).toContain('export default __default__')
    })
  })

  describe('primitive exports', () => {
    test('number export', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ count: 42 }, collector)
      expect(exportStatements[0]).toBe('export var count = 42;')
    })

    test('boolean export', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ flag: true }, collector)
      expect(exportStatements[0]).toBe('export var flag = true;')
    })

    test('null export', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ nothing: null }, collector)
      expect(exportStatements[0]).toBe('export var nothing = null;')
    })
  })

  // ── Function serialization metadata (hasSerializationMeta) ─────

  describe('function serialization metadata', () => {
    test('function with __function_serializer__ generates import and call', () => {
      const recipeFn = Object.assign(mock(), {
        __function_serializer__: {
          importPath: VE_RECIPES_IMPORT,
          importName: 'recipe',
          args: [{ base: { color: 'red' } }],
        },
      })
      const collector = createCollector()
      const { functionImports, exportStatements } = serializeExports({ myRecipe: recipeFn }, collector)

      expect(functionImports).toHaveLength(1)
      expect(functionImports[0]).toMatch(
        /import \{ recipe as _[a-z0-9]+ \} from '@vanilla-extract\/recipes';/,
      )

      expect(exportStatements).toHaveLength(1)
      // The export should contain a function call with the serialized args
      expect(exportStatements[0]).toMatch(/export var myRecipe = _[a-z0-9]+\(/)
      expect(exportStatements[0]).toContain("color:'red'")
    })

    test('function with __recipe__ (legacy) generates import and call', () => {
      const recipeFn = Object.assign(mock(), {
        __recipe__: {
          importPath: VE_RECIPES_IMPORT,
          importName: 'recipe',
          args: [{ base: { display: 'flex' } }],
        },
      })
      const collector = createCollector()
      const { functionImports, exportStatements } = serializeExports({ myRecipe: recipeFn }, collector)

      expect(functionImports).toHaveLength(1)
      expect(functionImports[0]).toMatch(/import \{ recipe as _[a-z0-9]+ \}/)
      expect(exportStatements[0]).toContain("display:'flex'")
    })

    test('plain function without metadata throws', () => {
      const collector = createCollector()
      expect(() => {
        serializeExports({ myFn: mock() }, collector)
      }).toThrow('Invalid exports')
    })

    test('function with invalid meta types throws', () => {
      const badFn = Object.assign(mock(), {
        __function_serializer__: {
          importPath: 123,
          importName: 'recipe',
          args: [],
        },
      })
      const collector = createCollector()
      expect(() => {
        serializeExports({ myFn: badFn }, collector)
      }).toThrow('Invalid function serialization params')
    })
  })

  // ── Export dependency ordering (DependencyGraph) ───────────────

  describe('export dependency ordering', () => {
    test('shared object reference is topology-sorted', () => {
      const shared = { color: 'red' }
      const collector = createCollector()
      const { exportStatements } = serializeExports({ base: shared, alias: shared }, collector)

      // exportLookup uses new Map() which keeps last entry for duplicate
      // values, so 'alias' (second in insertion order) wins. 'base' depends
      // on 'alias', so 'alias' must appear first in the sorted output.
      const baseIdx = exportStatements.findIndex((s) => s.startsWith('export var base'))
      const aliasIdx = exportStatements.findIndex((s) => s.startsWith('export var alias'))
      expect(aliasIdx).toBeLessThan(baseIdx)
      // base references alias by name instead of duplicating the value
      expect(exportStatements[baseIdx]).toBe('export var base = alias;')
    })

    test('export referencing two shared objects hits both addDependency branches', () => {
      const partA = { color: 'red' }
      const partB = { size: 'lg' }
      const collector = createCollector()
      const { exportStatements } = serializeExports({ partA, partB, combo: [partA, partB] }, collector)

      const partAIdx = exportStatements.findIndex((s) => s.includes('partA'))
      const partBIdx = exportStatements.findIndex((s) => s.includes('partB'))
      const comboIdx = exportStatements.findIndex((s) => s.includes('combo'))
      expect(comboIdx).toBeGreaterThan(partAIdx)
      expect(comboIdx).toBeGreaterThan(partBIdx)
    })
  })

  // ── Recursive function arg serialization ──────────────────────

  describe('recursive function arg serialization', () => {
    test('function with multiple args serializes all args', () => {
      const recipeFn = Object.assign(mock(), {
        __function_serializer__: {
          importPath: VE_RECIPES_IMPORT,
          importName: 'recipe',
          args: [{ base: { color: 'red' } }, { variants: { size: { sm: 'sm_h', lg: 'lg_h' } } }],
        },
      })
      const collector = createCollector()
      const { exportStatements } = serializeExports({ myRecipe: recipeFn }, collector)

      // Both args should appear in the serialized call, comma-separated
      expect(exportStatements[0]).toContain("color:'red'")
      expect(exportStatements[0]).toContain("sm:'sm_h'")
    })

    test('nested decorated functions generate multiple imports', () => {
      const innerFn = Object.assign(mock(), {
        __function_serializer__: {
          importPath: 'some-pkg',
          importName: 'innerHelper',
          args: ['simple_arg'],
        },
      })
      const outerFn = Object.assign(mock(), {
        __function_serializer__: {
          importPath: VE_RECIPES_IMPORT,
          importName: 'recipe',
          args: [innerFn],
        },
      })
      const collector = createCollector()
      const { functionImports } = serializeExports({ myRecipe: outerFn }, collector)

      // Two imports: one for the outer recipe, one for the inner helper
      expect(functionImports).toHaveLength(2)
      expect(functionImports.find((i) => i.includes('recipe'))).toBeDefined()
      expect(functionImports.find((i) => i.includes('innerHelper'))).toBeDefined()
    })
  })

  // ── Unused composition stripping ──────────────────────────────

  describe('unused composition stripping', () => {
    test('unused composition identifier is stripped from string exports', () => {
      const collector = createCollector()
      collector.composedClassLists.push({
        identifier: 'comp_abc',
        classList: COMPOSED_CLASS_LIST,
      })
      // comp_abc is NOT in usedCompositions, so it should be stripped
      const { exportStatements } = serializeExports({ btn: COMPOSED_CLASS_LIST }, collector)

      expect(exportStatements[0]).not.toContain('comp_abc')
      expect(exportStatements[0]).toContain('btn_123')
    })

    test('used composition identifier is preserved', () => {
      const collector = createCollector()
      collector.composedClassLists.push({
        identifier: 'comp_abc',
        classList: COMPOSED_CLASS_LIST,
      })
      collector.usedCompositions.add('comp_abc')
      const { exportStatements } = serializeExports({ btn: COMPOSED_CLASS_LIST }, collector)

      expect(exportStatements[0]).toContain('comp_abc')
      expect(exportStatements[0]).toContain('btn_123')
    })
  })

  // ── Edge cases ────────────────────────────────────────────────

  describe('edge cases', () => {
    test('empty exports produces empty arrays', () => {
      const collector = createCollector()
      const { functionImports, exportStatements } = serializeExports({}, collector)
      expect(functionImports).toHaveLength(0)
      expect(exportStatements).toHaveLength(0)
    })

    test('object export serializes as object literal', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports(
        { theme: { color: { primary: 'var(--primary)' } } },
        collector,
      )
      expect(exportStatements[0]).toContain('primary')
      expect(exportStatements[0]).toContain('var(--primary)')
    })

    test('array export serializes as array literal', () => {
      const collector = createCollector()
      const { exportStatements } = serializeExports({ classes: ['a', 'b', 'c'] }, collector)
      expect(exportStatements[0]).toContain("'a'")
      expect(exportStatements[0]).toContain("'b'")
      expect(exportStatements[0]).toContain("'c'")
    })
  })
})

// ── generateModuleSource ────────────────────────────────────────────

describe('generateModuleSource', () => {
  test('basic module with single export and no watch deps', () => {
    const collector = createCollector()
    const result = generateModuleSource({ btn: 'btn_abc123' }, VIRTUAL_CSS_URL, collector, [])

    const lines = result.split('\n')
    expect(lines[0]).toBe('import "vanilla-extract:virtual.css?source=abc&file=def";')
    expect(lines.at(-1)).toBe("export var btn = 'btn_abc123';")
  })

  test('includes both style and non-style dependencies', () => {
    const collector = createCollector()
    const result = generateModuleSource({ btn: 'btn' }, VIRTUAL_CSS_URL, collector, [
      '/project/src/theme.css.ts',
      '/project/src/utils.ts',
      '/project/src/shared.css.tsx',
      '/project/src/helper.css.js',
      '/project/src/other.css.jsx',
      '/project/src/plain.css',
    ])

    const imports = new Bun.Transpiler({ loader: 'js' }).scanImports(result)
    expect(imports.map((item) => item.path)).toEqual([
      VIRTUAL_CSS_URL,
      '/project/src/theme.css.ts?ve-watch-dep',
      '/project/src/utils.ts?ve-watch-dep',
      '/project/src/shared.css.tsx?ve-watch-dep',
      '/project/src/helper.css.js?ve-watch-dep',
      '/project/src/other.css.jsx?ve-watch-dep',
      '/project/src/plain.css?ve-watch-dep',
    ])
  })

  test('includes function imports when exports contain decorated functions', () => {
    const recipeFn = Object.assign(mock(), {
      __function_serializer__: {
        importPath: VE_RECIPES_IMPORT,
        importName: 'recipe',
        args: [{ base: { color: 'red' } }],
      },
    })
    const collector = createCollector()
    const result = generateModuleSource({ myRecipe: recipeFn }, VIRTUAL_CSS_URL, collector, [])

    const lines = result.split('\n')
    // CSS import first
    expect(lines[0]).toContain('vanilla-extract:virtual.css')
    // Function import somewhere in the middle
    expect(result).toMatch(/import \{ recipe as _[a-z0-9]+ \}/)
    // Export last
    expect(lines.at(-1)).toMatch(/export var myRecipe/)
  })

  test('returns a newline-joined string', () => {
    const collector = createCollector()
    const result = generateModuleSource(
      { a: 'a', b: 'b' },
      'vanilla-extract:virtual.css?source=x&file=y',
      collector,
      [],
    )
    expect(typeof result).toBe('string')
    // At least the CSS import line + 2 export lines
    expect(result.split('\n').length).toBeGreaterThanOrEqual(3)
  })
})
