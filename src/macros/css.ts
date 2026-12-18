/**
 * Compute CSS values from constants. A macro import lets Bun inline the return value at the call site.
 * Use an ordinary import when the arguments depend on runtime state.
 *
 * @module macros/css
 */

/**
 * Interpolate two six-digit RGB hex colors. A weight of zero selects the first color and one selects the second.
 * Round each channel to the nearest integer and preserve leading zeros in the result.
 *
 * @param color1 Starting color in `#rrggbb` form.
 * @param color2 Ending color in the same form.
 * @param weight Fraction of the second color, from 0 to 1. The function does not clamp the value.
 * @returns A lowercase RGB hex string for valid inputs. Named colors, shorthand hex, and alpha channels require conversion first.
 *
 * @example
 * import { mixColors } from '@earthlings/vanilla-extract-plugin-bun/macros/css' with { type: 'macro' }
 * const purple = mixColors('#ff0000', '#0000ff', 0.5)
 * // '#800080'
 */
export function mixColors(color1: string, color2: string, weight: number): string {
  const hex = (c: string) => Number.parseInt(c.slice(1), 16)
  const r = (h: number) => (h >> 16) & 0xff
  const g = (h: number) => (h >> 8) & 0xff
  const b = (h: number) => h & 0xff
  const mix = (a: number, bv: number) => Math.round(a + (bv - a) * weight)

  const h1 = hex(color1)
  const h2 = hex(color2)
  const mr = mix(r(h1), r(h2))
  const mg = mix(g(h1), g(h2))
  const mb = mix(b(h1), b(h2))

  return `#${((1 << 24) + (mr << 16) + (mg << 8) + mb).toString(16).slice(1)}`
}

/**
 * Multiply a base pixel value by each factor and preserve the caller's order.
 * Use the resulting strings directly in padding, margin, or gap declarations.
 *
 * @param config The base in pixels and the scale factors, including zero or fractional steps.
 * @returns One CSS pixel length per multiplier. An empty list yields an empty array.
 *
 * @example
 * import { spacingScale } from '@earthlings/vanilla-extract-plugin-bun/macros/css' with { type: 'macro' }
 * const spacing = spacingScale({ base: 4, multipliers: [0, 1, 2, 4] })
 * // ['0px', '4px', '8px', '16px']
 */
export function spacingScale(config: { base: number; multipliers: number[] }): string[] {
  return config.multipliers.map((m) => `${String(config.base * m)}px`)
}

/**
 * Center the geometric progression on the middle step. Negative exponents produce the smaller steps.
 * Round pixel values to two decimal places and omit empty step names.
 *
 * @param config The base in pixels, the ratio between adjacent sizes, and ordered step names.
 * @returns A map of step names to CSS pixel lengths. For an even number of names, the second middle name receives the base size.
 *
 * @example
 * import { typeScale } from '@earthlings/vanilla-extract-plugin-bun/macros/css' with { type: 'macro' }
 * const sizes = typeScale({ base: 16, ratio: 1.25, steps: ['small', 'body', 'heading'] })
 * // { small: '12.8px', body: '16px', heading: '20px' }
 */
export function typeScale(config: { base: number; ratio: number; steps: string[] }): Record<string, string> {
  const { base, ratio, steps } = config
  const midpoint = Math.floor(steps.length / 2)
  return Object.fromEntries(
    steps.flatMap((step, i) => {
      if (!step) return []
      const exponent = i - midpoint
      const size = base * Math.pow(ratio, exponent)
      return [[step, `${String(Math.round(size * 100) / 100)}px`]] as const
    }),
  )
}
