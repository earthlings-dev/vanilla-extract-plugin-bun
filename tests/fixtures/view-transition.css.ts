import { createViewTransition, style } from '@vanilla-extract/css'

export const fadeTransition = createViewTransition()

export const transitioned = style({
  viewTransitionName: fadeTransition,
})
