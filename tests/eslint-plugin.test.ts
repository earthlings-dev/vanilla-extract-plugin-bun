import plugin from '../src/eslint-plugin'
import { checkWorkerImports, createRuleTester } from './lint-helpers'

const VE_STYLE_IMPORT = "import { style } from '@vanilla-extract/css'"
const MSG_SUGGEST_USE_STYLE = 'suggestUseStyle'
const MSG_REDUNDANT_SAFE = 'redundantSafe'

const rule = plugin.rules['omit-redundant-style']

const ruleTester = createRuleTester()

ruleTester.run('omit-redundant-style', rule, {
  valid: [
    {
      code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }, { display: 'block' }])`,
    },
  ],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; style([/* keep */'class'])`,
      errors: [{ messageId: 'redundant' }],
      output: null,
    },
    {
      code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }])`,
      errors: [
        {
          messageId: 'redundant',
          suggestions: [
            {
              messageId: MSG_SUGGEST_USE_STYLE,
              output: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
            },
          ],
        },
      ],
      output: null,
    },
    {
      code: `${VE_STYLE_IMPORT}; style(['my-class'])`,
      errors: [{ messageId: MSG_REDUNDANT_SAFE }],
      output: `${VE_STYLE_IMPORT}; 'my-class'`,
    },
    {
      code: `${VE_STYLE_IMPORT}; const className = 'my-class'; style([className])`,
      errors: [
        {
          messageId: 'redundantNeedsTypeInfo',
          suggestions: [
            {
              messageId: MSG_SUGGEST_USE_STYLE,
              output: `${VE_STYLE_IMPORT}; const className = 'my-class'; style(className)`,
            },
          ],
        },
      ],
      output: null,
    },
    {
      code: `${VE_STYLE_IMPORT}; const className = 'my-class'; style([className])`,
      errors: [{ messageId: 'redundant' }],
      output: null,
      options: [{ reportOnly: true }],
    },
    {
      code: `${VE_STYLE_IMPORT}; const className = 'my-class'; style([className])`,
      errors: [
        {
          messageId: 'redundantNeedsTypeInfo',
          suggestions: [
            {
              messageId: MSG_SUGGEST_USE_STYLE,
              output: `${VE_STYLE_IMPORT}; const className = 'my-class'; style(className)`,
            },
          ],
        },
      ],
      output: null,
      options: [{ requireTypeInfoForFix: true }],
    },
    {
      code: `${VE_STYLE_IMPORT}; const className = getClassName(); style([className])`,
      errors: [{ messageId: 'redundant' }],
      output: `${VE_STYLE_IMPORT}; const className = getClassName(); style(className)`,
      options: [{ mode: 'aggressive' }],
    },
  ],
})

const typedFilename = 'tests/fixtures/eslint-plugin/fixture.ts'

ruleTester.run('omit-redundant-style (type-aware)', rule, {
  valid: [],
  invalid: [
    {
      code: `${VE_STYLE_IMPORT}; const className: string = 'my-class'; style([className])`,
      errors: [{ messageId: MSG_REDUNDANT_SAFE }],
      output: `${VE_STYLE_IMPORT}; const className: string = 'my-class'; className`,
      filename: typedFilename,
    },
    {
      code: `${VE_STYLE_IMPORT}; const name: string = 'world'; style([\`hello-\${name}\`])`,
      errors: [{ messageId: MSG_REDUNDANT_SAFE }],
      output: `${VE_STYLE_IMPORT}; const name: string = 'world'; \`hello-\${name}\``,
      filename: typedFilename,
      options: [{ allowTemplateWithExpressions: true }],
    },
  ],
})

checkWorkerImports()
