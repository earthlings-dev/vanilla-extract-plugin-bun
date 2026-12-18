/**
 * The published rule plugin and the local Bun configuration use the same rule objects.
 * Keep each public rule name stable because consumer configurations address these names through the vanilla-extract namespace.
 * See docs/linting.md for options, binding checks, and the difference between built-in type-aware lint and local JavaScript rules.
 */
import { noGlobalStyleOutsideCss } from './eslint/noGlobalStyleOutsideCss'
import { noInlineThemeVars } from './eslint/noInlineThemeVars'
import { noSingleStyleObjectArray } from './eslint/noSingleStyleObjectArray'
import { noUnusedStyle } from './eslint/noUnusedStyle'
import { omitRedundantStyle } from './eslint/omitRedundantStyle'
import { preferStyleArrayComposition } from './eslint/preferStyleArrayComposition'
import { styleExportName } from './eslint/styleExportName'

const plugin = {
  meta: {
    name: 'eslint-plugin-vanilla-extract',
  },
  rules: {
    'no-global-style-outside-css': noGlobalStyleOutsideCss,
    'no-inline-theme-vars': noInlineThemeVars,
    'no-single-style-object-array': noSingleStyleObjectArray,
    'no-unused-style': noUnusedStyle,
    'omit-redundant-style': omitRedundantStyle,
    'prefer-style-array-composition': preferStyleArrayComposition,
    'style-export-name': styleExportName,
  },
} as const

export default plugin
