# Module internals

[Architecture](architecture.md) · [Design decisions](design-decisions.md) · [HMR](hmr.md) · [Testing](plugin-testing.md)

Use this as a reference while tracing a build. The [architecture diagrams](architecture.md#pipeline-diagrams) show the process boundaries. All implementation paths below are relative to `src/`.

## Start at the symptom

| Symptom                                      | Inspect first                 | Follow the result into                       |
| -------------------------------------------- | ----------------------------- | -------------------------------------------- |
| A file went through the wrong loader         | `utils.ts`, `index.ts`        | `worker.ts`                                  |
| A class has the wrong prefix or hash         | `debugIds.ts`, `fileScope.ts` | `adapter.ts`                                 |
| A rule is missing in the browser             | `sourceMap.ts`, `styles.ts`   | CSS artifact and serialized class list       |
| A recipe works only at runtime               | `moduleSerializer.ts`         | Factory import and arguments                 |
| A worker hangs or exits                      | `workerPool.ts`               | Pending task, IPC response, and child exit   |
| A token change has no effect                 | `worker.ts`                   | `watchFiles` and `development.ts`            |
| A route has no styles                        | `criticalCss.ts`              | Entry point, chunk imports, and CSS artifact |
| A precompiled package has unresolved imports | `precompile.ts`               | Serialized factory imports and output layout |

## Bun plugin · `index.ts`

### Registration and mode selection

```mermaid
flowchart TD
  Config["Plugin setup"] --> Entries{"Has entrypoints?"}
  Entries -->|Yes| Static["Bun.build"]
  Entries -->|No| Browser{"Browser target and root?"}
  Browser -->|Yes| Routes["HTML route"]
  Browser -->|No| Runtime["Runtime plugin"]
  Static --> Compile["Compile request"]
  Routes --> Compile
  Runtime --> Bundle["Bundle request"]
  Compile --> Module["Serialized JS and virtual CSS"]
  Bundle --> Evaluate["Main-thread evaluation"]
  Evaluate --> Hot{"Explicit runtime HMR?"}
  Hot -->|No| Object["Live object exports"]
  Hot -->|Yes| JS["JS with hot callbacks"]
```

| Option        | Selection order                                                                        |
| ------------- | -------------------------------------------------------------------------------------- |
| `root`        | Explicit plugin root, then `process.cwd()`                                             |
| `packageName` | Explicit override, then the nearest package manifest                                   |
| `development` | Plugin override, outer development flag when available, then the host default          |
| `identOption` | Explicit choice, then identifier minification or a production process, otherwise debug |
| `sourcemap`   | Explicit choice, then the outer source map setting other than `none`                   |
| `env`         | Plugin values, then the outer environment setting                                      |
| `pool`        | Caller-owned instance, otherwise allocate on demand                                    |
| `store`       | Application-owned instance, otherwise the default runtime store                        |

The loader checks the input extension and the selected loader. A caller that imports a stylesheet as text expects its source. Returning early leaves the request available to Bun and other plugins.

### Virtual inputs

`normalizeFiles` resolves overlay keys and converts a blob or an array buffer view to bytes. A view can cover only part of its backing buffer. Preserve its offset and length. The plugin shares the normalization promise among entries and sends the resulting overlay to each worker job.

| Input               | Worker receives            | Style loader reads |
| ------------------- | -------------------------- | ------------------ |
| String              | Original string            | Source directly    |
| Blob or file        | Bytes                      | UTF-8 decoded text |
| Typed array         | Bytes of the selected view | Only that slice    |
| ArrayBuffer         | Byte view                  | UTF-8 decoded text |
| Missing overlay key | No override                | File on disk       |

Bun's inner resolver also sees the overlay, so a virtual stylesheet can import virtual tokens or real files. A disk read must never replace an explicitly supplied empty string.

## Main compiler · `compiler.ts`

| Entry point          | Default names      | Host of evaluation | Returned value                                                    |
| -------------------- | ------------------ | ------------------ | ----------------------------------------------------------------- |
| `compileDev`         | `debug`            | Main process       | Live exports, collector, rendered CSS, sheets, and input metadata |
| `compileProd`        | `short`            | Worker             | Portable JavaScript, merged CSS, encoded CSS, and input metadata  |
| `WorkerPool.compile` | Supplied by caller | Worker             | Module sections, sheets, and input metadata                       |

Use the portable compiler when a later process must decode the intermediate module. Use the structured result when the caller controls how to assemble imports. The application build and the design system precompiler take that second path.

```text
compile request
    │
    ├── module.functionImports ───┐
    ├── module.exportStatements ──┴──► renderModule
    ├── styles[] ────────────────────► registry or portable codec
    ├── watchFiles[] ────────────────► dependency tracking
    └── sourceLineMaps ──────────────► debug identifier reference
```

## Worker pool · `workerPool.ts`

### Scheduling and IPC

The default pool uses up to four logical processors. The pool validates an explicit size as a positive integer. The optional second constructor argument enables worker RSS samples in `pool.stats`. See [performance](performance.md) for the sizing evidence. A new pool has no children. Each dispatch records the request and its promise callbacks, then drains queued requests into available processes. `process.execPath` selects the same Bun executable as the parent.

```mermaid
stateDiagram-v2
  [*] --> Queued: dispatch
  Queued --> Active: child available
  Active --> Idle: response settles task
  Idle --> Active: next request
  Active --> Exited: crash rejects request
  Idle --> Exited: unexpected exit
  Exited --> [*]
  Queued --> Terminated: reject queued request
  Active --> Terminated: reject and kill
  Idle --> Terminated: kill
  Terminated --> [*]
```

| Request or event        | Response                                            | Owner action                                                          |
| ----------------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `bundle`                | Executable ESM and dependencies                     | Evaluate in the caller when live values are needed.                   |
| `compile`               | Structured exports, styles, and dependencies        | Render the consumer's module.                                         |
| Worker error            | Entry path, name, message, stack, and optional logs | Reject with `CompilationError`.                                       |
| Unexpected process exit | Exit code or signal information                     | Reject the active request and dispatch queued work to a live process. |
| Explicit termination    | `PoolTerminatedError`                               | Reject outstanding jobs and prevent future dispatches.                |

A subprocess can report an exit before its exit callback runs. The pool checks the process state before reusing an idle child. A failed send removes that child from the pending map. A late callback cannot settle a subsequent request for another process.

### Debugging workers

Set `VE_DEBUG=1` before importing the plugin. The pool emits request type, entry path, process ID, queue size, completion, and shutdown information on the diagnostic stream. A child can remain available after a failed style evaluation. An unexpected process exit has different recovery behavior.

## Inner build · `worker.ts`

The worker uses `target: 'bun'`, `format: 'esm'`, `metafile: true`, and `throw: false`. A failed inner build becomes a structured diagnostic before IPC. A successful build can include several output artifacts. Select the JavaScript entry by kind and loader.

| Phase    | Input                        | Transformation                                                                              |
| -------- | ---------------------------- | ------------------------------------------------------------------------------------------- |
| Resolve  | Specifier and caller options | Apply exact aliases and pass through configured resolution settings.                        |
| Load     | Disk path or virtual input   | Read the original script using the effective loader.                                        |
| Inspect  | Original source              | Oxc records debug insertions and optional source positions.                                 |
| Scope    | Transformed script           | Open and close the file scope.                                                              |
| Bundle   | Complete dependency graph    | Bun transpiles, visits macros, and produces executable ESM.                                 |
| Discover | Inner metafile               | Resolve input paths against the working directory and exclude the internal location helper. |
| Evaluate | ESM                          | Install a fresh adapter and import the module.                                              |
| Render   | Rules and compositions       | Transform sheets before assembling export declarations.                                     |

The child never executes a request while another request owns its active adapter. The runtime uses the same evaluator with a separate promise queue. The pool's fixed ordering makes it possible to translate errors back to the correct entry.

### Environment and resolution

A value map uses JSON-quoted replacements for both `process.env.KEY` and `import.meta.env.KEY`. A string passes Bun's supported prefix or environment mode to the inner build. Use direct property access for predictable replacement.

```ts
vanillaExtractBunPlugin({
  aliases: { '@design/tokens': './src/tokens.ts' },
  env: { PUBLIC_ACCENT: '#6046ee' },
  development: false,
  identOption: 'debug',
})
```

An explicit map can override `NODE_ENV`. The naming policy does not set it. Options such as `loader`, `conditions`, and TypeScript configuration affect resolution. The outer browser target, output names, and code splitting belong to the application build.

### Error locations

| Failure               | Location source                            | Interpretation                                                  |
| --------------------- | ------------------------------------------ | --------------------------------------------------------------- |
| Oxc syntax error      | Original source and first diagnostic label | One-based line and column before wrapping                       |
| Bun script diagnostic | Bun's position                             | Subtract the two generated header lines for matching styles.    |
| Missing package       | Resolver message                           | Check the specifier and importing entry.                        |
| Runtime exception     | Imported module error                      | The evaluator unwinds scopes and restores the previous adapter. |
| Invalid export        | Serializer                                 | Inspect the value shape or function metadata.                   |

## File scope wrapper · `fileScope.ts`

The ESM wrapper gives vanilla-extract the same relative path on POSIX and Windows. Given an entry under `src/button.css.ts` and the package name `ui`, the generated module has this shape.

```ts
import { endFileScope, setFileScope } from '@vanilla-extract/css/fileScope'
setFileScope('src/button.css.ts', 'ui')
import { style } from '@vanilla-extract/css'
export const button = style({ padding: '8px' }, 'button')
endFileScope()
```

Quote path and package arguments as string literals. When the source already uses a wrapper binding name, the generated import gets a distinct local alias. The evaluator handles an exception that prevents execution from reaching the final statement.

## Custom adapter · `adapter.ts`

A fresh collector spans the full evaluated graph. File-scope keys use the upstream `$$$` separator when a package name exists. A path without a package name remains a valid key.

| Collector field      | Data structure                           | What consumes it                 |
| -------------------- | ---------------------------------------- | -------------------------------- |
| `cssByFileScope`     | Map of scope keys to ordered rules       | Per-file CSS rendering           |
| `localClassNames`    | Set of generated names                   | Selector resolution              |
| `composedClassLists` | Ordered composition records              | CSS transform and export cleanup |
| `usedCompositions`   | Set of referenced identifiers            | Class-list serialization         |
| `sourceLines`        | Weak map from rule object to source line | Mapped CSS rendering             |

A rule object can be tracked even when no readable class name survives. Using a weak map avoids putting plugin-specific properties into the CSS rule that vanilla-extract will transform.

## Code evaluation · `evaluateModule.ts` and `evaluate.ts`

```mermaid
sequenceDiagram
  participant Caller
  participant Queue
  participant Adapter
  participant Module
  Caller->>Queue: Enqueue runtime evaluation
  Queue->>Adapter: Save scope and install collector
  Queue->>Module: Import fresh blob URL
  Module->>Adapter: Register rules and classes
  alt Module succeeds
    Module-->>Queue: Live namespace
  else Module throws
    Module-->>Queue: Exception
  end
  Queue->>Adapter: Unwind scopes and remove adapter
  Note over Queue: Revoke URL and release the next job
  Queue-->>Caller: Result or original failure
```

A previous failure cannot poison the queue. The current caller receives its own rejection while the queue advances on either settlement. The worker already serializes evaluations per process and calls the shared evaluator directly.

## Debug identifiers · `debugIds.ts`

### Supported call shapes

| Function                                                                | Maximum arguments including the label | Ambiguity to preserve                                                         |
| ----------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------- |
| `style`, `fontFace`, `keyframes`, `recipe`                              | 2                                     | A supplied second argument is already a label.                                |
| `createContainer`, `createViewTransition`                               | 1                                     | Only an empty argument list has room.                                         |
| `createVar`, `layer`                                                    | 2                                     | A string can be the label. An object literal can be options.                  |
| `createTheme`                                                           | 3                                     | The second argument can be tokens or the label for the one-argument overload. |
| `styleVariants`                                                         | 3                                     | The second argument can be a mapper or a label.                               |
| `createGlobalTheme`, `createThemeContract`, `createGlobalThemeContract` | No debug argument                     | Adding one can select another overload or change variable generation.         |

### Walk a declaration

```ts
import { style as box } from '@vanilla-extract/css'
import * as css from '@vanilla-extract/css'

export const card = {
  title: box({ fontWeight: 'bold' }),
  parts: { body: css.style({ padding: '8px' }) },
}
```

| Binding                                        | Resolved call                      | Inserted label    |
| ---------------------------------------------- | ---------------------------------- | ----------------- |
| `card.title`                                   | Named import `style` through `box` | `card_title`      |
| `card.parts.body`                              | Namespace member `style`           | `card_parts_body` |
| `export default style(...)` with a real import | Default expression                 | `default`         |
| `const [light, vars] = createTheme(...)`       | First tuple binding                | `light`           |

The walker operates on supported module-level expressions. It does not infer bindings from unrelated packages, an unbound function name, or a type-only import. An arbitrary wrapper function, computed expression, or callback can hide the immediate call site. Preserve such code when its identity is uncertain.

Oxc's JavaScript offsets index the original string. Count line breaks before the call and insert the extra argument after the previous argument. This preserves CRLF, Unicode, comments, and trailing commas. A malformed tree is rejected before edits are returned.

## Source maps · `ruleLocation.ts` and `sourceMap.ts`

```text
Mapped API call at line 12
        │
        ▼
  at(12, style, 8) ──► collector records line 12 and column 8
        │
        ▼
  Prefix the cloned selector with /* <render-id>:0:12:8 */
        │
        ▼
  transformCss ──► locate comment ──► remove comment
        │
        ▼
  CSS position + source index + original position
        │
        ▼
  Base64 VLQ segments ──► inline CSS map ──► Bun output map
```

The location helper saves the previous line and column on the active file scope, calls the original function, and restores both even if the call throws. Each render selects its own marker prefix. The scanner consumes whole strings, escapes, and comments to preserve authored values. The worker captures original source text for `sourcesContent` before injecting labels. Multiple rules created by one call can therefore point at the same declaration. Mappings store zero-based positions.

| Stage            | Invariant                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------- |
| Marker injection | Work on copies. Preserve original rules for subsequent rendering.                             |
| Transformation   | Keep the collector installed so composition references are recorded.                          |
| Extraction       | Remove the marker and separator while preserving meaningful whitespace.                       |
| Map encoding     | Sort by line and column. Reset generated columns on each new line and preserve source deltas. |
| Concatenation    | Add the preceding sheets' line counts and remap the source indices.                           |
| Final output     | Use `inputSourcemaps: true` with an outer source map option on a supporting Bun version.      |

The compiler can return an inline map on both supported runtimes. In the tested configuration, Bun `1.4.5` emitted only the JS output map. Bun `1.5.0` and its tested canaries also emitted a CSS map. The tests decode the positions for a theme, a style, and variants. Selectorless declarations and indirect calls can lack a source position.

## Module serialization · `moduleSerializer.ts`

| Export value                                     | Output behavior                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Primitive                                        | Emit a JavaScript literal. Preserve negative zero and non-finite numbers.             |
| Class list                                       | Remove an unused composition identifier when the original class list can stand alone. |
| Array or plain object                            | Recursively encode its elements and own enumerable properties.                        |
| Reference to another export                      | Use its binding and record an ordering dependency.                                    |
| Decorated function                               | Import the named factory once and recreate the function from its arguments.           |
| Default, reserved, or unusual name               | Allocate a local identifier and export it under the public name.                      |
| Cycle, unsupported instance, or ordinary closure | Fail compilation rather than emit incomplete data.                                    |

A recipe can expose class names in its metadata. Keep those arguments intact even when the same strings would be eligible for cleanup in a plain export. The dependency graph emits referenced declarations before their users.

```text
factory import ──► recipe declaration ──► exported object
base class ──────► recipe arguments ────┘
```

## Virtual CSS and serialization · `styles.ts` and `serialize.ts`

### Sharing global rules

The registry keeps one JavaScript import per contributing file scope. On Bun `1.4.x`, a static build with `minify: true` and CSS mapping disabled can also share repeated global declarations inside those sheets. The worker records the start and end of each eligible rule using the complete strings returned by `transformCss`. Only the offsets travel alongside the text.

| Input                                                         | Registry behavior                                                                       | Reason                                                                                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A plain, unconditional `globalStyle` rule                     | Use its CSS as the identity of a nested `@import`.                                      | CSS linking keeps the last occurrence, preserving the [cascade](architecture.md#shared-styles-and-cascade-order). |
| A rule with a function, quoted text, or an escape             | Keep the declaring path.                                                                | Identical `url(./icon.svg)` values can refer to different images.                                                 |
| Local classes or at-rules between shared rules                | Import the intervening block in its original position with its original base directory. | Hoisting a later global above this block could change the winner.                                                 |
| Mapped styles, development server modules, or runtime imports | Keep the original sheet intact.                                                         | Source lines, replacement lifetimes, and runtime stores belong to the file scope.                                 |

Bun `1.5.0` handles duplicate rules in its own CSS linker. The plugin uses ordinary per-scope sheets on that path.

### Resolving imports

| Input                                         | Resolution                                                 | Intended use                  |
| --------------------------------------------- | ---------------------------------------------------------- | ----------------------------- |
| `vanilla-extract:<id>.css`                    | Look up a scoped sheet in the active registry.             | Normal builds and HTML routes |
| `vanilla-extract:virtual.css?source=…&file=…` | Decode the source and use its file as the base for assets. | Portable intermediate modules |
| `./tokens.json?ve-watch-dep`                  | Resolve to an empty module in `ve-watch`.                  | Static dependency edge        |
| `./photo.png` in a generated sheet            | Resolve against the declaring style's directory.           | Local asset processing        |

```text
UTF-8 bytes
  ├── 1,000 bytes or fewer ──────────────► base64url
  └── more than 1,000 bytes
        ├── compression saves space ─────► # + base64url(zstd)
        └── compression adds overhead ───► base64url
```

Use `encodeURIComponent` before embedding the payload in a query. The decoder checks the first character after URL decoding. Compatibility with the package's encoded form does not imply compatibility with a gzip payload.

## Compilation cache · `cache.ts`

A promise in `pending` belongs to one generation of work. Calling `invalidate` clears pending ownership because an unfinished graph might still discover the changed dependency. A late completion can resolve the original caller but must not write over the next generation.

| Request                                          | Result                                              |
| ------------------------------------------------ | --------------------------------------------------- |
| Concurrent request for the same entry            | Reuse the pending promise.                          |
| Retained result and all hashes match             | Return the stored result.                           |
| An input changed, disappeared, or cannot be read | Recompile and retain only a complete snapshot.      |
| Caller disables retention                        | Share concurrent work and drop it after settlement. |
| Invalidated job finishes after its replacement   | Ignore the late cache write.                        |

The plugin shares pending requests by default. An explicit [style session](applications.md#rebuild-a-design-system) also retains completed results for matching settings and virtual sources. It validates imported file contents before reuse. Invalidate the session when an input outside that graph changes. Recreate workers after changing ambient environment values.

## Runtime stores and hot reload

`CssStore` retains successful runtime loads by absolute path. A failed reload drops that entry. The combined view deduplicates sheet paths and adjusts line positions. Use a separate store per application. Clearing it cannot force Bun to run an already cached module again.

`development.ts` handles HTML route invalidation. `hmr.ts` emits the optional runtime hot module. The [HMR guide](hmr.md) documents the file watcher, direct callbacks, event names, and cleanup sequence.

## Critical CSS extraction · `criticalCss.ts`

```mermaid
flowchart TD
  Input{"Which output do you have?"}
  Input -->|Final JS and CSS| Meta["extractRouteCss with metafile"]
  Input -->|Encoded intermediate module| Decode["extractCriticalCss"]
  Input -->|Live runtime imports| Store["CssStore.css"]
  Meta --> Response["injectCriticalCss"]
  Decode --> Response
  Store --> Response
  Response --> Head{"Document has a head?"}
  Head -->|Yes| Insert["Append style inside head"]
  Head -->|No| End["Append style at document end"]
```

The route extractor accepts an original input path, resolves the corresponding output, follows static imports, and reads the associated stylesheet once. Pass a successful build with metadata and retain the artifacts. A standalone HTML document already carries its CSS.

The injector accepts a string, a Bun file, or a response. It escapes closing style sequences and delegates HTML parsing to `HTMLRewriter`. Return the response directly to preserve streaming, status, and application headers. The injector drops stale validators and lengths. The [application guide](applications.md) covers nonces, cancellation, route links, and compression.

## Precompiled design systems · `precompile.ts`

| Input or stage  | Behavior                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `entries`       | Resolve paths relative to `rootPath`, preserve explicit order, and drop duplicates.                                        |
| `patterns`      | When entries are absent or empty, sort each glob's matches. Skip dotfiles and directory symlinks.                          |
| `outdir`        | Retain relative subdirectories and use `.css.js` for JavaScript. Reject escapes, conflicting targets, and output symlinks. |
| `concurrency`   | Bound subprocess execution. The caller's entry order determines output order.                                              |
| Styles          | Pass unique sheets through Bun and collect `styles.css` plus any copied assets.                                            |
| `bytecodeCache` | Also emit Bun-specific bytecode and its JavaScript under `bytecode/`.                                                      |
| Failure         | Release the private session. Keep the current directory until the prepared output passes validation.                       |

See [design system publication](applications.md#publish-a-design-system) for `minify`, `precompress`, manifest-based cleanup, and publication failures. A supplied `session` owns the pool and stays available after publication.

The serializer already separates the JavaScript declarations from bundler-only imports. The precompiler uses those sections directly. Keep factory modules available to consumers if a design system exports recipes.

## Compile-time macros

| Subpath         | Function                              | Result                                            |
| --------------- | ------------------------------------- | ------------------------------------------------- |
| `/macros/theme` | `token(source, path)`                 | String representation of a string or numeric leaf |
| `/macros/theme` | `tokens(source, mapping)`             | Flat object with the requested names              |
| `/macros/css`   | `mixColors(a, b, weight)`             | Interpolated six-digit hex color                  |
| `/macros/css`   | `spacingScale({ base, multipliers })` | Pixel values in input order                       |
| `/macros/css`   | `typeScale({ base, ratio, steps })`   | Named sizes centered on the middle step           |

```ts
import { token } from '@earthlings/vanilla-extract-plugin-bun/macros/theme' with { type: 'macro' }

const primary = token({ brand: { accent: 'purple' } }, 'brand.accent')
```

Bun sees macro calls after the loader returns transformed source. Arguments must be statically known and results must be serializable. A normal import keeps ordinary execution semantics. There is no automatic macro-routing option.

## Dependency strategy

| Dependency or API                              | Where it runs                                   | Reason                                                         |
| ---------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------- |
| `@vanilla-extract/css`                         | Evaluation and CSS rendering                    | Share the upstream style engine and active adapter.            |
| `oxc-parser`                                   | Worker when debug names or mappings are enabled | Locate syntax without regenerating the full module.            |
| Recipes, sprinkles, dynamic, and CSS utilities | Applications that import them                   | Preserve each library's runtime semantics.                     |
| `Bun.build`                                    | Inner dependency graph and outer application    | Bundle, resolve, process assets, and expose metadata.          |
| `Bun.Transpiler`                               | Selected test assertions                        | Inspect emitted imports without running a module.              |
| Bun-compatible path and filesystem APIs        | Runtime, development server, and precompiler    | Normalize paths, watch directories, and validate destinations. |
| Happy DOM                                      | Local tests                                     | Supply a document without replacing Bun's Web APIs.            |
| Playwright and the vendored workspace          | Browser and upstream checks                     | Exercise real components and unchanged reference images.       |

The package ships its source. Inspect both manifests and run a packed consumer before changing subpaths, worker imports, or the runtime dependency graph.
