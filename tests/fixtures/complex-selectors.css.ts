import { createContainer, style } from '@vanilla-extract/css'

export const interactive = style({
  color: 'blue',
  ':hover': { color: 'darkblue' },
  ':focus': { outline: '2px solid blue' },
  ':active': { color: 'navy' },
  ':first-child': { marginTop: '0' },
})

export const withPseudo = style({
  position: 'relative',
  '::before': { content: '""', display: 'block' },
  '::after': { content: '""', display: 'block' },
})

export const complex = style({
  selectors: {
    '&:hover': { backgroundColor: 'lightgray' },
    'html[data-theme="dark"] &': { color: 'white' },
  },
})

export const mediaQuery = style({
  fontSize: '14px',
  '@media': {
    'screen and (min-width: 768px)': { fontSize: '16px' },
    'screen and (min-width: 1024px)': { fontSize: '18px' },
  },
})

export const supportsGrid = style({
  display: 'flex',
  '@supports': {
    '(display: grid)': { display: 'grid' },
  },
})

export const myContainer = createContainer()

export const containerEl = style({
  containerType: 'inline-size',
  containerName: myContainer,
})

export const containerQuery = style({
  fontSize: '14px',
  '@container': {
    [`${myContainer} (min-width: 400px)`]: { fontSize: '18px' },
  },
})
