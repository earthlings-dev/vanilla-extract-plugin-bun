import {
  assignVars,
  createGlobalVar,
  createTheme,
  createThemeContract,
  createVar,
  fallbackVar,
  generateIdentifier,
  style,
} from '@vanilla-extract/css'

export const opacityVar = createVar({
  syntax: '<number>',
  inherits: false,
  initialValue: '1',
})

export const globalColor = createGlobalVar('my-global-color')

const contract = createThemeContract({ fg: null, bg: null, spacing: null })
export const vars = contract

export const themeClass = createTheme(contract, {
  fg: 'black',
  bg: 'white',
  spacing: '8px',
})

export const overridden = style({
  vars: assignVars(contract, {
    fg: 'red',
    bg: 'pink',
    spacing: '16px',
  }),
})

const maybeDefined = createVar()

export const withFallback = style({
  color: fallbackVar(maybeDefined, 'blue'),
})

const anotherVar = createVar()

export const withChainedFallback = style({
  color: fallbackVar(maybeDefined, anotherVar, 'green'),
})

export const customId = generateIdentifier('my-custom')

// A6: generateIdentifier options object overload (debugFileName: false suppresses file prefix)
export const optsId = generateIdentifier({ debugId: 'opts-test', debugFileName: false })

export const propertyStyled = style({
  opacity: opacityVar,
})

// A2: createGlobalVar with @property declaration (2-arg overload)
export const globalLength = createGlobalVar('my-global-length', {
  syntax: '<length>',
  inherits: true,
  initialValue: '0px',
})

// A1: createTheme 1-arg overload — auto-generates contract + class, returns [className, vars]
export const [autoThemeClass, autoThemeVars] = createTheme({
  accent: '#ff0000',
  muted: '#999999',
})
