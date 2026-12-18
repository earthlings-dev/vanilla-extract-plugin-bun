/**
 * @file Test fixture: multi-variant recipe using `@vanilla-extract/recipes`.
 *
 * Demonstrates the `recipe()` API, which generates a callable function that
 * resolves a combination of variant class names at runtime. This fixture is
 * important for testing because:
 *
 * 1. **Cross-file dependency**: It imports `vars` from `./theme.css`, validating
 *    that the inner `Bun.build` correctly bundles transitive `.css.ts` imports
 *    and that theme CSS variable references are real values at evaluation time.
 *
 * 2. **Function export**: In production mode, the recipe function must be
 *    serialized using the factory metadata. In dev
 *    mode, the function is returned as a live callable -- a key difference between
 *    the two pipelines tested in `plugin-dev.test.ts`.
 *
 * 3. **No special plugin handling**: `@vanilla-extract/recipes` is just a library
 *    that calls the core `style()` API internally. The plugin compiles it exactly
 *    like any other `.css.ts` file -- no package-specific logic required.
 *
 * @see architecture.md section 5.3 for sub-package integration notes.
 */

import { recipe } from '@vanilla-extract/recipes'

import { vars } from './theme.css'

/**
 * A "chip" component recipe with `color` and `size` variants.
 * Calling `chipRecipe({ color: 'primary', size: 'md' })` returns a string of
 * space-separated class names combining the base styles with the selected
 * variant styles. Unspecified variants fall back to `defaultVariants`.
 *
 * The `base` styles use theme token references (`vars.space.*`, `vars.color.*`)
 * which resolve to CSS custom properties set by the active theme class.
 */
export const chipRecipe = recipe({
  base: {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: '9999px',
    padding: `${vars.space.small} ${vars.space.medium}`,
  },
  variants: {
    color: {
      primary: { backgroundColor: vars.color.primary, color: 'white' },
      secondary: { backgroundColor: vars.color.secondary, color: 'white' },
    },
    size: {
      sm: { fontSize: '12px' },
      md: { fontSize: '14px' },
      lg: { fontSize: '16px' },
    },
  },
  defaultVariants: {
    color: 'primary',
    size: 'md',
  },
})
