import {
  createMapValueFn,
  createNormalizeValueFn,
  createSprinkles,
  defineProperties,
} from '@vanilla-extract/sprinkles'

const unconditionalProps = defineProperties({
  properties: {
    textAlign: ['left', 'center', 'right'],
    fontWeight: { normal: '400', bold: '700' },
  },
})

const responsiveProps = defineProperties({
  conditions: {
    mobile: {},
    tablet: { '@media': 'screen and (min-width: 768px)' },
    desktop: { '@media': 'screen and (min-width: 1024px)' },
    hover: { selector: '&:hover' },
  },
  defaultCondition: 'mobile',
  responsiveArray: ['mobile', 'tablet', 'desktop'],
  properties: {
    display: ['flex', 'block', 'none', 'grid'],
    paddingTop: { small: '4px', medium: '8px', large: '16px' },
    paddingBottom: { small: '4px', medium: '8px', large: '16px' },
  },
  shorthands: {
    paddingY: ['paddingTop', 'paddingBottom'],
  },
})

const layeredProps = defineProperties({
  '@layer': 'sprinkles-layer',
  properties: {
    cursor: ['pointer', 'default'],
  },
})

export const sprinkles = createSprinkles(unconditionalProps, responsiveProps, layeredProps)

export const mapResponsiveValue = createMapValueFn(responsiveProps)
export const normalizeResponsiveValue = createNormalizeValueFn(responsiveProps)

export const preComposed = sprinkles({
  display: 'flex',
  textAlign: 'center',
  paddingTop: { mobile: 'small', tablet: 'medium', desktop: 'large' },
})

export const withShorthand = sprinkles({
  paddingY: 'medium',
})

export const responsiveArray = sprinkles({
  display: ['block', 'flex', 'grid'],
})
