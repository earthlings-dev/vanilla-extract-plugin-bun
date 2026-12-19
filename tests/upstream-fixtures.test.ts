/**
 * @file Upstream fixture compatibility tests.
 *
 * Compiles the vanilla-extract upstream repository's fixture `.css.ts` files
 * through both the production (`compileProd`) and dev (`compileDev`) pipelines
 * to verify end-to-end compatibility with the canonical fixture suite.
 *
 * The upstream repo is vendored as a git submodule at `vendor/vanilla-extract/`.
 * Versioned worktrees are managed by `tests/bump-upstream.ts` and discovered
 * dynamically at test time — no hardcoded versions.
 *
 * Sequential test file — manages a shared WorkerPool instance.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

import type { CompileOptions } from '../src/compiler'
import { compileDev, compileProd } from '../src/compiler'
import type { WorkerPool } from '../src/workerPool'
import { withWorkerPool } from './test-helpers'
import { fixtureAliases } from './upstream-helpers'

const AT_CONTAINER = '@container'

// ── discover versions ────────────────────────────────────────────────

interface VersionEntry {
  dir: string
  name: string
}

function discoverVersions(vendor: string): VersionEntry[] {
  const master = resolve(vendor, 'vanilla-extract')
  const masterEntry: VersionEntry[] = existsSync(master) ? [{ name: 'master', dir: master }] : []

  const versionEntries: VersionEntry[] = existsSync(vendor)
    ? readdirSync(vendor)
        .filter((d) => d.startsWith('vanilla-extract--'))
        .map((d) => ({ name: d.replace('vanilla-extract--', ''), dir: resolve(vendor, d) }))
    : []

  return [...masterEntry, ...versionEntries]
}

function requireVersions(vendor: string): VersionEntry[] {
  const versions = discoverVersions(vendor)
  if (versions.length === 0) {
    throw new Error('No upstream versions found. Run `bun tests/bump-upstream.ts` first.')
  }
  return versions
}

const vendorDir = resolve(import.meta.dir, '..', 'vendor')
const ALL_VERSIONS = requireVersions(vendorDir)

// Verify discovery + guard logic
test('discoverVersions returns empty for non-existent vendor dir', () => {
  expect(discoverVersions('/tmp/nonexistent-vendor-dir')).toEqual([])
})

test('requireVersions throws when no versions are found', () => {
  expect(() => requireVersions('/tmp/nonexistent-vendor-dir')).toThrow('No upstream versions found')
})

// ── fixture definitions ──────────────────────────────────────────────

const rootPath = resolve(import.meta.dir, '..')

interface FixtureFile {
  /** Assertions for compileDev result */
  devAssertions: (result: Awaited<ReturnType<typeof compileDev>>, version: VersionEntry) => void
  legacyPath?: string
  /** Relative path from the version root directory */
  path: string
  /** Assertions for compileProd result */
  prodAssertions: (result: Awaited<ReturnType<typeof compileProd>>) => void
}

interface FixtureGroup {
  files: FixtureFile[]
  name: string
}

/** Shared prod assertions for fixtures that export JS, emit CSS, and pull in cross-file deps. */
function expectStandardProdOutput(result: Awaited<ReturnType<typeof compileProd>>) {
  expect(result.jsSource).toContain('export')
  expect(result.css.length).toBeGreaterThan(0)
  expect(result.watchFiles.length).toBeGreaterThan(1)
}

function opts(filePath: string): CompileOptions {
  return {
    filePath,
    rootPath,
    packageName: 'upstream-test',
    identOption: 'debug',
  }
}

