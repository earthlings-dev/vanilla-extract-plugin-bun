import { describe, expect, test } from 'bun:test'

import plugin from '../src/eslint-plugin'
import { VANILLA_EXTRACT_SOURCE } from '../src/eslint/vanillaExtractImports'
import { createRuleTester } from './lint-helpers'

const VE_STYLE_IMPORT = "import { style } from '@vanilla-extract/css'"

test('VANILLA_EXTRACT_SOURCE equals @vanilla-extract/css', () => {
  expect(VANILLA_EXTRACT_SOURCE).toBe('@vanilla-extract/css')
})

const ruleTester = createRuleTester()

// ---------------------------------------------------------------------------
// createStyleCallChecker with { exactArgs: 1 }
// Tested via no-single-style-object-array which passes { exactArgs: 1 } to
// createRuleHelpers. The checker should ONLY match calls with exactly 1 arg,
// so 0-arg and 2+-arg style() calls must be valid (not flagged).
// ---------------------------------------------------------------------------
describe('createStyleCallChecker with exactArgs: 1', () => {
  const rule = plugin.rules['no-single-style-object-array']

  ruleTester.run('ignores style() with zero args', rule, {
    valid: [
      {
        code: `${VE_STYLE_IMPORT}; style()`,
      },
    ],
    invalid: [],
  })

  ruleTester.run('ignores style() with two args', rule, {
    valid: [
      {
        code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }], { debug: true })`,
      },
    ],
    invalid: [],
  })

  ruleTester.run('flags single-arg style() with single-element array', rule, {
    valid: [],
    invalid: [
      {
        code: `${VE_STYLE_IMPORT}; style([{ color: 'red' }])`,
        errors: [{ messageId: 'preferObject' }],
        output: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
      },
    ],
  })
})

// ---------------------------------------------------------------------------
// createStyleCallChecker with { minArgs: 1 }
// Tested via no-inline-theme-vars which passes { minArgs: 1 } to
// createRuleHelpers. Calls with 0 args should pass through unchecked.
// ---------------------------------------------------------------------------
describe('createStyleCallChecker with minArgs: 1', () => {
  const rule = plugin.rules['no-inline-theme-vars']

  ruleTester.run('ignores style() with zero args', rule, {
    valid: [
      {
        code: `${VE_STYLE_IMPORT}; style()`,
      },
    ],
    invalid: [],
  })

  ruleTester.run('flags style() with 1 arg containing inline var', rule, {
    valid: [],
    invalid: [
      {
        code: `${VE_STYLE_IMPORT}; style({ color: 'var(--color)' })`,
        errors: [{ messageId: 'noInlineThemeVar' }],
        output: null,
      },
    ],
  })

  ruleTester.run('flags style() with 2+ args containing inline var', rule, {
    valid: [],
    invalid: [
      {
        code: `${VE_STYLE_IMPORT}; style({ color: 'var(--color)' }, { debug: true })`,
        errors: [{ messageId: 'noInlineThemeVar' }],
        output: null,
      },
    ],
  })
})

// ---------------------------------------------------------------------------
// createStyleCallChecker with no opts (defaults to minArgs: 0)
// Tested via no-unused-style which calls createRuleHelpers(sourceCode) with
// no styleCallOpts. The checker should match style() calls with any number
// of arguments, including zero.
// ---------------------------------------------------------------------------
describe('createStyleCallChecker with no opts (minArgs defaults to 0)', () => {
  const rule = plugin.rules['no-unused-style']

  ruleTester.run('flags bare style() with zero args as unused', rule, {
    valid: [],
    invalid: [
      {
        code: `${VE_STYLE_IMPORT}; style()`,
        errors: [{ messageId: 'unusedStyleCall' }],
        output: null,
      },
    ],
  })

  ruleTester.run('flags style({}) with one arg as unused', rule, {
    valid: [],
    invalid: [
      {
        code: `${VE_STYLE_IMPORT}; style({ color: 'red' })`,
        errors: [{ messageId: 'unusedStyleCall' }],
        output: null,
      },
    ],
  })
})

// ---------------------------------------------------------------------------
// createRuleHelpers provides ImportSpecifier visitor that only tracks imports
// from @vanilla-extract/css. Arbitrary style() calls from other sources
// must NOT be flagged by any rule that uses the helpers.
// ---------------------------------------------------------------------------
describe('createRuleHelpers only tracks @vanilla-extract/css imports', () => {
  ruleTester.run(
    'no-single-style-object-array ignores non-VE style()',
    plugin.rules['no-single-style-object-array'],
    {
      valid: [
        {
          code: "const style = (x: any) => x; style([{ color: 'red' }])",
        },
        {
          code: "import { style } from 'other-library'; style([{ color: 'red' }])",
        },
      ],
      invalid: [],
    },
  )

  ruleTester.run('no-unused-style ignores non-VE style()', plugin.rules['no-unused-style'], {
    valid: [
      {
        code: "const style = (x: any) => x; style({ color: 'red' })",
      },
      {
        code: "import { style } from 'some-other-lib'; style({ color: 'red' })",
      },
    ],
    invalid: [],
  })

  ruleTester.run('no-inline-theme-vars ignores non-VE style()', plugin.rules['no-inline-theme-vars'], {
    valid: [
      {
        code: "const style = (x: any) => x; style({ color: 'var(--color)' })",
      },
      {
        code: "import { style } from 'another-css-lib'; style({ color: 'var(--color)' })",
      },
    ],
    invalid: [],
  })
})
