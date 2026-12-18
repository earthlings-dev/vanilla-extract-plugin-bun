/**
 * Tests for ESM file scope wrapping (`src/fileScope.ts`).
 *
 * This is a `*.concurrent.test.ts` file, meaning it runs in parallel with
 * other concurrent test files. This is safe because `addFileScope` and
 * `normalizePath` are pure functions with no shared state.
 *
 * These tests verify two critical behaviors:
 * 1. **Path normalization**: Windows backslashes are converted to POSIX
 *    forward slashes so that class name hashes are stable across platforms.
 * 2. **File scope wrapping**: Source code is correctly bookended with
 *    `setFileScope()` / `endFileScope()` calls, which vanilla-extract
 *    requires to associate `style()` and `createTheme()` calls with the
 *    correct source file for deterministic class name generation.
 */
import { describe, expect, test } from 'bun:test'

import { addFileScope, normalizePath } from '../src/fileScope'

const SRC_STYLES_BUTTON_CSS_TS = 'src/styles/button.css.ts'
const PROJECT_SRC_A_CSS_TS = '/project/src/a.css.ts'
const CONST_X_SOURCE = 'const x = 1;'

describe('normalizePath', () => {
  test('converts backslashes to forward slashes', () => {
    expect(normalizePath('src\\styles\\button.css.ts')).toBe(SRC_STYLES_BUTTON_CSS_TS)
  })

  test('leaves forward slashes unchanged', () => {
    expect(normalizePath(SRC_STYLES_BUTTON_CSS_TS)).toBe(SRC_STYLES_BUTTON_CSS_TS)
  })

  test('handles empty string', () => {
    expect(normalizePath('')).toBe('')
  })
})

describe('addFileScope', () => {
  /** Verifies the full wrapping structure: import + setFileScope + source + endFileScope. */
  test('wraps source with setFileScope and endFileScope', () => {
    const result = addFileScope({
      source: 'const x = style({ color: "red" });',
      filePath: '/project/src/button.css.ts',
      rootPath: '/project',
      packageName: 'my-app',
    })

    expect(result).toContain('import { setFileScope, endFileScope } from "@vanilla-extract/css/fileScope"')
    expect(result).toContain('setFileScope("src/button.css.ts", "my-app")')
    expect(result).toContain('const x = style({ color: "red" });')
    expect(result).toContain('endFileScope()')
  })

  /** Ensures the path is made relative to rootPath, preserving directory structure. */
  test('normalizes file path relative to root', () => {
    const result = addFileScope({
      source: '',
      filePath: '/project/src/deep/nested/styles.css.ts',
      rootPath: '/project',
      packageName: 'test-pkg',
    })

    expect(result).toContain('setFileScope("src/deep/nested/styles.css.ts", "test-pkg")')
  })

  /** An empty package name is valid; the scope still works but with reduced uniqueness. */
  test('handles empty package name', () => {
    const result = addFileScope({
      source: 'export const x = 1;',
      filePath: PROJECT_SRC_A_CSS_TS,
      rootPath: '/project',
      packageName: '',
    })

    expect(result).toContain('setFileScope("src/a.css.ts", "")')
  })

  /**
   * Verifies ordering: setFileScope must come BEFORE the user's source code
   * and endFileScope must come AFTER it. If this ordering is violated,
   * vanilla-extract will either miss style registrations or associate them
   * with the wrong file scope.
   */
  test('setFileScope comes before source, endFileScope comes after', () => {
    const result = addFileScope({
      source: 'MIDDLE',
      filePath: PROJECT_SRC_A_CSS_TS,
      rootPath: '/project',
      packageName: 'pkg',
    })

    const setIdx = result.indexOf('setFileScope')
    const middleIdx = result.indexOf('MIDDLE')
    const endIdx = result.indexOf('endFileScope()')

    expect(setIdx).toBeLessThan(middleIdx)
    expect(middleIdx).toBeLessThan(endIdx)
  })

  test('escapes double quotes in package name', () => {
    const result = addFileScope({
      source: CONST_X_SOURCE,
      filePath: PROJECT_SRC_A_CSS_TS,
      rootPath: '/project',
      packageName: 'bad"pkg',
    })

    expect(result).toContain('bad\\"pkg')
    expect(result).not.toContain('"bad"pkg"')
  })

  test('prevents code injection via malicious package name', () => {
    const maliciousName = '");require("child_process").execSync("id");//'
    const result = addFileScope({
      source: CONST_X_SOURCE,
      filePath: PROJECT_SRC_A_CSS_TS,
      rootPath: '/project',
      packageName: maliciousName,
    })

    // The malicious payload must be safely contained within a string literal
    // (escaped quotes), not broken out as executable code. The vulnerable
    // output would contain: ", "");require("child_process")...
    // The fixed output contains: ", "\"");require(\"child_process\")...
    expect(result).toContain('setFileScope(')
    expect(result).not.toContain(`", "");`)
    expect(result).toContain(`\\");require(`)
  })

  test('escapes backslashes in package name', () => {
    const result = addFileScope({
      source: CONST_X_SOURCE,
      filePath: PROJECT_SRC_A_CSS_TS,
      rootPath: '/project',
      packageName: 'pkg\\with\\backslashes',
    })

    expect(result).toContain('pkg\\\\with\\\\backslashes')
  })
})
