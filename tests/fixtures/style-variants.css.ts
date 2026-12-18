import { style, styleVariants } from '@vanilla-extract/css'

export const colorVariants = styleVariants({
  red: { color: 'red' },
  blue: { color: 'blue' },
  green: { color: 'green' },
})

export const sizeVariants = styleVariants({ small: 12, medium: 16, large: 20 }, (fontSize) => ({
  fontSize: `${String(fontSize)}px`,
}))

const base = style({ padding: '8px' })

export const composedVariants = styleVariants({
  primary: [base, { backgroundColor: 'blue', color: 'white' }],
  secondary: [base, { backgroundColor: 'gray', color: 'black' }],
})

const partA = style({ color: 'red' })
const partB = style({ fontWeight: 'bold' })
export const composed = style([partA, partB])
