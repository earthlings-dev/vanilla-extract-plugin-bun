# HMR and watch mode

[Architecture](architecture.md) · [Design decisions](design-decisions.md) · [Internals](internals.md) · [Testing](plugin-testing.md)

Start by identifying the host. The same `.css.ts` import can feed Bun's static module graph, an HTML route, or a server-side runtime import. Each host sees a different kind of update.

| Host                            | Change signal                            | CSS destination             | Scope of the guarantee                                |
| ------------------------------- | ---------------------------------------- | --------------------------- | ----------------------------------------------------- |
| `Bun.build`                     | Build invocation                         | Emitted CSS                 | The outer graph contains the inner dependencies.      |
| Bun HTML development server     | Filesystem events and the HMR connection | Browser stylesheet          | A successful update can preserve page state.          |
| `Bun.plugin`                    | A runtime import or reevaluation         | `CssStore`                  | The store changes when the runtime loader runs.       |
| Runtime plugin with `hmr: true` | A host that executes hot callbacks       | Generated module's hot data | Callbacks update module-local records.                |
| `bun --watch` on a server entry | Process restart                          | New process state           | Recreate registrations and stores on startup.         |
| `bun --hot` on a server entry   | Physical inputs of live imports          | Current runtime store       | A replacement registration takes over the dispatcher. |

## Runtime dependency tracking

