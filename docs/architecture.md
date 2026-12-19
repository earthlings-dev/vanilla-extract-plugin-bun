# Architecture

[Design decisions](design-decisions.md) · [Internals](internals.md) · [Watch mode](hmr.md) · [Testing](plugin-testing.md)

A style module does two jobs. Its top-level calls register rules with vanilla-extract, and its exports let application code refer to the resulting classes, variables, and factories. The plugin evaluates the module during compilation. A browser then needs the exports and the CSS, with the build-time code left behind.

## Choose the execution path

| Registration                          | Inner graph       | Evaluation                       | Consumer                                                                      |
| ------------------------------------- | ----------------- | -------------------------------- | ----------------------------------------------------------------------------- |
| `Bun.build({ plugins })`              | Worker subprocess | Same child                       | ESM exports and CSS artifacts                                                 |
| HTML route with `[serve.static]`      | Worker subprocess | Same child                       | Browser ESM and Bun-managed CSS                                               |
| `Bun.plugin(plugin)`                  | Worker subprocess | Serialized queue in the caller   | Live exports and a runtime CSS store                                          |
| `Bun.plugin(plugin)` with `hmr: true` | Worker subprocess | Serialized queue in the caller   | Serialized module with explicit hot callbacks and a runtime CSS store         |
| `precompileDesignSystem`              | Bounded pool      | Child that built the entry       | Standalone modules, one stylesheet, and its assets                            |
| `buildStyleApplication`               | Shared session    | Child or disposable module graph | Matched browser and server artifacts, route links, and public representations |

Whether Bun bundles a file and whether style code runs in development are separate choices. A development HTML server still needs a browser bundle. A production SSR process can consume live runtime values. Readable identifiers do not change the branch taken by a `NODE_ENV` check.

## Coordinated application builds

An application needs matching class names before it can hydrate a server button. [The application guide](applications.md) follows one entry across both builds. The browser graph determines which styles can be public. The server reuses checked results and fails if it introduces a private stylesheet. The ordinary plugin still delegates CSS linking to the outer build.

## Pipeline diagrams

### Production mode

The dashed boundary separates the outer application's JavaScript event loop from a child with its own adapter. The numbers show the order for one style entry. Each request can use a different child.

```text
┌────────────────────── Application Bun.build ──────────────────────┐
│  1  onLoad(file)         Read build options and virtual inputs    │
│  2  WorkerPool.compile   Queue the entry or reuse a pending job   │
└───────────────┬───────────────────────────────────────────────────┘
                │  input paths, options, and overlay
 ─ ─ ─ ─ ─ ─ ─ ─│─ ─ ─ ─ ─ ─ ─ ─  IPC  ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
                ▼
┌─────────────────────── Worker subprocess ─────────────────────────┐
│  3  Inner Bun.build      Resolve inputs and transform each style  │
│  4  evaluateModule       Install adapter and import ESM via blob  │
│  5  renderStyles         Render each originating file scope       │
│  6  serializeExports     Order bindings and recreate factories    │
└───────────────┬───────────────────────────────────────────────────┘
                │  sheets, module declarations, and watch files
 ─ ─ ─ ─ ─ ─ ─ ─│─ ─ ─ ─ ─ ─ ─ ─  IPC  ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─
                ▼
┌──────────────────────── Outer module graph ───────────────────────┐
│  7  renderModule         Import each sheet and export JS values   │
│  8  onResolve            Route vanilla-extract: IDs to ve-css     │
│  9  onLoad(ve-css)       Resolve URLs from the declaring file     │
│ 10  Bun CSS loader       Apply browser targets and build options  │
└───────────────┬───────────────────────────────┬───────────────────┘
                ▼                               ▼
        JavaScript exports               CSS and assets
```

## Production build

Consider a button and a navigation bar that import the same theme. The application's graph contains separate style modules, and each style module can have its own transitive dependencies.

```text
app.ts
├── button.css.ts
│   ├── theme.css.ts
│   │   └── tokens.json
│   └── sizes.ts
└── navigation.css.ts
    └── theme.css.ts
        └── tokens.json
```

Bun calls the plugin's file loader for each matching module. The plugin collects its root, package name, evaluation settings, and any in-memory inputs. It creates a worker pool only when there is a request to run.

### How two imports share one theme

```mermaid
flowchart LR
  Button["button.css.ts"] --> B["Button exports"]
  Navigation["navigation.css.ts"] --> N["Navigation exports"]
  B --> Theme["theme.css.ts sheet"]
  N --> Theme
  B --> BS["Button sheet"]
  N --> NS["Navigation sheet"]
  Theme --> Output["Combined CSS"]
  BS --> Output
  NS --> Output
```

