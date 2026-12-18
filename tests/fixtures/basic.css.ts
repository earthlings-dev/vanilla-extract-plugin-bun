/**
 * @file Test fixture: basic style() and globalStyle() usage with cross-file imports.
 *
 * Exercises the most common vanilla-extract patterns in a single file:
 *
 * 1. **Theme token references** -- `vars.space.medium` and `vars.color.primary` are
 *    CSS variable references (`var(--...)`) from the theme contract in `./theme.css`.
 *    These must be real values at evaluation time, validating the inner `Bun.build`
 *    bundling of transitive `.css.ts` dependencies.
 *
 * 2. **Style composition** -- `button` composes `sharedBox` from `./shared.css` via
 *    the array syntax `style([sharedBox, { ... }])`. This tests cross-file class name
 *    composition and verifies that the adapter correctly registers compositions for
 *    unused-composition cleanup.
 *
 * 3. **Global styles** -- `globalStyle('html, body', { ... })` emits unscoped CSS.
 *    Unlike `style()` which generates a scoped class name, `globalStyle` targets
 *    existing selectors directly. The adapter captures this CSS the same way.
 *
 * This fixture is used in production-mode plugin tests (`plugin.test.ts`) and
 * source map tests to validate the full compilation pipeline.
 */

import { globalStyle, style } from '@vanilla-extract/css'

import { sharedBox } from './shared.css'
import { vars } from './theme.css'

/** Flex column container using the theme's medium spacing token. */
export const container = style({
  display: 'flex',
  flexDirection: 'column',
  padding: vars.space.medium,
})

/**
 * Button style that composes `sharedBox` from a separate file.
 * The array syntax merges the composed class name with the inline style object,
 * producing a single class name whose CSS includes both the shared base and
 * the button-specific properties.
 */
export const button = style([
  sharedBox,
  {
    color: vars.color.primary,
    cursor: 'pointer',
    border: 'none',
    borderRadius: '4px',
  },
])

/** Global reset applied to html and body -- no scoped class name generated. */
globalStyle('html, body', {
  margin: 0,
  padding: 0,
})
