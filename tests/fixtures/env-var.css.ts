import { style } from '@vanilla-extract/css'

declare global {
  namespace NodeJS {
    interface ProcessEnv {
      CUSTOM_COLOR?: string
    }
  }
}

export const envBox = style({
  color: process.env.NODE_ENV === 'production' ? 'black' : 'red',
})

export const customEnvBox = style({
  color: process.env.CUSTOM_COLOR ?? 'blue',
})
