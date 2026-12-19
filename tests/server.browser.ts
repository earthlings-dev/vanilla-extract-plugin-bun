import { expect, test } from '@playwright/test'

import { chromiumView } from './chromium'
import { editStyles } from './styleEdits'

test('the development server updates styles while preserving browser state', async ({ page }) => {
  const errors: Error[] = []
  page.on('pageerror', (err) => errors.push(err))
  await editStyles(chromiumView(page))
  expect(errors).toEqual([])
})
