/**
 * Resolve design tokens during bundling through an explicit macro import.
 *
 * Bun invokes these functions when the transpiler visits a call whose arguments are statically known. The plugin's inner loader sees the original macro import before that visit.
 * An ordinary import keeps the function available at runtime. The plugin does not convert it to a macro.
 *
 * ```text
 * onLoad      Add labels and register the file scope
 *     ↓
 * Transpiler  Evaluate the macro and inline its string or object
 *     ↓
 * Evaluator   Register the style with the inlined token values
 * ```
 *
 * Keep macro inputs statically known at the call site. A runtime theme choice belongs in a CSS variable or a regular function call.
 *
 * @module macros/theme
 */

/**
 * Walk a dot-separated key path and return the string representation of a string or numeric leaf.
 *
 * @param tokenSource Nested token values. An object literal works as a macro input.
 * @param path Property names separated by dots. Each dot starts a new path segment.
 * @returns The leaf as text. Numeric values have no implicit unit.
 * @throws If a segment is missing or the selected value is a group, a boolean, or another unsupported leaf.
 *
 * @example
 * import { token } from '@earthlings/vanilla-extract-plugin-bun/macros/theme' with { type: 'macro' }
 * const accent = token({ color: { brand: '#6046ee' } }, 'color.brand')
 * // Bun inlines '#6046ee' in the style module.
 */
export function token(tokenSource: Record<string, unknown>, path: string): string {
  const parts = path.split('.')
  let value: unknown = tokenSource
  for (const part of parts) {
    if (value == null || typeof value !== 'object') {
      throw new Error(`Token not found: ${path}`)
    }
    value = (value as Record<string, unknown>)[part]
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new TypeError(`Token "${path}" resolved to non-primitive: ${typeof value}`)
  }
  return String(value)
}

/**
 * Resolve several leaves into a flat object. Each mapping key becomes a property in the result.
 * Use one call to select related values for a style or a theme.
 *
 * @param tokenSource The token tree shared by all lookups.
 * @param mapping Output property names paired with paths understood by {@link token}.
 * @returns A serializable object whose values are all strings.
 * @throws If any lookup fails. A macro call then fails the build at the invalid token path.
 *
 * @example
 * import { tokens } from '@earthlings/vanilla-extract-plugin-bun/macros/theme' with { type: 'macro' }
 * const palette = tokens({ color: { brand: '#6046ee', paper: 'white' } }, {
 *   foreground: 'color.brand',
 *   background: 'color.paper',
 * })
 * // The result is { foreground: '#6046ee', background: 'white' }.
 */
export function tokens(
  tokenSource: Record<string, unknown>,
  mapping: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(mapping).map(([key, path]) => [key, token(tokenSource, path)]))
}
