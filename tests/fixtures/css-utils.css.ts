/**
 * Fixture exercising @vanilla-extract/css-utils `calc` API.
 * No upstream .css.ts fixtures exist for this package.
 */
import { createVar, globalStyle, style } from '@vanilla-extract/css'
import { calc } from '@vanilla-extract/css-utils'

export const baseSize = createVar()
export const spacing = createVar()

export const container = style({
  vars: {
    [baseSize]: '16px',
    [spacing]: '8px',
  },
  fontSize: baseSize,
  padding: spacing,
})

// calc.add / calc.subtract
export const addSubtract = style({
  width: calc.add(baseSize, spacing),
  height: calc.subtract('100vh', '64px'),
})

// calc.multiply / calc.divide
export const multiplyDivide = style({
  padding: calc.multiply(spacing, 2),
  margin: calc.divide(baseSize, 4),
})

// calc.negate
export const negated = style({
  marginTop: calc.negate(spacing),
})

// Chained calc API
export const chained = style({
  width: calc(baseSize).multiply(3).add(spacing).toString(),
  maxWidth: calc('100%').subtract(calc.multiply(spacing, 2)).toString(),
})

// calc in globalStyle
globalStyle(`html .${container}`, {
  lineHeight: calc.multiply(baseSize, 1.5),
})
