/**
 * @file Test fixture: theme contract and theme implementations.
 *
 * Demonstrates the vanilla-extract theming pattern using `createThemeContract`
 * and `createTheme`. This fixture is imported by other fixtures (e.g.,
 * `basic.css.ts`, `recipe.css.ts`) to exercise cross-file `.css.ts` dependencies
 * -- a critical scenario that requires full bundling (not just transpilation)
 * because the theme's CSS variable references must be real runtime values when
 * downstream files are evaluated.
 *
 * At build time:
 * - `createThemeContract` generates CSS custom property names (e.g., `--color-primary_abc123`)
 *   and returns `vars` as a nested object of `var(--...)` references.
 * - Each `createTheme` call generates a CSS class whose rule block sets those custom
 *   properties to concrete values. The returned string is the class name.
 *
 * @see architecture.md section 5.1 for the adapter pattern that captures CSS during evaluation.
 */

import { createTheme, createThemeContract } from '@vanilla-extract/css'

/**
 * Theme contract: defines the shape of design tokens without specifying values.
 * Each `null` leaf becomes a CSS custom property. The returned `vars` object
 * contains `var(--...)` references that can be used in `style()` calls across
 * files, providing type-safe, refactor-friendly token access.
 */
export const vars = createThemeContract({
  color: {
    primary: null,
    secondary: null,
  },
  space: {
    small: null,
    medium: null,
  },
})

/**
 * Light theme implementation. Applying this class name to a DOM element sets
 * the CSS custom properties defined by `vars` to light-mode values.
 */
export const lightTheme = createTheme(vars, {
  color: {
    primary: '#3b82f6',
    secondary: '#10b981',
  },
  space: {
    small: '4px',
    medium: '8px',
  },
})

/**
 * Dark theme implementation. Same contract shape as `lightTheme` but with
 * adjusted color values suitable for dark backgrounds.
 */
export const darkTheme = createTheme(vars, {
  color: {
    primary: '#60a5fa',
    secondary: '#34d399',
  },
  space: {
    small: '4px',
    medium: '8px',
  },
})
