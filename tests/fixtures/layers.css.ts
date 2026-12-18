import {
  createGlobalTheme,
  createThemeContract,
  globalLayer,
  globalStyle,
  layer,
  style,
} from '@vanilla-extract/css'

export const baseLayer = layer()
const componentsLayer = globalLayer('components')
export const childLayer = layer({ parent: componentsLayer })

// A3: globalLayer with parent option
export const buttonsLayer = globalLayer({ parent: componentsLayer }, 'buttons')

globalLayer('utilities')

export const layeredStyle = style({
  '@layer': {
    [baseLayer]: {
      color: 'red',
    },
  },
})

export const childLayeredStyle = style({
  '@layer': {
    [childLayer]: {
      fontSize: '16px',
    },
  },
})

globalStyle('a', {
  '@layer': {
    [baseLayer]: {
      textDecoration: 'none',
    },
  },
})

// A5: @layer key in createGlobalTheme tokens — assigns theme vars within a cascade layer
const layeredContract = createThemeContract({ primary: null, secondary: null })
export const layeredThemeVars = layeredContract

createGlobalTheme(':root', layeredContract, {
  '@layer': baseLayer,
  primary: '#0066cc',
  secondary: '#009933',
})
