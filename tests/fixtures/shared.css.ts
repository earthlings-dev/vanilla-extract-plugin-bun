/**
 * @file Test fixture: shared cross-file dependency with createVar and style.
 *
 * This is the simplest `.css.ts` fixture and serves as a shared dependency
 * imported by `basic.css.ts` (via style composition) and used in dev-mode
 * pipeline tests. Its role in the test suite:
 *
 * - **Cross-file import target**: When `basic.css.ts` does `import { sharedBox }
 *   from './shared.css.ts'`, the inner `Bun.build` must bundle this file, apply
 *   file scope wrapping and debug IDs, and evaluate it so that `sharedBox` is
 *   a real class name string at runtime.
 *
 * - **CSS variable creation**: `createVar()` generates a unique CSS custom property
 *   name (e.g., `--sharedColor_abc123`). The returned value is a `var(--...)` reference
 *   that can be used in style properties or overridden by consumers.
 *
 * - **Minimal compilation target**: Used in `plugin-dev.test.ts` as a fast
 *   compilation fixture (only 3 CSS declarations) to validate the dev pipeline
 *   without the overhead of themes or recipes.
 */

import { createVar, style } from '@vanilla-extract/css'

/** CSS custom property that can be overridden by consumers. Defaults to 'blue' in `sharedBox`. */
export const sharedColor = createVar()

/** Shared base box style. Sets `sharedColor` to a default value and applies padding + box-sizing. */
export const sharedBox = style({
  vars: { [sharedColor]: 'blue' },
  padding: '8px',
  boxSizing: 'border-box',
})
