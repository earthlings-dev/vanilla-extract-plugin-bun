/**
 * Apply edits through a running HTML server and let Chromium observe actual computed styles.
 * A full page reload would also update the colors. Keeping a user-entered value across the sequence distinguishes hot replacement from that fallback.
 * Wait for the diagnostic before repairing the theme so the two saves cannot be coalesced into one successful update.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { uniqueOutdir } from './test-helpers'

test('the development server updates styles while preserving browser state', async ({ page }) => {
  const root = uniqueOutdir('server')
  const write = (file: string, source: string) => Bun.write(join(root, file), source)
  const style = (value: string) => `import { globalStyle } from '@vanilla-extract/css'
import tokens from './tokens.json'
globalStyle('h1',{color:${value}})`
  const url = Promise.withResolvers<string>()
  await write(
    'index.html',
    '<!doctype html><html><head></head><body><h1>Test</h1><input><script type="module" src="./client.ts"></script></body></html>',
  )
  await write(
    'server.ts',
    `import html from './index.html'
const server=Bun.serve({hostname:'127.0.0.1',port:0,development:{hmr:true},routes:{'/':html}})
process.on('message',()=>{ server.stop(true); process.exit(0) })
process.send(server.url.href)`,
  )
  await write('bunfig.toml', '[serve.static]\nplugins = ["./plugin.ts"]\n')
  await write('plugin.ts', `import plugin from '../../src/index'; export default plugin({development:true})`)
  const client = "document.querySelector('h1').id='ready'; import.meta.hot.accept()"
  await write('client.ts', `import './heading.css.ts'\n${client}`)
  await write('tokens.json', '{"color":"red"}')
  await write('heading.css.ts', style('tokens.color'))
  const proc = Bun.spawn([process.execPath, 'server.ts'], {
    cwd: root,
    ipc: (data: string) => url.resolve(data),
    stderr: 'inherit',
    stdout: 'inherit',
    onExit: () => url.reject(new Error('Development server stopped')),
  })
  try {
    const errors: Error[] = []
    page.on('pageerror', (err) => errors.push(err))
    await page.goto(await url.promise)
    const input = page.locator('input')
    const heading = page.locator('h1')
    await expect(heading).toHaveCSS('color', 'rgb(255, 0, 0)')
    await expect(heading).toHaveId('ready')
    await input.fill('preserved')
    await write('heading.css.ts', style('"blue"'))
    await expect(heading).toHaveCSS('color', 'rgb(0, 0, 255)')
    await write('heading.css.ts', style('tokens.color'))
    await expect(heading).toHaveCSS('color', 'rgb(255, 0, 0)')
    await write('tokens.json', '{"color":"green"}')
    await expect(heading).toHaveCSS('color', 'rgb(0, 128, 0)')
    await write('palette.css.ts', "export const tone='purple'")
    await write('heading.css.ts', `import {tone} from './palette.css.ts';\n` + style('tone'))
    await expect(heading).toHaveCSS('color', 'rgb(128, 0, 128)')
    await write('palette.css.ts', 'export const tone=;')
    await expect(page.locator('bun-hmr')).toContainText('Unexpected token')
    await write('palette.css.ts', "export const tone='orange'")
    await expect(heading).toHaveCSS('color', 'rgb(255, 165, 0)')
    await write('client.ts', client)
    await expect(heading).toHaveCSS('color', 'rgb(0, 0, 0)')
    await expect(input).toHaveValue('preserved')
    expect(errors).toEqual([])
  } finally {
    if (proc.exitCode === null) proc.send('stop')
    await proc.exited
    await rm(root, { recursive: true, force: true })
  }
})
