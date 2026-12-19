/** Chromium runs the same application, dev server, and deployment checks as WebKit. */
import { expect, test } from '@playwright/test'

import { modes, solidScenario } from './browser'
import { chromiumView } from './chromium'
import { navigateStyles } from './routeBrowser'

test('a nested page receives a font, an image, and lazy route styles', async ({ page }) => {
  await navigateStyles(chromiumView(page))
})

for (const mode of modes)
  test('Solid ' + mode + ' retains styled interactions', async ({ page }) => {
    test.setTimeout(90000)
    const errors: Error[] = []
    page.on('pageerror', (err) => errors.push(err))
    await solidScenario(chromiumView(page), mode)
    expect(errors).toEqual([])
  })