const FIXTURES: FixtureGroup[] = [
  // ── features ─────────────────────────────────────────────────────
  {
    name: 'features',
    files: [
      {
        path: 'fixtures/features/src/features.css.ts',
        devAssertions(result) {
          // Simple string exports (always present)
          for (const name of ['mergedStyle', 'compositionOnly', 'styleCompositionInSelector']) {
            expect(typeof result.exports[name]).toBe('string')
          }
          // @starting-style was added after some tags — assert only when present
          if (result.exports['styleWithStartingStyle'] !== undefined) {
            expect(typeof result.exports['styleWithStartingStyle']).toBe('string')
          }
          // styleWithComposition is a string (composed style)
          expect(typeof result.exports['styleWithComposition']).toBe('string')
          // styleVariants exports are objects with variant keys
          const svComp = result.exports['styleVariantsWithComposition'] as Record<string, string>
          expect(typeof svComp).toBe('object')
          expect(typeof svComp['variant']).toBe('string')
          const svMapped = result.exports['styleVariantsWithMappedComposition'] as Record<string, string>
          expect(typeof svMapped).toBe('object')
          expect(typeof svMapped['variant']).toBe('string')
          // CSS content
          expect(result.css).toContain('@media')
          expect(result.css).toContain('min-width: 700px')
          expect(result.css).toContain('powderblue')
          expect(result.css).toContain('font-size') // from globalStyle
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.jsSource).toContain('mergedStyle')
          expect(result.css).toContain('@media')
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
    ],
  },

  // ── layers ───────────────────────────────────────────────────────
  {
    name: 'layers',
    files: [
      {
        path: 'fixtures/layers/src/styles.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['link']).toBe('string')
          expect(typeof result.exports['pink']).toBe('string')
          expect(result.css).toContain('@layer')
          expect(result.css).toContain('color')
          expect(result.css).toContain('red')
          expect(result.css).toContain('hotpink')
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.css).toContain('@layer')
        },
      },
    ],
  },

  // ── low-level ────────────────────────────────────────────────────
  {
    name: 'low-level',
    files: [
      {
        path: 'fixtures/low-level/src/styles.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['container']).toBe('string')
          expect(typeof result.exports['block']).toBe('string')
          expect(result.css).toContain('container-type')
          expect(result.css).toContain('background-color')
          expect(result.css).toContain('@media')
          expect(result.css).toContain(AT_CONTAINER)
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.css).toContain(AT_CONTAINER)
        },
      },
    ],
  },

  // ── recipes ──────────────────────────────────────────────────────
  {
    name: 'recipes',
    files: [
      {
        path: 'fixtures/recipes/src/styles.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['reset']).toBe('string')
          expect(typeof result.exports['button']).toBe('function')
          expect(typeof result.exports['stack']).toBe('function')
          // Callable
          const button = result.exports['button'] as (opts?: Record<string, unknown>) => string
          expect(typeof button()).toBe('string')
          expect(typeof button({ size: 'small', tone: 'angry' })).toBe('string')
          const stack = result.exports['stack'] as (opts?: Record<string, unknown>) => string
          expect(typeof stack()).toBe('string')
          // CSS
          expect(result.css).toContain('border-radius')
          expect(result.css).toContain('transition')
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.jsSource).toContain('button')
          expect(result.jsSource).toContain('stack')
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
    ],
  },

  // ── sprinkles ────────────────────────────────────────────────────
  {
    name: 'sprinkles',
    files: [
      {
        path: 'fixtures/sprinkles/src/styles.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['container']).toBe('string')
          expect(typeof result.exports['sprinkles']).toBe('function')
          expect(typeof result.exports['mapResponsiveValue']).toBe('function')
          expect(typeof result.exports['normalizeResponsiveValue']).toBe('function')
          expect(typeof result.exports['preComposedSprinkles']).toBe('string')
          expect(typeof result.exports['preComposedSprinklesUsedInSelector']).toBe('string')
          // Callable
          const sprinkles = result.exports['sprinkles'] as (props: Record<string, unknown>) => string
          const className = sprinkles({ display: 'block', paddingTop: 'small' })
          expect(typeof className).toBe('string')
          expect(className.length).toBeGreaterThan(0)
          // CSS
          expect(result.css).toContain('@media')
          expect(result.css).toContain(AT_CONTAINER)
          expect(result.css).toContain('@supports')
          expect(result.css).toContain('@layer')
          expect(result.css).toContain('padding-top')
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.jsSource).toContain('sprinkles')
          expect(result.css).toContain('@media')
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
    ],
  },

  // ── themed ───────────────────────────────────────────────────────
  // NOTE: The upstream themed fixture uses `@layer` in createTheme/createGlobalTheme
  // (added in @vanilla-extract/css@1.17.0). At some commit points the fixture code
  // triggers extractLayerFromTokens with non-object token values during evaluation.
  // Compilation errors are caught and surfaced as test failures with context.
  {
    name: 'themed',
    files: [
      {
        path: 'fixtures/themed/src/themes.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['theme']).toBe('string')
          expect(typeof result.exports['altTheme']).toBe('string')
          const vars = result.exports['vars'] as Record<string, Record<string, string>>
          expect(typeof vars).toBe('object')
          expect(vars['colors']?.['backgroundColor']).toMatch(/^var\(--/)
          expect(vars['space']?.['1']).toMatch(/^var\(--/)
          // CSS
          expect(result.css).toContain(':root')
          expect(result.css).toContain('blue')
          // responsiveTheme may not exist at all versions
          if (result.exports['responsiveTheme'] !== undefined) {
            expect(typeof result.exports['responsiveTheme']).toBe('string')
          }
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.css).toContain(':root')
        },
      },
      {
        path: 'fixtures/themed/src/shared.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['shadow']).toBe('string')
          expect(result.css).toContain('box-shadow')
          expect(result.css).toContain('skyblue')
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
      {
        path: 'fixtures/themed/src/styles.css.ts',
        devAssertions(result, version) {
          expect(typeof result.exports['container']).toBe('string')
          expect(typeof result.exports['button']).toBe('string')
          const opacity = result.exports['opacity'] as Record<string, string>
          expect(typeof opacity).toBe('object')
          expect(typeof opacity['1/2']).toBe('string')
          expect(typeof opacity['1/4']).toBe('string')
          // CSS
          expect(result.css).toContain('@font-face')
          if (existsSync(resolve(version.dir, 'fixtures/themed/src/fonts/Anton-Regular.woff2'))) {
            expect(result.css).toContain('anton-latin-400-normal.woff2')
            expect(result.css).toContain('comic-neue-latin-400-normal.woff2')
            expect(result.css).toContain('MyGlobalComicNeue')
          } else {
            expect(result.css).toContain('Impact')
            expect(result.css).toContain('Comic Sans')
          }
          expect(result.css).toContain('@property')
          expect(result.css).toContain('@media')
          // Cross-file deps
          expect(result.watchFiles.length).toBeGreaterThan(1)
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.jsSource).toContain('container')
          expect(result.css.length).toBeGreaterThan(0)
          expect(result.watchFiles.length).toBeGreaterThan(1)
        },
      },
    ],
  },

  // ── unused-modules ───────────────────────────────────────────────
  {
    name: 'unused-modules',
    files: [
      ...['reset', 'shared', 'unused'].map((name): FixtureFile => ({
        path: `fixtures/unused-modules/src/${name}/${name}.css.ts`,
        devAssertions(result) {
          expect(typeof result.exports['default']).toBe('string')
          expect(result.css.length).toBeGreaterThan(0)
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export default')
          expect(result.css.length).toBeGreaterThan(0)
        },
      })),
      {
        path: 'fixtures/unused-modules/src/global.css.ts',
        devAssertions(result) {
          // Only globalStyle, no named exports
          expect(Object.keys(result.exports).length).toBe(0)
          expect(result.css).toContain('background-color')
          expect(result.css).toContain('lavender')
        },
        prodAssertions(result) {
          expect(result.css).toContain('lavender')
        },
      },
      {
        path: 'fixtures/unused-modules/src/used/used.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['default']).toBe('string')
          expect(result.css).toContain('background')
          expect(result.css).toContain('green')
          // Cross-directory barrel import
          expect(result.watchFiles.length).toBeGreaterThan(1)
        },
        prodAssertions: expectStandardProdOutput,
      },
    ],
  },

  // ── template-string-paths ────────────────────────────────────────
  {
    name: 'template-string-paths',
    files: [
      { path: 'fixtures/template-string-paths/src/[id]/index.css.ts' },
      { path: 'fixtures/template-string-paths/src/[[id]]/index.css.ts' },
      { path: 'fixtures/template-string-paths/src/[...slug]/index.css.ts' },
      { path: 'fixtures/template-string-paths/src/[[...slug]]/index.css.ts' },
      { path: 'fixtures/template-string-paths/src/[blog-id]/index.css.ts' },
      { path: 'fixtures/template-string-paths/src/[]/index.css.ts' },
    ].map((f) => ({
      ...f,
      devAssertions(result: Awaited<ReturnType<typeof compileDev>>) {
        // Each file exports a single style as a string
        const exportNames = Object.keys(result.exports)
        expect(exportNames.length).toBeGreaterThan(0)
        for (const name of exportNames) {
          expect(typeof result.exports[name]).toBe('string')
        }
        expect(result.css).toContain('color')
      },
      prodAssertions(result: Awaited<ReturnType<typeof compileProd>>) {
        expect(result.jsSource).toContain('export')
        expect(result.css.length).toBeGreaterThan(0)
      },
    })),
  },

  // ── react-library-example ────────────────────────────────────────
  {
    name: 'react-library-example',
    files: [
      ...['checkbox/checkbox', 'radio/radio', 'styles/utility'].map((path): FixtureFile => ({
        path: `fixtures/react-library-example/src/${path}.css.ts`,
        devAssertions(result) {
          const keys = path === 'styles/utility' ? ['mt100', 'mt200', 'mt300', 'mt400'] : ['label', 'input']
          for (const key of keys) expect(typeof result.exports[key]).toBe('string')
          expect(result.css).toContain('var(--')
        },
        prodAssertions: expectStandardProdOutput,
      })),
      {
        path: 'fixtures/react-library-example/src/styles/vars.css.ts',
        devAssertions(result) {
          const vars = result.exports['vars'] as Record<string, unknown>
          expect(typeof vars).toBe('object')
          // Deeply nested theme contract
          const color = vars['color'] as Record<string, Record<string, string>>
          expect(color['black']?.['100']).toMatch(/^var\(--/)
          expect(color['brand']?.['500']).toMatch(/^var\(--/)
          // createGlobalThemeContract generates var references without :root —
          // createTheme generates CSS with a class selector, not :root
          expect(result.css.length).toBeGreaterThan(0)
          expect(result.css).toContain('--')
        },
        prodAssertions(result) {
          expect(result.jsSource).toContain('export')
          expect(result.jsSource).toContain('vars')
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
      {
        path: 'fixtures/react-library-example/src/styles/reset.css.ts',
        devAssertions(result) {
          expect(result.css.length).toBeGreaterThan(0)
        },
        prodAssertions(result) {
          expect(result.css.length).toBeGreaterThan(0)
        },
      },
      {
        path: 'fixtures/react-library-example/src/button/button.css.ts',
        devAssertions(result) {
          expect(typeof result.exports['btn']).toBe('string')
          expect(result.css).toContain('border-radius')
          expect(result.watchFiles.length).toBeGreaterThan(1)
        },
        prodAssertions: expectStandardProdOutput,
      },
    ],
  },

  {
    name: 'thirdparty',
    files: [
      {
        path: 'fixtures/thirdparty/src/styles.css.ts',
        devAssertions(result) {
          for (const key of ['block', 'depBlock', 'depdepBlock'])
            expect(typeof result.exports[key]).toBe('string')
          for (const color of ['red', 'green', 'blue']) expect(result.css).toContain(color)
        },
        prodAssertions(result) {
          expectStandardProdOutput(result)
          expect(result.watchFiles.filter((path) => path.endsWith('styles.css.mjs'))).toHaveLength(2)
        },
      },
    ],
  },
  {
    name: 'dynamic',
    files: ['assignInlineVars', 'setElementVarts'].map((name): FixtureFile => ({
      path: `packages/dynamic/src/${name}.css.ts`,
      legacyPath: `packages/dynamic/src/${name}.test.css.ts`,
      devAssertions(result) {
        const vars = result.exports['vars'] as Record<string, Record<string, string>>
        expect(typeof vars).toBe('object')
        expect(vars['foo']?.['bar']).toMatch(/^var\(--/)
        expect(vars['baz']?.['qux']).toMatch(/^var\(--/)
      },
      prodAssertions(result) {
        expect(result.jsSource).toContain('export')
        expect(result.jsSource).toContain('vars')
      },
    })),
  },
]

// ── test runner ──────────────────────────────────────────────────────

describe('upstream vanilla-extract fixtures', () => {
  const wp = withWorkerPool(2)
  let pool: WorkerPool

  beforeAll(() => {
    wp.setup()
    pool = wp.pool
  })
  afterAll(wp.teardown)

  for (const version of ALL_VERSIONS) {
    describe(`@ ${version.name}`, () => {
      for (const group of FIXTURES) {
        describe(group.name, () => {
          for (const file of group.files) {
            const current = resolve(version.dir, file.path)
            const filePath =
              file.legacyPath && !existsSync(current) ? resolve(version.dir, file.legacyPath) : current
            // The older release tags predate the React library fixture.
            const missingLibrary =
              version.name !== 'master' &&
              group.name === 'react-library-example' &&
              !existsSync(resolve(version.dir, 'fixtures/react-library-example'))
            const run = test.skipIf(missingLibrary)
            const options = opts(filePath)
            if (group.name === 'thirdparty') options.aliases = fixtureAliases(version.dir)

            const shortPath = file.path.split('/').slice(-2).join('/')

            run(`compileDev: ${shortPath}`, async () => {
              const result = await compileDev(pool, options)
              file.devAssertions(result, version)
            })

            run(`compileProd: ${shortPath}`, async () => {
              const result = await compileProd(pool, options)
              file.prodAssertions(result)
            })
          }
        })
      }
    })
  }
})
