import { fontFace, globalFontFace, globalKeyframes, keyframes, style } from '@vanilla-extract/css'

export const fadeIn = keyframes({
  '0%': { opacity: 0 },
  '100%': { opacity: 1 },
})

globalKeyframes('globalSpin', {
  '0%': { transform: 'rotate(0deg)' },
  '100%': { transform: 'rotate(360deg)' },
})

export const myFont = fontFace({
  src: 'local("Arial")',
  fontWeight: '400',
})

export const myFontMulti = fontFace([
  { src: 'local("Helvetica")', fontWeight: '400' },
  { src: 'local("Arial")', fontWeight: '700' },
])

globalFontFace('GlobalCustomFont', {
  src: 'local("Times New Roman")',
})

export const animated = style({
  animationName: fadeIn,
  animationDuration: '1s',
  fontFamily: myFont,
})
