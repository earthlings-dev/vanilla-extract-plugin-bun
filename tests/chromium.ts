import type { Page } from '@playwright/test'

import type { View } from './browser'

export function chromiumView(page: Page): View {
  return {
    visit: (url) => page.goto(url),
    click: (selector) => page.click(selector, { timeout: 5000 }),
    fill: (selector, value) => page.fill(selector, value, { timeout: 5000 }),
    read: (expression) => page.evaluate(expression),
  }
}
