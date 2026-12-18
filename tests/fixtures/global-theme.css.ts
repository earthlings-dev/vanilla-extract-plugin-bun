import {
  createGlobalTheme,
  createGlobalThemeContract,
  createThemeContract,
  style,
} from '@vanilla-extract/css'

export const globalVars = createGlobalThemeContract({
  color: { brand: 'color-brand', text: 'color-text' },
  font: { body: 'font-body' },
})

createGlobalTheme(':root', globalVars, {
  color: { brand: '#0066cc', text: '#333333' },
  font: { body: 'system-ui' },
})

export const mappedVars = createGlobalThemeContract(
  { color: { primary: 'brand-primary', secondary: 'brand-secondary' } },
  (_value, path) => `prefix-${path.join('-')}`,
)

// Use createThemeContract + 3-arg createGlobalTheme to test the
// auto-vars pattern (the 2-arg overload of createGlobalTheme cannot be
// used as a variable initializer because the debug ID transform appends
// a string arg3, which Boolean(arg3) interprets as "contract provided").
export const autoVars = createThemeContract({
  size: { small: null, medium: null, large: null },
})

createGlobalTheme('.my-theme', autoVars, {
  size: { small: '4px', medium: '8px', large: '16px' },
})

export const themed = style({
  color: globalVars.color.text,
  fontFamily: globalVars.font.body,
})
