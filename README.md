# @earthlings/vanilla-extract-plugin-bun

Compile [vanilla-extract](https://vanilla-extract.style/) styles with Bun. Write styles in TypeScript, import their generated class names in your application, and let Bun bundle the CSS, images, and fonts.

The plugin supports three ways to use a style module.

| Where the import runs        | What the caller receives                              | Where to find the CSS                                         |
| ---------------------------- | ----------------------------------------------------- | ------------------------------------------------------------- |
| `Bun.build`                  | JavaScript exports and recipe factories               | Bun's output artifacts or an inlined standalone HTML document |
| An HTML route on `Bun.serve` | A browser module with CSS imports                     | The page's stylesheets, updated by Bun in development         |
| `Bun.plugin`                 | Live values, including callable recipes and sprinkles | A runtime `CssStore` or the default `getCss()` helpers        |

## Features

- Bun resolves the complete graph of themes, styles, and token files. Worker subprocesses isolate parallel evaluations.
- Oxc recognizes vanilla-extract imports and adds readable identifiers without reprinting the source. Short names and environment selection are independent.
- Bun handles CSS lowering, asset URLs, code splitting, and minification. CSS Modules continue to use Bun's native scoping.
- Each contributing style file has its own virtual stylesheet. A theme shared by two modules can appear once in a combined entry.
- SSR helpers select emitted CSS by entry point and stream it into HTML. A separate codec preserves portable encoded imports.
- The precompiler creates ordinary ESM files and a shared stylesheet for a design system.
- [Coordinated builds](docs/applications.md) share checked inputs across server rendering and hydration, link lazy route styles, and prepare compressed assets for Bun.
- [Performance measurements](docs/performance.md) cover cold builds, dependency edits, worker memory, module isolation, and the optional Rust transform.

## Requirements and installation

Use Bun [`1.5.0`](https://bun.com/blog/release-notes/bun-v1.5.0) for development. The plugin also supports `1.4.5` and tested `1.5.0` canaries. The package exports TypeScript directly. Bun loads its source and the platform binding selected by `oxc-parser`. Consumers do not need a separate TypeScript compilation step.

```sh
bun add @earthlings/vanilla-extract-plugin-bun @vanilla-extract/css
```

Install the vanilla-extract libraries you use. For example, a component library may use recipes and sprinkles.

```sh
bun add @vanilla-extract/recipes @vanilla-extract/sprinkles
```

The package requires `@vanilla-extract/css` as a shared peer at `^1.21.3`. Keep the application and its style libraries on compatible versions. The adapter and the code registering styles must share the same runtime state. Style code executes during compilation, so use trusted inputs.

## Quick start

Create a style module in `src/button.css.ts`.

```ts
import { style } from '@vanilla-extract/css'

export const button = style({
  padding: '8px 16px',
  borderRadius: '4px',
  backgroundColor: '#6046ee',
  color: 'white',
})
```

Use the exported class in `src/client.ts`.

```ts
import { button } from './button.css'

const element = document.querySelector('button')
if (element) element.className = button
```

Load the module from `index.html`. An HTML entry lets Bun attach the stylesheet to the page automatically.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Button</title>
  </head>
  <body>
    <button>Save</button>
    <script type="module" src="./src/client.ts"></script>
  </body>
</html>
```

### Production build

Register a plugin instance in `build.ts`. Run `bun run build.ts` and serve the contents of `dist/`.

```ts
import { vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

await Bun.build({
  entrypoints: ['./index.html'],
  outdir: './dist',
  target: 'browser',
  minify: true,
  plugins: [vanillaExtractBunPlugin()],
})
```

For a standalone HTML document, add `compile: true` and keep `target: 'browser'`. Bun embeds local assets in the HTML. External URLs remain external. Standalone output cannot use `splitting`.

A JavaScript entry also works. In that case, include its emitted CSS in your HTML or use [route-level SSR](#production-ssr-with-critical-css). The plugin runs through the JavaScript build API. The bare `bun build` command does not load this plugin from your build script.

### HTML development server

Create `plugin.ts` with a configured plugin object as the default export.

```ts
import { vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

export default vanillaExtractBunPlugin({ development: true })
```

Reference that module in `bunfig.toml`.

```toml
[serve.static]
plugins = ["./plugin.ts"]
```

Run `bun ./index.html`, or import the same HTML in a server with `Bun.serve({ development: true, routes: { '/': homepage } })`. Edit a style or an imported token to see Bun update the CSS. See [HMR and watch mode](docs/hmr.md) for dependency tracking, error recovery, and disposal.

### Runtime plugin and development SSR

A runtime plugin must register before the first style import. Static ESM dependencies run before the importing module's body. Use a preload or a dynamic import after registration.

```ts
import { CssStore, injectCriticalCss, vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

const store = new CssStore()
const plugin = vanillaExtractBunPlugin({ store })
await Bun.plugin(plugin)
const { button } = await import('./src/button.css.ts')

const server = Bun.serve({
  fetch() {
    const html = `<html><head></head><body><button class="${button}">Save</button></body></html>`
    return injectCriticalCss(html, store.css())
  },
})
```

When the host is finished, stop its server and call `plugin.dispose()`. The store belongs to the caller. A store collects every successful runtime import registered with it. It has no knowledge of the current request or route.

For static imports, register in `preload.ts` before the application loads.

```ts
import { registerVanillaExtract } from '@earthlings/vanilla-extract-plugin-bun/runtime'

export const styles = await registerVanillaExtract()
```

Run `bun --hot --preload ./preload.ts ./server.ts` or use `--watch` for process restarts. Read `styles.css()` after the style imports settle. Call `styles.dispose()` on shutdown. The runtime tracks the physical inputs to the inner build in both modes. A new registration supersedes the previous owner. [Watch mode](docs/hmr.md) explains the separate HTML server mechanism.

| Default store            | Explicit store       | Behavior                                                                                        |
| ------------------------ | -------------------- | ----------------------------------------------------------------------------------------------- |
| `getCss()`               | `store.css()`        | Combine sheets in insertion order and deduplicate by originating path.                          |
| `getCssForFile(path)`    | `store.get(path)`    | Read an entry and its dependencies by absolute input path. A missing entry returns `undefined`. |
| `deleteCssForFile(path)` | `store.delete(path)` | Remove a single entry. Other entries can still reference its dependencies.                      |
| `clearCss()`             | `store.clear()`      | Forget the collected CSS. This does not evict Bun's module cache.                               |

### Production SSR with critical CSS

Enable `metafile` and retain the build result. Use the original entry path when calling `extractRouteCss`. The helper follows static imports and reads Bun's linked artifacts. Bun can merge CSS from lazy modules into a parent stylesheet. Use [buildStyleApplication](docs/applications.md) to keep those scopes separate.

```ts
import { vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'
import { extractRouteCss, injectCriticalCss } from '@earthlings/vanilla-extract-plugin-bun/criticalCss'

const entry = './src/client.ts'
const result = await Bun.build({
  entrypoints: [entry],
  target: 'browser',
  splitting: true,
  metafile: true,
  minify: true,
  plugins: [vanillaExtractBunPlugin()],
})
const { css, cssByFile } = await extractRouteCss(result, entry)
const response = injectCriticalCss('<html><head></head><body>Account</body></html>', css)
```

Select CSS once per build and reuse the result for matching requests. This selects the entry's stylesheet, including global rules. It does not inspect the rendered DOM for unused selectors. If the CSS references external asset files, serve them at the URLs generated by the build.

`injectCriticalCss` accepts a string, `Response`, or `BunFile` and returns a `Response` directly. It appends a style element to the head and handles a fragment without a head at the end of the document. It keeps the status and application headers, removes stale entity validators and length, and accepts an optional third argument of `{ nonce }`. Inject before compressing the HTML.

`extractCriticalCss({ bundles })` is for intermediate modules with self-contained encoded imports. Once Bun has resolved a virtual import, the final JavaScript may contain no CSS payload. See [CSS ownership and extraction](docs/design-decisions.md).

## Plugin options

| Option        | Purpose and default                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`        | Resolve scope paths relative to this directory. Defaults to the working directory. Keep this consistent between client and server.                      |
| `packageName` | Supply the package name used for hashing. By default the loader looks for a package manifest.                                                           |
| `identOption` | Choose `'short'` or `'debug'`. Identifier minification or a production process selects short names by default.                                          |
| `development` | Select the inner evaluation mode. Static builds default to production. Runtime and HTML registrations follow the process environment unless overridden. |
| `env`         | Supply explicit values, a prefix, `'inline'`, or `'disable'`. The plugin inherits the outer build's `env` when available.                               |
| `aliases`     | Resolve exact module names in style files to paths relative to the root. Useful for linked design systems.                                              |
| `sourcemap`   | Record source lines for mapped calls and add inline CSS maps. Defaults to the outer build's source map setting.                                         |
| `store`       | Supply a separate `CssStore` for runtime imports. Omitting it uses the shared helper functions.                                                         |
| `pool`        | Reuse a `WorkerPool`. The caller must terminate a supplied pool.                                                                                        |
| `session`     | Reuse checked results and workers for a deterministic design system. Dispose the session after the last build.                                          |
| `resolution`  | Supply shared inner resolution settings instead of inheriting them from the outer build.                                                                |
| `isolated`    | Evaluate each static job in a fresh `Bun.ModuleGraph`. Live imports retain their closures.                                                              |
| `nativeAddon` | Path to a locally built [Rust debug transform](docs/performance.md). The default uses the TypeScript visitor.                                           |
| `hmr`         | Ask a runtime registration to serialize exports with explicit hot callbacks. Defaults to false. HTML routes use Bun's own CSS updates.                  |

## Environment variables and source maps

A public prefix restricts which variables Bun inlines. Prefer a map when a build must use exact values in both `process.env.KEY` and `import.meta.env.KEY` expressions. Values used in rules and exports are visible in the output.

```ts
vanillaExtractBunPlugin({
  development: false,
  identOption: 'debug',
  env: { PUBLIC_ACCENT: '#6046ee' },
})
```

This configuration evaluates production branches while keeping readable class names. To troubleshoot a selector in a build that supports CSS source maps, enable `sourcemap: 'external'` and `inputSourcemaps: true` on the outer build. Bun `1.4.5` can consume the plugin's CSS but did not emit a final CSS map in our tests. The [internals guide](docs/internals.md) explains the distinction between compiler and final output maps.

## Compile-time macros

Use the `macro` import attribute when inputs are statically known. Bun runs the calls during bundling and embeds the results. The same functions can be imported normally for runtime data.

```ts
import {
  mixColors,
  spacingScale,
} from '@earthlings/vanilla-extract-plugin-bun/macros/css' with { type: 'macro' }
import { token } from '@earthlings/vanilla-extract-plugin-bun/macros/theme' with { type: 'macro' }
import { style } from '@vanilla-extract/css'

const spacing = spacingScale({ base: 4, multipliers: [1, 2, 4] })
export const badge = style({
  backgroundColor: mixColors(token({ brand: { primary: '#6046ee' } }, 'brand.primary'), '#ffffff', 0.25),
  padding: spacing[1],
})
```

`tokens` resolves several dot paths into one object. `typeScale` produces named pixel sizes around a midpoint. The [macro reference](docs/internals.md#compile-time-macros) covers argument restrictions.

## Precompiled design systems

Publish fixed JavaScript and CSS outputs for consumers that do not compile vanilla-extract source. Entry order determines stylesheet order. Without an entry list the precompiler discovers `.css.ts` and `.css.tsx` files under the root.

```ts
import { precompileDesignSystem } from '@earthlings/vanilla-extract-plugin-bun/precompile'

await precompileDesignSystem({
  rootPath: './src',
  outdir: './dist',
  entries: ['button.css.ts'],
  concurrency: 2,
})
```

Consumers can import `button` from `./dist/button.css.js` and load `./dist/styles.css`. Retain any copied assets and runtime packages used by recipe factories. The optional `bytecodeCache` output is specific to the Bun version that created it.

Use `minify: true` and `precompress: true` for compact ESM, CSS, and smaller gzip and Brotli variants. Keep the generated `.ve-outputs.json` inventory in the build directory between releases. [Publication](docs/applications.md#publish-a-design-system) explains cleanup, failure handling, and the directory swap.

## Debugging and development

Use `VE_DEBUG=1 bun run build.ts` to see subprocess dispatch, completion, and shutdown. A failed style build includes the entry name and, when available, the original diagnostic location.

```sh
bun install --frozen-lockfile
bun run setup:solid
bun tests/bump-upstream.ts
bun check
bun run typecheck:integration
bun lint --max-warnings 0
bun run lint:fix
bun run format
bun run test:coverage
bun test tests/compiler.test.ts
bun test --test-name-pattern "environment"
```

The native linter requires a Bun version that provides `bun lint`. See [linting](docs/linting.md) for testing `1.4.5` with the `1.5.0` linter. The [test guide](docs/plugin-testing.md) explains local setup and coverage. Follow [upstream testing](docs/upstream-testing.md) before running `bun run test:upstream` and `bun run test:browser`. The parallel browser command needs macOS for WebKit. Use `bun run test:chromium` for Chromium alone.

The optional [native transform](docs/performance.md#optional-rust-labels) requires Rust `1.100` or newer. The repository formatter uses nightly Rustfmt for the Rust source. Ordinary plugin consumers require no Rust toolchain.

## Architecture and design

- [Architecture](docs/architecture.md) traces the static, server, and runtime paths.
- [Design decisions](docs/design-decisions.md) explains the constraints and alternatives.
- [Internals](docs/internals.md) describes the individual modules, data structures, and failure paths.
- [HMR and watch mode](docs/hmr.md) explains how an edit reaches the browser.

## License

[MIT](LICENSE)