### Why the inner graph matters

A component can compose a class from another module or read the actual value of a theme variable. Parsing only the current file cannot supply those values. The inner build resolves the complete dependency graph before evaluation. Its metafile records the source paths that participated, including non-style inputs.

File scope registration must cover imported styles as well as the entry. Vanilla-extract combines the package name, relative path, and a counter to generate identifiers. A shared theme should produce the same classes regardless of which component imported it.

### Shared styles and cascade order

The collector groups rules by file scope in evaluation order. The registry creates one identity per source file, sheet contents, and optional mappings. When the button and navigation modules produce the same theme sheet, the outer loader links both imports to the same stylesheet. A combined entry can therefore emit the shared theme once.

Two entries can legitimately each need a copy of that theme. Output chunking remains a Bun decision. Inspect each emitted route and a combined entry before drawing conclusions from the number of CSS files on disk.

Different files can also declare the same global rule independently. In that case, the last occurrence determines which declaration wins. Consider three files that set the same property on `body`.

```text
Source order       first.css.ts     middle.css.ts     last.css.ts
                       red       →      blue       →      red
                        │                │                 │
CSS imports             └─── same rule ──┼─────────────────┘
                                         ▼                 ▼
After deduplication                     blue       →      red   ← wins
```

Bun `1.4.5` can remove duplicate CSS imports. Bun `1.5.0` can also remove duplicate rules across stylesheets. See [sharing global rules](internals.md#sharing-global-rules) for the conditions under which the plugin introduces CSS imports.

Within each graph, the CSS transform sees all class names and compositions. It can mark a composition as used while rewriting selectors. The serializer runs after that step. Running it earlier can remove a class the browser needs to match a selector, even when the final CSS looks correct in isolation.

### JavaScript and CSS outputs

The worker sends structured data to the parent. A caller that needs only ESM declarations can omit the imports that are specific to the bundler. A caller that needs a portable intermediate module can request encoded CSS imports through `compileProd`.

| Stage                    | Identifier                                                   | Lifetime                                |
| ------------------------ | ------------------------------------------------------------ | --------------------------------------- |
| Collector                | File scope and package name                                  | One evaluation                          |
| Worker result            | Relative source path, CSS text, and line mappings            | The caller's compilation result         |
| Live build               | Short `vanilla-extract:` import in `ve-css`                  | One registry                            |
| Portable compiler output | Encoded `vanilla-extract:virtual.css?source=…` import        | Until the import is resolved or removed |
| Final build              | A CSS artifact associated with an entry through the metafile | The application deployment              |
| Standalone HTML          | Inline styles and local assets                               | The HTML document                       |

The distinction matters for SSR. A final JavaScript artifact can contain no virtual import. The correct input for `extractRouteCss` is the build result with a metafile. See [the production SSR example](../README.md#production-ssr-with-critical-css).

## Runtime evaluation

### Dev mode

```text
┌──────────────────── Bun.plugin runtime import ────────────────────┐
│  onLoad(button.css.ts)                                            │
└──────────────────────────────┬────────────────────────────────────┘
                               ▼
┌────────────────────── Worker subprocess ──────────────────────────┐
│  Bun.build → transformed ESM + resolved input paths               │
└──────────────────────────────┬────────────────────────────────────┘
                               │  IPC carries source and metadata
                               ▼
┌──────────────────────── Main process ─────────────────────────────┐
│  Wait for the previous evaluation                                 │
│      ↓                                                            │
│  Save scope → install adapter → import fresh blob URL             │
│      ↓                              ↓                             │
│  Restore scope and adapter      Live module namespace             │
│  Revoke URL                         │                             │
│      ↓                              │                             │
│  Render sheets                      │                             │
│      ↓                              ↓                             │
│  CssStore                      loader: object                     │
└──────┬──────────────────────────────┬─────────────────────────────┘
       ▼                              ▼
  SSR stylesheet              Live recipe functions
```

Recipes and sprinkles can return functions. Returning the evaluated namespace directly lets the runtime use them without sending closures through IPC. The main process sequences evaluations because the adapter is shared. A rejected evaluation reaches its caller and releases the queue for the next module.

The optional runtime HMR path uses the same collected rules and exports, then serializes them with hot callbacks. The caller's store and the generated module's hot data have distinct lifetimes. A module-local update cannot update a different server process.

## HTML routes and hot replacement

Bun's static plugin loader supplies a browser build configuration with a root and no application entry list. The plugin treats this as an HTML route. In development it watches the dependencies reported by the worker and supplies a real file that Bun can invalidate for each style entry.

```mermaid
sequenceDiagram
  participant F as Token or style file
  participant G as Development graph
  participant B as Bun server
  participant W as Worker
  participant P as Browser
  F->>G: Input changed
  G->>B: Refresh the affected entry's trigger
  B->>W: Compile with the current inputs
  alt Compilation succeeds
    W-->>B: Sheets, exports, and dependencies
    B->>G: Replace subscriptions
    B->>P: Apply module and stylesheet updates
  else Compilation fails
    W-->>B: Original diagnostic location
    B->>P: Show the error
    Note over F,G: Keep watching for the repair
  end
```

The trigger file is empty. Edits leave application source files untouched. A failed evaluation keeps the last successful subscriptions so a repair can trigger another compilation. [HMR and watch mode](hmr.md) explains what the browser test verifies and which cases require a full reload.

## Resource ownership

| Resource                                              | Owner                          | Release point                                          |
| ----------------------------------------------------- | ------------------------------ | ------------------------------------------------------ |
| Static internal pool, input overlay, and CSS registry | One build setup                | `onEnd` on success or failure                          |
| Explicit `WorkerPool`                                 | Application or test            | Caller invokes `terminate()` after all users finish    |
| Runtime pool                                          | Plugin instance                | `plugin.dispose()`                                     |
| Runtime store                                         | Default helpers or application | Delete an entry or clear the store explicitly          |
| Main-thread adapter                                   | Current evaluation             | A `finally` block removes the adapter before returning |
| CSS transform adapter                                 | Synchronous render             | Removed after the final scope or a rendering failure   |
| Blob URL                                              | Evaluator                      | Revoked after import settles                           |
| Development watchers and trigger files                | Development graph              | Disposal or normal process exit                        |

An idle process is unreferenced so it cannot keep the host alive. Unreferencing is distinct from terminating. An explicit shutdown rejects active and queued tasks, kills owned children, and prevents a late exit from spawning a replacement.

## Module map

| File                                                           | Responsibility                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `src/index.ts`                                                 | Public options, registration, mode selection, stores, and lifecycle        |
| `src/runtime.ts`, `src/runtimeLoader.ts`                       | Isolated stores, replaceable registrations, and physical watch imports     |
| `src/render.ts`, `src/native.ts`                               | Disposable graph evaluation and optional typed label conversion            |
| `src/application.ts`, `src/session.ts`                         | Paired build settings, input verification, and incremental reuse           |
| `src/linkStyles.ts`, `src/manifest.ts`                         | Ordered per-scope styles, links, lazy imports, and asset URLs              |
| `src/compression.ts`, `src/assetResponse.ts`, `src/publish.ts` | Build-time encodings, native HTTP handlers, and staged releases            |
| `src/compiler.ts`                                              | Live runtime compilation and portable compiler output                      |
| `src/workerPool.ts`                                            | Lazy subprocesses, request queue, IPC, and shutdown                        |
| `src/worker.ts`                                                | Inner build, transforms, diagnostic translation, and production evaluation |
| `src/evaluate.ts`, `src/evaluateModule.ts`                     | Runtime serialization and shared import cleanup                            |
| `src/fileScope.ts`, `src/utils.ts`                             | Input recognition, path normalization, and package lookup                  |
| `src/debugIds.ts`, `src/ruleLocation.ts`                       | Oxc call identification and declaration positions                          |
| `src/adapter.ts`, `src/sourceMap.ts`                           | Rule collection, composition tracking, rendering, and source maps          |
| `src/moduleSerializer.ts`                                      | Export ordering, supported value shapes, and factory imports               |
| `src/styles.ts`, `src/serialize.ts`                            | Live stylesheet resolution and portable CSS encoding                       |
| `src/cache.ts`                                                 | In-flight request sharing and optional disk hash validation                |
| `src/development.ts`, `src/hmr.ts`                             | Server dependency tracking and runtime hot handlers                        |
| `src/criticalCss.ts`, `src/precompile.ts`                      | Route extraction, HTML injection, and design system emission               |
| `src/macros/`                                                  | Explicit bundle-time token and CSS computations                            |
| `src/eslint-plugin.ts`, `src/eslint/`                          | Seven local rules loaded by Bun's native linter                            |

## How vanilla-extract works at build time

### The adapter pattern

The active adapter receives calls made by the upstream CSS APIs. The same module can emit many rules while exporting only a few class names.

```mermaid
flowchart TD
  Style["style or createTheme"] --> Register["Register class name"]
  Style --> Append["Append rule in the active file scope"]
  Compose["Composed styles"] --> List["Register a composition"]
  Register --> Render["transformCss"]
  Append --> Render
  List --> Render
  Render --> Sheet["Render CSS"]
  Render --> Used["Mark compositions used by selectors"]
  Used --> Exports["Serialize public class lists"]
```

| Upstream adapter method                 | Collector effect                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `appendCss`                             | Append a rule to the current scope and record its source line when available.         |
| `registerClassName`                     | Make a class available to selector rewriting throughout the graph.                    |
| `registerComposition`                   | Preserve the link from a generated identifier to its class list.                      |
| `markCompositionUsed`                   | Keep identifiers referenced by rendered selectors.                                    |
| `onBeginFileScope` and `onEndFileScope` | The installed file-scope package owns the stack. The collector needs no second stack. |
| `getIdentOption`                        | Return the naming policy for this evaluation.                                         |

## Relationship to upstream vanilla-extract

Vanilla-extract owns the style APIs, class hashing, file scope and adapter stacks, selector semantics, and `transformCss`. This plugin connects those APIs to Bun's resolver, loader, worker pool, and output formats. It reconstructs decorated functions from the metadata emitted by the upstream runtime packages.

The pinned source under `vendor/vanilla-extract` supplies reference behavior and fixtures. It does not ship in the package. The [upstream test guide](upstream-testing.md) distinguishes library assertions, style compilation, and rendered browser output.

### How it maps to the official pipeline

| Official operation         | Bun implementation                                        | Output                                   |
| -------------------------- | --------------------------------------------------------- | ---------------------------------------- |
| `compile()`                | Inner `Bun.build` in a subprocess                         | ESM and an input graph                   |
| `transform()`              | Oxc inspects bound calls, then the loader wraps each file | Original syntax with targeted edits      |
| `processVanillaFile()`     | `evaluateModule` imports under a collecting adapter       | Runtime exports and CSS objects          |
| `transformCss()`           | The upstream renderer runs with the collector active      | Sheets and composition usage             |
| `serializeVanillaModule()` | `serializeExports` and `renderModule`                     | Factory imports and ordered declarations |
| CSS serialization          | Live registry or portable codec                           | Short IDs or encoded imports             |
| Dependency discovery       | `metafile.inputs` in the inner build                      | Resolved input paths                     |
| Bundler integration        | Outer `onResolve` and `onLoad`                            | Native CSS compilation                   |

### Sub-packages

| Package                      | Role                               | What to test                                   |
| ---------------------------- | ---------------------------------- | ---------------------------------------------- |
| `@vanilla-extract/css`       | Styles, themes, and scoping        | Selectors, declarations, and class identity    |
| `@vanilla-extract/dynamic`   | Assign variables after compilation | Variable names and element updates             |
| `@vanilla-extract/recipes`   | Variants and runtime factories     | Callable exports and class metadata            |
| `@vanilla-extract/sprinkles` | Atomic style factories             | Conditions, responsive values, and composition |
| `@vanilla-extract/css-utils` | Authoring helpers                  | Values that reach the CSS renderer             |

### Ported integration responsibilities

Use the paths below under `vendor/vanilla-extract/packages/integration/src/` to compare behavior when updating the submodule.

| Upstream source         | Local owner                                                  | Adaptation                                  |
| ----------------------- | ------------------------------------------------------------ | ------------------------------------------- |
| `addFileScope.ts`       | `fileScope.ts`                                               | ESM scope wrapper with quoted arguments     |
| `transform.ts`          | `debugIds.ts`                                                | Oxc import resolution and source edits      |
| `serialize.ts`          | `serialize.ts`                                               | Portable Zstandard and base64url encoding   |
| `virtualFile.ts`        | `styles.ts`                                                  | Registry lookup and encoded query support   |
| `filters.ts`            | `utils.ts`                                                   | Script extensions and loader checks         |
| `processVanillaFile.ts` | `evaluateModule.ts`, `adapter.ts`, and `moduleSerializer.ts` | Evaluation, collection, and export ordering |
| `packageInfo.ts`        | `utils.ts`                                                   | Nearest manifest lookup                     |

### Reused directly

| Upstream export                           | Reason to share it                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `@vanilla-extract/css/adapter`            | The real CSS calls must reach the installed collector.                         |
| `@vanilla-extract/css/fileScope`          | Class generation depends on its counter and active file.                       |
| `@vanilla-extract/css/transformCss`       | The CSS package owns composition, nested selectors, layers, and rule ordering. |
| `@vanilla-extract/css/functionSerializer` | Libraries attach the metadata that identifies the runtime factory.             |

## Further reading

[Design rationale](design-decisions.md) · [Per-module details](internals.md) · [HMR events](hmr.md) · [Testing patterns](plugin-testing.md) · [Upstream fixtures](upstream-testing.md)
