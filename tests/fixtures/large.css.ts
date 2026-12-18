import { style } from '@vanilla-extract/css'

export const bigClasses = Array.from({ length: 200 }, (_, index) =>
  style({
    padding: index,
    margin: index,
    borderRadius: index % 8,
    borderWidth: index % 4,
  }),
)
