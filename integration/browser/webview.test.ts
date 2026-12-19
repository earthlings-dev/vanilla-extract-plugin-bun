/** Explicitly require JavaScriptCore. A Chrome fallback would repeat the Chromium job. */
import { expect, test } from 'bun:test'

import { modes, solidScenario, type View } from '../../tests/browser'
import { navigateStyles } from '../../tests/routeBrowser'
import { editStyles } from '../../tests/styleEdits'

for (const mode of [...modes, 'edits', 'assets'] as const)
  test(
    'WebKit Solid ' + mode + ' retains styled interactions',
    async () => {
      using view = new Bun.WebView({ backend: 'webkit' })
      await view.navigate('about:blank')
      expect(String(await view.evaluate('navigator.userAgent'))).not.toContain('Chrome/')
      const driver: View = {
        visit: (url) => view.navigate(url),
        click: (selector) => view.click(selector, { timeout: 5000 }),
        async fill(selector, value) {
          await view.click(selector)
          await view.type(value)
        },
        read: (expression) => view.evaluate(expression),
      }
      if (mode === 'edits') await editStyles(driver)
      else if (mode === 'assets') await navigateStyles(driver)
      else await solidScenario(driver, mode)
    },
    90000,
  )
