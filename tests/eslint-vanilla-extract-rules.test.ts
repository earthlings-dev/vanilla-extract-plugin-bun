import plugin from '../src/eslint-plugin'
import { createRuleTester } from './lint-helpers'

const VE_STYLE_IMPORT = "import { style } from '@vanilla-extract/css'"

const ruleTester = createRuleTester()

ruleTester.run('no-single-style-object-array', plugin.rules['no-single-style-object-array'], {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
    },
    {
      code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }, 'className'])`,
    },
  ],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; style([/* keep */{}])`,
      errors: [{ messageId: 'preferObject' }],
      output: null,
    },
    {
      code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }])`,
      errors: [{ messageId: 'preferObject' }],
      output: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
    },
  ],
})

ruleTester.run('prefer-style-array-composition', plugin.rules['prefer-style-array-composition'], {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; style({ selectors: { '&:hover': { color: 'red' } } })`,
    },
    {
      code: `${VE_STYLE_IMPORT}; const other = style({}); style([other])`,
    },
  ],
  invalid: [
    {
      code: [
        `${VE_STYLE_IMPORT};`,
        'const other = style({});',
        'export const composed = style({ selectors: { [`&${other}`]: {} } });',
      ].join('\n'),
      errors: [
        {
          messageId: 'preferArrayComposition',
          suggestions: [
            {
              messageId: 'suggestArrayComposition',
              output: [
                `${VE_STYLE_IMPORT};`,
                'const other = style({});',
                'export const composed = style([other]);',
              ].join('\n'),
            },
          ],
        },
      ],
      output: null,
    },
  ],
})

ruleTester.run('no-global-style-outside-css', plugin.rules['no-global-style-outside-css'], {
  valid: [
    {
      code: "import { globalStyle } from '@vanilla-extract/css'; globalStyle('body', { color: 'red' })",
      filename: 'styles.css.ts',
    },
  ],
  invalid: [
    {
      code: "import { globalStyle } from '@vanilla-extract/css'; globalStyle('body', { color: 'red' })",
      filename: 'styles.ts',
      errors: [{ messageId: 'noGlobalOutsideCss' }],
      output: null,
    },
  ],
})

ruleTester.run('style-export-name', plugin.rules['style-export-name'], {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; export const button = style({})`,
    },
  ],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; export const styles = style({})`,
      errors: [{ messageId: 'disallowedName' }],
      output: null,
    },
  ],
})

ruleTester.run('no-inline-theme-vars', plugin.rules['no-inline-theme-vars'], {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; const vars = { color: 'red' }; style({ color: vars.color })`,
    },
  ],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; style({ color: 'var(--color)' })`,
      errors: [{ messageId: 'noInlineThemeVar' }],
      output: null,
    },
    {
      code: "import { globalStyle } from '@vanilla-extract/css'; globalStyle('body', { color: '--color' })",
      errors: [{ messageId: 'noInlineThemeVar' }],
      output: null,
    },
  ],
})

ruleTester.run('no-unused-style', plugin.rules['no-unused-style'], {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; export const button = style({})`,
    },
    {
      code: `${VE_STYLE_IMPORT}; const button = style({}); button;`,
    },
  ],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
      errors: [{ messageId: 'unusedStyleCall' }],
      output: null,
    },
    {
      code: `${VE_STYLE_IMPORT}; const button = style({})`,
      errors: [{ messageId: 'unusedStyleExport' }],
      output: null,
    },
  ],
})
