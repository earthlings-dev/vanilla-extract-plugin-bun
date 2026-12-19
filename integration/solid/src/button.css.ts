import { style } from '@vanilla-extract/css'

import { tone } from './tokens'
export const button = style({ backgroundColor: tone, color: 'white', padding: 12, borderRadius: 8 })
