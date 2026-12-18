import { style } from '@vanilla-extract/css'
import { recipe } from '@vanilla-extract/recipes'

const baseClass = style({ padding: '8px' })

export const buttonRecipe = recipe({
  base: baseClass,
  variants: {
    size: {
      small: { fontSize: '12px' },
      medium: { fontSize: '14px' },
      large: { fontSize: '16px' },
    },
    variant: {
      primary: { backgroundColor: 'blue', color: 'white' },
      secondary: { backgroundColor: 'gray', color: 'black' },
    },
    rounded: {
      true: { borderRadius: '9999px' },
      false: { borderRadius: '4px' },
    },
  },
  compoundVariants: [
    {
      variants: { size: 'small', variant: 'primary' },
      style: { textTransform: 'uppercase' },
    },
    {
      variants: { size: 'large', rounded: true },
      style: { padding: '16px 32px' },
    },
  ],
  defaultVariants: {
    size: 'medium',
    variant: 'primary',
    rounded: false,
  },
})

export const cardRecipe = recipe({
  base: [baseClass, { border: '1px solid #ccc', boxShadow: '0 2px 4px rgba(0,0,0,0.1)' }],
  variants: {
    elevation: {
      low: { boxShadow: '0 1px 2px rgba(0,0,0,0.1)' },
      high: { boxShadow: '0 4px 8px rgba(0,0,0,0.2)' },
    },
  },
})
