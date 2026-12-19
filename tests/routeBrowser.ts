/** Verify links from a nested document. The image and font must be fetched from the public build. */
import assert from 'node:assert/strict'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { buildStyleApplication } from '../src/application'
import { injectCriticalCss } from '../src/criticalCss'
import { until, type View } from './browser'
import { fixturesDir, uniqueOutdir } from './test-helpers'
import { upstream } from './upstream-helpers'

export async function navigateStyles(view: View) {
  const root = uniqueOutdir('navigation')
  const path = (name: string) => join(root, name)
  const write = (name: string, text: string) => Bun.write(path(name), text)
  await mkdir(root)
  try {
    await copyFile(
      join(upstream, 'fixtures/next-16-app-pages-router/src/styles/fonts/Inter-Regular.woff2'),
      path('title.woff2'),
    )
    await copyFile(join(fixturesDir, 'sprinkles.css.ts'), path('sprinkles.css.ts'))
    await write(
      'mark.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><circle cx="4" cy="4" r="4"/></svg>',
    )
    await write(
      'main.css.ts',
      `import {createTheme,globalFontFace,style,keyframes} from '@vanilla-extract/css'
  import {recipe} from '@vanilla-extract/recipes'
  export const [theme,vars]=createTheme({color:'blue'})
  globalFontFace('Heading',{src:'url(./title.woff2)'})
  const fade=keyframes({from:{opacity:0},to:{opacity:1}})
  export const badge=recipe({base:{color:vars.color,backgroundImage:'url(./mark.svg)',fontFamily:'Heading',animationName:fade,animationDuration:'0.05s'}})
  export const other=style({padding:19})`,
    )
    await write(
      'next.css.ts',
      `import {style} from '@vanilla-extract/css';export const next=style({marginTop:41})`,
    )
    await write(
      'client.ts',
      `import {theme,badge} from './main.css'
    import {sprinkles} from './sprinkles.css'
    const button=document.querySelector('button')
    document.body.className=theme
    button.className=badge()+' '+sprinkles({textAlign:'center',paddingTop:'small'})
    button.onclick=async()=>{
      const target=await import('./next.css')
      for(const url of JSON.parse(button.dataset.links)){
        const link=document.createElement('link')
        link.rel='stylesheet';link.href=url
        document.head.append(link)
      }
      button.classList.add(target.next)
    }
    document.fonts.load('16px Heading').then(fonts=>button.dataset.font=fonts[0].status)
    const image=new Image()
    image.onload=()=>button.dataset.image=image.naturalWidth
    image.src=getComputedStyle(button).backgroundImage.slice(5,-2)`,
    )
    await write('server.ts', `export {badge} from './main.css'`)
    const result = await buildStyleApplication({
      client: { entrypoints: [path('client.ts')] },
      server: { entrypoints: [path('server.ts')] },
      styles: { root },
    })
    const route = result.manifest.resolve(path('client.ts'))
    assert.equal(route.assets.length, 2)
    const next = result.manifest.resolve(route.lazy[0] ?? '')
    assert(!next.stylesheets.some((url) => route.stylesheets.includes(url)))
    const css = await route.css()
    const html = `<html><head></head><body><button data-links="${Bun.escapeHTML(JSON.stringify(next.stylesheets))}">Next</button><script type="module" src="${route.script}"></script></body></html>`
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      routes: result.routes,
      fetch: () => injectCriticalCss(html, css),
    })
    try {
      await view.visit(new URL('/account/settings/', server.url).href)
      const el = 'document.querySelector("button")'
      await until(view, el + '.dataset.font', 'loaded')
      await until(view, el + '.dataset.image', '9')
      await until(view, `getComputedStyle(${el}).color`, 'rgb(0, 0, 255)')
      await until(view, `getComputedStyle(${el}).paddingTop`, '4px')
      assert.notEqual(await view.read(`getComputedStyle(${el}).animationName`), 'none')
      assert.notEqual(await view.read(`getComputedStyle(${el}).marginTop`), '41px')
      await view.click('button')
      await until(view, `getComputedStyle(${el}).marginTop`, '41px')
    } finally {
      await server.stop(true)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
