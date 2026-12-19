/** Run the same browser observations on a Playwright page and on Bun's WebKit host. */
import assert from 'node:assert/strict'
import { copyFile, cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export interface View {
  visit(url: string): Promise<unknown>
  click(selector: string): Promise<void>
  fill(selector: string, value: string): Promise<void>
  read(expression: string): Promise<unknown>
}

export async function until(view: View, expression: string, expected: unknown) {
  const end = performance.now() + 5500
  let result: unknown
  do {
    result = await view.read(expression)
    if (result === expected) return
    await Bun.sleep(20)
  } while (performance.now() < end)
  assert.equal(result, expected, expression)
}

async function withServer(command: string[], cwd: string, run: (url: string) => Promise<void>) {
  const child = Bun.spawn(command, {
    cwd,
    stdout: 'pipe',
    stderr: 'inherit',
    env: { ...process.env, PORT: '0', ...(command.length === 1 && { PATH: '' }) },
  })
  const reader = child.stdout.getReader()
  const timer = setTimeout(() => child.kill(), 20000)
  try {
    let output = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new Error('Server failed to start ' + output)
      output += new TextDecoder().decode(value)
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(output)?.[0]
      if (url) {
        clearTimeout(timer)
        await run(url)
        break
      }
    }
  } finally {
    clearTimeout(timer)
    child.kill()
    await child.exited
    reader.releaseLock()
  }
}

const button = 'document.querySelector("button")'
const blue = 'rgb(20, 80, 140)'
async function booking(view: View, url: string) {
  const html = await (await fetch(url)).text()
  assert.match(html, /<button[^>]*class=/)
  assert.match(html, /rel="stylesheet"/)
  await view.visit(url)
  await until(view, 'document.querySelector("#root").dataset.hydrated', 'true')
  await until(view, `getComputedStyle(${button}).backgroundColor`, blue)
  await view.fill('input', 'preserved')
  await view.click('button')
  await until(view, button + '?.textContent', 'Reservations 1')
  await view.click('a[href="/account"]')
  await until(view, 'document.querySelector("h1")?.textContent', 'Account')
  await until(view, 'getComputedStyle(document.querySelector("h1")).backgroundColor', blue)
  await view.click('a[href="/"]')
  await until(view, button + '?.textContent', 'Reservations 0')
  await view.click('button')
  await until(view, button + '?.textContent', 'Reservations 2')
  assert.equal(await view.read('document.querySelector("input").value'), 'preserved')
}

const fixture = resolve(import.meta.dir, '../integration/solid')

/** Run a real paired application or copy the executable out of its build tree before launching it. */
export async function solidScenario(view: View, mode: 'server' | 'jit' | 'aot' | 'dev') {
  const dir = await mkdtemp(join(fixture, '.tmp-solid-'))
  try {
    await cp(join(fixture, 'src'), join(dir, 'src'), { recursive: true })
    if (mode === 'dev') {
      for (const file of ['dev.ts', 'dev.html', 'bunfig.toml'])
        await copyFile(join(fixture, file), join(dir, file))
      return await withServer([process.execPath, 'dev.ts'], dir, async (url) => {
        await view.visit(url)
        await until(view, button + '?.textContent', 'Preview 0')
        await until(view, `getComputedStyle(${button}).backgroundColor`, blue)
        await view.fill('input', 'retained')
        await view.click('button')
        await until(view, button + '?.textContent', 'Preview 1')
        await Bun.write(join(dir, 'src/tokens.ts'), "export const tone='red'")
        await until(view, `getComputedStyle(${button}).backgroundColor`, 'rgb(255, 0, 0)')
        assert.equal(await view.read(button + '.textContent'), 'Preview 1')
        assert.equal(await view.read('document.querySelector("input").value'), 'retained')
      })
    }
    const command = [process.execPath, '../host.ts', mode]
    if (mode === 'server') return await withServer(command, dir, (url) => booking(view, url))
    const built = Bun.spawn(command, { cwd: dir, stdout: 'inherit', stderr: 'inherit', timeout: 60000 })
    assert.equal(await built.exited, 0)
    const standalone = await mkdtemp(join(tmpdir(), 've-release-'))
    try {
      const path = join(standalone, 'booking')
      await copyFile(join(dir, 'dist/booking'), path)
      await rm(dir, { recursive: true, force: true })
      await withServer([path], standalone, (url) => booking(view, url))
    } finally {
      await rm(standalone, { recursive: true, force: true })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
export const modes = ['server', 'dev', 'jit', 'aot'] as const