Use [the runtime preload](../README.md#runtime-plugin-and-development-ssr) before the first static import. The plugin registers a file import for the selected entry and each worker input during `--hot` and `--watch`. The suffix distinguishes that request from the live module. The explicit `file` attribute prevents Bun 1.4.5 from executing the stylesheet without its adapter.

The dispatcher retains one current registration. An old owner's disposal cannot terminate a replacement's workers. A caller-supplied pool and store remain under the caller's control. A registration does not evict modules already cached by Bun.

During `--hot` a preload callback can survive the module registry that created it. The loader imports the evaluator on each load so it installs its adapter in the same registry as the incoming stylesheet. The default CSS store stays with the runtime. [The runtime tests](../tests/runtime.test.ts) keep a preload alive and separately replace a dynamic registration. Both paths change the recipe, the theme, a TypeScript token, and a JSON token independently, then invoke the recipe and read the changed CSS after every edit.

## Production watch mode

The inner build may read a token file on behalf of a style module that Bun's outer build never imports directly. The worker returns the list of resolved inputs in `watchFiles`. The outer loader uses relative imports with a private suffix to distinguish those edges from ordinary JavaScript imports.

```text
button.css.ts
  ├── real import ─────────────► theme.css.ts
  │                                └── tokens.json
  └── compiled module
      ├── theme.css.ts?ve-watch-dep ──► ve-watch ──► empty module
      ├── tokens.json?ve-watch-dep ───► ve-watch ──► empty module
      └── vanilla-extract:<id>.css ───► ve-css ────► sheet
```

| Step                  | Owner                             | Result                                                                           |
| --------------------- | --------------------------------- | -------------------------------------------------------------------------------- |
| Discover dependencies | Inner `Bun.build`                 | Absolute paths from the metafile, excluding the internal location helper         |
| Link watch edges      | `dependencies` and `renderModule` | Paths relative to the entry, including non-style inputs                          |
| Resolve an edge       | `StyleRegistry.setup`             | A separate `ve-watch` module so the original file can still be imported normally |
| Load the edge         | Empty JS loader                   | A graph edge without executing the dependency again in the browser               |

The build test inspects the metafile after replacing an import. It also scans the emitted JavaScript for unwanted imports. An edge in the metafile alone does not establish that a long-running filesystem watcher will see the change. The browser path below uses a separate mechanism.

## HTML development server

Create `plugin.ts` in the application root.

```ts
import { vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

export default vanillaExtractBunPlugin({ development: true })
```

Load the configured instance through `bunfig.toml`.

```toml
[serve.static]
plugins = ["./plugin.ts"]
```

Start the page with `bun ./index.html` or import it as an HTML route.

```ts
import homepage from './index.html'

Bun.serve({
  routes: { '/': homepage },
  development: { hmr: true, console: true },
})
```

The plugin factory returns an object with `name` and `setup`. The static plugin list needs the module exporting that object. Pointing directly at an uncalled factory cannot apply your application options.

### How a token edit reaches the browser

```mermaid
flowchart LR
  T["tokens.json"] --> Watch["Directory watcher"]
  P["palette.css.ts"] --> Watch
  Watch --> A["Button trigger"]
  Watch --> B["Menu trigger"]
  A --> Bun["Bun file watcher"]
  B --> Bun
  Bun --> Worker["Compile affected entries"]
  Worker -->|Success| CSS["Replace styles and subscriptions"]
  Worker -->|Error| Overlay["Show source error"]
  Overlay -->|Repair| Watch
```

Bun watches real files in the file namespace. The development graph gives a resolved style entry an empty trigger file in a private temporary directory. The loader serves the compiled module for that path. Each successful compilation updates the mapping from resolved inputs to their owning entries.

| Event                            | Graph operation                                            | Observable effect                                       |
| -------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| Save an entry                    | Refresh its trigger                                        | Recompile its style graph.                              |
| Edit a shared token              | Notify every subscribed entry                              | Dependents receive fresh CSS.                           |
| Replace a theme import           | Subscribe to the new input and remove unused subscriptions | The old theme no longer drives that entry.              |
| Save invalid syntax              | Watch the last good graph and failed attempt together      | Fixing only the new dependency triggers the next build. |
| Introduce a missing local import | Watch candidate paths and the first missing directory      | Creating the missing file retries the import.           |
| Remove the browser import        | Bun detaches the stylesheet                                | The old rules stop affecting the page.                  |
| Dispose the plugin               | Close directory watchers and remove trigger files          | Pending notifications cannot recreate deleted files.    |

A directory watcher also observes editors that replace a file by rename. Each directory has a subscription count. Removing the last dependency in a directory closes its watcher without scanning other entries. Notifications for the same owner can be combined while an invalidation is pending. The plugin writes only its private trigger files. It never touches the timestamps of application sources to induce a rebuild.

The browser owns stylesheet attachment. A detached entry can retain a server-side subscription until graph disposal. A normal process exit removes the temporary directory. Forced process termination cannot guarantee cleanup.

## Optional runtime hot modules

By default, `Bun.plugin` returns `{ loader: 'object', exports }`. This preserves callable values. Set `hmr: true` only for a runtime host that needs serialized ESM and implements the hot API.

```ts
import { CssStore, vanillaExtractBunPlugin } from '@earthlings/vanilla-extract-plugin-bun'

const store = new CssStore()
const plugin = vanillaExtractBunPlugin({ store, hmr: true })
await Bun.plugin(plugin)
const theme = await import('./src/theme.css.ts')
```

This option does not establish a browser connection. A server store, a generated module's data, and a browser stylesheet belong to different environments.

### Generated HMR module example

The generated module includes normal ESM exports, an additional `__ve_css` export, and direct calls to `import.meta.hot`. The following excerpt illustrates the update contract for two dependencies.

```js
export const __ve_css = '.button { padding: 8px }'
const sheets = (import.meta.hot.data.__cssMap ??= new Map())
const pending = (import.meta.hot.data.__pendingUpdates ??= new Map())
const file = 'src/button.css.ts'
sheets.set(file, __ve_css)

import.meta.hot.accept((next) => {
  if (next && typeof next.__ve_css === 'string') pending.set(file, next.__ve_css)
})

import.meta.hot.accept(['./theme.css.ts', './base.css.ts'], (modules) => {
  const paths = ['src/theme.css.ts', 'src/base.css.ts']
  modules.forEach((next, index) => {
    if (next && typeof next.__ve_css === 'string') pending.set(paths[index], next.__ve_css)
  })
})

import.meta.hot.on('bun:afterUpdate', () => {
  for (const [path, css] of pending) sheets.set(path, css)
  pending.clear()
})
```

```text
                     beforeUpdate
                          │
                          ▼
                   Clear pending batch
                          │
       ┌──────────────────┴──────────────────┐
       ▼                                     ▼
  Replacement module                    Syntax failure
  Queue its CSS                         Ignore missing module
       │                                     │
       ▼                                     ▼
  afterUpdate                           bun:error
  Publish changed sheets                Discard pending writes
```

### Callback payloads

| Registration                  | Argument received                    | How to handle it                                      |
| ----------------------------- | ------------------------------------ | ----------------------------------------------------- |
| `hot.accept()`                | No callback                          | Accept reevaluation of a browser module.              |
| `hot.accept(callback)`        | Replacement namespace or `undefined` | Read `next.__ve_css` when available.                  |
| `hot.accept(path, callback)`  | One dependency namespace             | Update its canonical path in the pending map.         |
| `hot.accept(paths, callback)` | Array aligned to the requested paths | Ignore missing entries and preserve unchanged styles. |
| `hot.data`                    | Persistent object for that module    | Reuse the current and pending maps.                   |
| `hot.dispose(callback)`       | Data from the outgoing module        | Save previous CSS and remove the outgoing entry.      |
| `hot.on(name, callback)`      | Event-specific value                 | Register the handlers below using direct calls.       |

### Built-in events

| Event                  | What the generated handler does                                  |
| ---------------------- | ---------------------------------------------------------------- |
| `bun:beforeUpdate`     | Clear unfinished writes before starting another update.          |
| `bun:afterUpdate`      | Apply queued sheets together.                                    |
| `bun:beforeFullReload` | Flush the pending batch.                                         |
| `bun:beforePrune`      | Remove the current module if the event supplies a matching path. |
| `bun:invalidate`       | Forget pending updates.                                          |
| `bun:error`            | Discard pending writes and report the error.                     |

## Compatibility and troubleshooting

| Symptom                                  | Likely cause                                                   | Check                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The page reloads                         | No accepting boundary, or an error forced a reload             | Inspect the browser console and [Bun's hot API](https://bun.com/docs/bundler/hot-reloading). |
| Direct edits work but token edits do not | The file is absent from the last successful input set          | Check the inner metafile and the development registration.                                   |
| CSS is missing on the server             | A browser route populated the browser bundle                   | Read emitted artifacts for SSR or import the entry with a runtime registration.              |
| A handler never runs                     | `prune`, `invalidate`, and `send` have version-specific limits | Avoid depending on those methods for cleanup or delivery.                                    |
| Hot code remains in production           | A call was indirect                                            | Keep `import.meta.hot` calls direct. Passing its data as a value is valid.                   |
| Shutdown leaves a pool alive             | The caller supplied the pool                                   | Call `terminate()` when its final user finishes.                                             |

## Reproduce the browser behavior

```sh
bun run test:chromium tests/server.browser.ts
```

The test starts a real HTML server on an ephemeral loopback port. It observes computed styles after direct edits, a JSON edit, a theme import change, an invalid declaration, a repair, and stylesheet removal. The input retains its value across the sequence. The separate runtime tests exercise callback payloads and disposal. See [testing](plugin-testing.md) for setup.
