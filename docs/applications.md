# Serve an application with matching styles

A button on an account page needs the same class in the server markup and the hydrating browser module. If the user opens a lazy settings route, load its additional styles without sending those declarations with the account page.

## Build one revision

Use `buildStyleApplication` for JavaScript entries. Both entry graphs can include other Bun plugins. Supply distinct renderer plugins for server and browser when the framework requires them. Shared `styles` options control evaluation in the inner build. This keeps a server's package conditions from silently selecting different style inputs.

```ts
import { buildStyleApplication } from '@earthlings/vanilla-extract-plugin-bun/application'
import { injectCriticalCss } from '@earthlings/vanilla-extract-plugin-bun/criticalCss'

const app = await buildStyleApplication({
  client: { entrypoints: ['./src/client.ts'] },
  server: { entrypoints: ['./src/server.ts'] },
  styles: { root: '.', identOption: 'short', env: { PUBLIC_ACCENT: '#6046ee' } },
})
const page = app.manifest.resolve('./src/client.ts')
const css = await page.css()

Bun.serve({
  routes: app.routes,
  fetch(request) {
    const html = renderAccount(request, page.script)
    return injectCriticalCss(html, css)
  },
})
```

The application supplies `renderAccount`. It loads the private server entry from `app.server.outputs`, renders the requested page, and includes a module script for `page.script`. The builder leaves module execution and access checks to the application. Expose only `app.routes` or `app.files` as public assets. The virtual `files` option supplies the same overlay to both targets. Use complete extensions in imports between virtual files.

```text
Browser entries ──▶ JavaScript chunks ──▶ static input traversal ──▶ linked styles and files
                          │                                               │
                    checked session                                       ▼
                          │                                        public route index
Server entries  ──▶ server bundle ──────────────▶ recheck inputs ──▶ return the revision
```

The coordinator rejects a changed style input, conflicting declarations for a shared scope, or a stylesheet that only the server imports. Put shared styling in the view or explicitly import it from the browser entry. Treat errors as a failed build and keep serving the previous revision.

## Choose links or inline CSS

| Route property | How to use it                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `script`       | Attach a module script to the rendered page.                                                                        |
| `stylesheets`  | Attach stylesheet links in order. Use `css()` for inline delivery instead.                                          |
| `assets`       | Serve the emitted images and fonts. Only preload files needed during initial rendering.                             |
| `preload`      | Use module preload links for static JavaScript dependencies.                                                        |
| `lazy`         | Pass the selected URL to `app.manifest.resolve(url)` and attach its additional styles before displaying that route. |

The manifest indexes final browser artifacts and memoizes stylesheet reads. The application build walks only static edges from each entry to select vanilla-extract scopes. Bun can include lazy styles in the parent CSS of an ordinary `Bun.build`. An existing build can use `createStyleManifest(build, { publicPath: '/assets/' })` to index its actual artifacts, but the helper cannot split a sheet that Bun already merged. The [nested page test](../tests/routeBrowser.ts) demonstrates reading the initial CSS, fetching real font and image files, and loading additional links on demand.

Two pages can import the same theme in different positions. If one page imports its local rules before the theme and the other imports them afterward, both pages share a theme URL. The manifest orders that URL separately for each page. Hoisting shared JavaScript into a preload chunk leaves the CSS cascade unchanged.

The default public directory is `/assets/`. Choose a root-relative directory ending in `/`. The linker resolves relative URLs against the declaring style module. Once CSS is inline, any remaining relative file URL must resolve from the stylesheet's public location. The rewriter preserves quoted strings, data URLs, fragments, and external references.

`minify` and `precompress` default to true for coordinated builds. The response handler negotiates prebuilt Brotli, gzip, and original bytes. It supplies representation-specific ETags, `Vary: Accept-Encoding`, conditional requests, and `HEAD`. It rejects unsupported methods and returns `406` when no allowed representation is available. Use `assetHandler(asset, false)` from the `/assets` export for a mutable URL.

Pass `{ nonce }` as the third argument to `injectCriticalCss` when the response authorizes inline styles with a nonce. Apply it to uncompressed HTML and return the response without awaiting the full body. The rewriter passes redirects, partial responses, and bodyless responses through unchanged. A canceled reader cancels the upstream body. Keep request-specific rendering and nonces local to each request.

## Rebuild a design system

```ts
import { StyleSession, vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

using session = new StyleSession({ concurrency: 4 })
const plugin = vanillaExtractBunPlugin({ session })
const build = () => Bun.build({ entrypoints: ['./src/client.ts'], plugins: [plugin] })
await build()
// After an edit, the next build validates the bytes of previously observed dependencies.
await build()
console.log(session.stats)
```

Use one session per deterministic design system. It shares pending work, reuses completed results with matching options and input hashes, and rejects completions from invalidated requests. Cached entries share disk reads within one static build. The server pass and the final publication check each read the inputs again. A change to an existing virtual file invalidates its importers. Adding or removing a virtual path can change resolution for the whole graph.

`session.invalidate(path)` drops known importers. Call `session.invalidate()` after changing resolution rules or adding a higher-priority input outside the recorded graph. Recreate workers after changing ambient environment values. Prefer explicit environment values for cached styles. Arbitrary reads, clocks, and other side effects in user code are outside the tracked import graph. Without a session, ordinary builds retain only pending requests.

Supply `isolated: true` in static plugin options to evaluate every compiled entry in a disposable [Bun.ModuleGraph](https://bun.com/docs/runtime/module-graph). The graph loads the adapter and style libraries together and finishes rendering and serialization before disposal. This releases graph-owned timers and I/O. The process still shares native modules and other host capabilities. Run trusted style code only. The live runtime needs callable closures and continues to serialize evaluations in the main process.

## Publish a design system

`precompileDesignSystem` builds ESM, CSS, optional compressed files, and optional bytecode in a sibling directory. Its private `.ve-outputs.json` lists the previous release's files. Keep that inventory between builds so removing or renaming a source removes the old outputs. Other caller files survive the replacement. An empty discovery clears a managed release. Keep the output directory separate from the source tree.

A write or bytecode failure before publication leaves the active release in place. The publisher takes an exclusive directory lock, renames the old directory aside, and installs the prepared directory. If installation fails, it tries to restore the old directory. These two renames allow a short gap for concurrent filesystem readers. A process crash between them can require recovery from the sibling staging directory. Check for a running publisher before removing an abandoned `.ve-lock` directory.

## Try Solid with the plugin

```sh
bun run setup:solid
bun run typecheck:integration
bun run test:engines
```

The [Solid fixture](../integration/solid/host.ts) pins the Solid plugin in its own development project. Its production host precompiles the design system once, then lets Solid's application builder import the same generated ESM and stylesheet on both sides. This preserves Solid's server-function dispatch, router, streaming renderer, and asset handling. The HTML development server uses both live plugins directly.

The [shared browser scenarios](../tests/browser.ts) observe original node identity after hydration, computed styles, navigation, server-backed mutations, reactive state across a token edit, and deployments built with and without AOT. Each executable runs in a separate directory with an empty `PATH` after removing its source fixture. See [browser setup](upstream-testing.md#run-the-browser-comparisons) for the WebKit host requirement.
