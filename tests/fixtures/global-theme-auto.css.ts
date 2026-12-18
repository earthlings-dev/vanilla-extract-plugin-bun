import { createGlobalTheme, style } from '@vanilla-extract/css'

export const autoVars = createGlobalTheme(':root', {
  spacing: { small: '4px', medium: '8px', large: '16px' },
  color: { fg: '#000', bg: '#fff' },
})

export const autoStyled = style({
  padding: autoVars.spacing.medium,
  color: autoVars.color.fg,
})
