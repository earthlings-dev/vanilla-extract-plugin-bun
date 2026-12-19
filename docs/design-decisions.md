# Design decisions

[Architecture](architecture.md) · [Internals](internals.md) · [HMR](hmr.md) · [Testing](plugin-testing.md)

The plugin must evaluate ordinary TypeScript style modules, preserve vanilla-extract semantics, and make the resulting styles available in each Bun execution environment. This guide records the reasoning behind those choices and the evidence that would justify revisiting them.

## Decision map

```mermaid
flowchart TD
  Input["Style import"] --> Graph["Resolve the whole graph in Bun"]
  Graph --> Need{"Need labels or mappings?"}
  Need -->|Yes| Parse["Oxc collects source edits"]
  Parse --> Scope["Wrap every style scope"]
  Need -->|No| Scope
  Scope --> Live{"Need live JS functions?"}
  Live -->|Yes| Host["Queue a runtime import"]
  Live -->|No| Child["Evaluate in a worker"]
  Host --> Store["CSS store and live exports"]
  Child --> Bundled{"Delivery format"}
  Bundled -->|Build| Registry["Virtual CSS and ESM"]
  Bundled -->|Library| Static["Standalone ESM and styles.css"]
  Bundled -->|Intermediate| Portable["Encoded imports"]
  Bundled -->|Application| Pair["Checked style session and public route links"]
```

## Constraints

| Constraint                                                    | Consequence                                                                                                                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bun owns resolution, bundling, and CSS processing             | Use its loader and plugin APIs. Keep the application in control of CSS targets, output naming, splitting, and minification.                                              |
| Vanilla-extract owns style semantics                          | Reuse its adapter, file-scope stack, class generator, and CSS renderer. An integration should not implement its own selector language.                                   |
| No esbuild, Babel, or Vite transform pipeline in shipped code | Use Oxc to read source syntax and Bun to compile it. Upstream testing has its own workspace. A transitive helper such as `@babel/runtime` does not run Babel transforms. |
| ESM and TypeScript source distribution                        | The package exports its source. Bun loads it directly, including the worker entry beside the other modules.                                                              |
| Separate evaluation from delivery                             | Runtime values can include closures. Browser modules must reconstruct functions and import sheets. Server-side rendering needs the final CSS for a selected entry.       |
| Inputs belong to the caller                                   | Compile virtual files without writing them to the source tree. Keep file references relative in generated application code. Respect caller-owned resources.              |

## Why use an inner Bun build?

Consider a button that references a theme variable and composes a base class.

```ts
import { style } from '@vanilla-extract/css'

import { base } from './base.css'
import { vars } from './theme.css'

export const button = style([base, { color: vars.color.primary }])
```

The value of `vars.color.primary` comes from executing another module. The meaning of `base` can depend on a composition, which the CSS renderer must also know about. A single-file TypeScript transform leaves that work to the caller.

| Capability used here                             | `Bun.Transpiler` | Inner `Bun.build` |
| ------------------------------------------------ | ---------------- | ----------------- |
| Read imports or strip type syntax                | Yes              | Yes               |
| Resolve the transitive graph under build options | No               | Yes               |
| Apply the file loader to each imported style     | No               | Yes               |
| Supply virtual overrides to the whole graph      | No               | Yes               |
| Produce an executable module and input metadata  | No               | Yes               |

The inner build targets Bun even when the outer build targets a browser. Styles execute in Bun. Its ESM output keeps the installed vanilla-extract packages external so calls can reach the active adapter. Bare imports can register global rules. The inner build ignores dependency annotations that could remove those calls before evaluation.

### File scope and package identity

A root-relative path makes class names reproducible across checkouts. The package name distinguishes files with equivalent paths in separate packages. A wrapper opens a scope before each module's declarations and closes it afterward. The evaluator also unwinds a scope if a declaration throws and prevents the generated footer from running.

The plugin declares the CSS engine as a required peer and uses the same range in its development dependencies. A library with multiple physical copies of the CSS package can put its adapter and style calls on different stacks. Keep versions compatible and test the packed consumer when changing resolution. An alias may resolve a package to a different location, so the observed input graph matters more than the spelling of its import.

## Why Oxc for debug identifiers?

A function named `style` can belong to another package or a local binding. A string literal can contain an entire example declaration. The transform needs binding and expression information. A textual search cannot reliably distinguish those cases.

| Approach                                             | What it provides                                           | Decision                                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [Oxc parser](https://oxc.rs/docs/guide/usage/parser) | Typed syntax, offsets in JS strings, and structured errors | Use `parseSync` with TypeScript AST fields. Inspect errors before collecting edits.                                         |
| SWC core                                             | Typed syntax and UTF-8 byte positions                      | Its byte spans require conversion before JavaScript string edits. Maintaining two walkers would create two naming policies. |
| Babel integration                                    | A mature transform with a larger compilation pipeline      | Use upstream behavior as a reference for overloads and aliases. Keep the runtime dependency graph smaller.                  |
| Bun transpiler scan                                  | Import and export information                              | Useful for inspecting a module's dependencies. The call expressions and declaration ancestry are still needed.              |
| Native `onBeforeParse`                               | Parallel access to source buffers before parsing           | Consider this for measured file-wrapping overhead. A native addon would still need a syntax tree and platform packaging.    |

The transform identifies named and namespace imports, follows supported declaration patterns, and inserts an argument only where the overload allows one. An explicit debug label survives. The caller's comments, macro import attributes, and surrounding syntax retain their spelling. A second pass should have no new arguments to add.

Short identifiers without source maps skip Oxc. Mapped builds need call locations independently of naming. The default parser transfer mode works on the supported runtimes. Compare alternate transfer modes only with equivalent transformations and representative workloads. The API choice does not imply an end-to-end speed ratio.

## Why isolate the worker?

Starting a nested build during synchronous plugin setup can stall progress. The loader dispatches work on demand to a subprocess started with the running Bun executable. A worker can receive IPC without a thread startup handshake. One child owns each active evaluation so its mutable adapter stack cannot be changed by another compilation in the same child.

A queue lets independent entries compile concurrently up to the pool limit. A process handling a request stays referenced. An idle process cannot prevent normal host exit. When a child dies, reject its active request and use the next available slot for queued work. Replaying the failed evaluation automatically could execute side effects twice.

A thread-based pool would need equivalent isolation, readiness, error propagation, and shutdown behavior. `Bun.isMainThread` reports the thread context. `import.meta.main` only identifies the entry module. The subprocess also needs an IPC channel.

| Worker state         | What can proceed                    | Failure behavior                                         |
| -------------------- | ----------------------------------- | -------------------------------------------------------- |
| No process yet       | First load starts a child           | The request receives a dispatch error if spawning fails. |
| All children busy    | Additional tasks wait in FIFO order | A crash frees a slot for queued work.                    |
| Waiting for a result | One child owns one request          | An unexpected exit rejects only that request.            |
| Idle                 | The next task reuses a live process | A child that already exited is discarded before sending. |
| Terminated           | No new work is admitted             | Pending and queued callers receive a termination error.  |

### Why evaluate live exports in the caller?

The worker's structured-clone channel cannot transfer JavaScript closures. The runtime needs actual functions from `recipe` and `createSprinkles`. Bundle in the worker and import on the main thread under a serialized adapter queue. A failed import rejects its own promise while leaving the next evaluation runnable.

The evaluator wraps its code in a `File` and creates a fresh `blob:` URL. A distinct URL prevents a previous module evaluation from supplying cached exports. Revocation happens after import settles. This also avoids representing the full executable as a base64 data URL.

## Why generate JavaScript for bundled exports?

A consumer imports an ESM module. Binary structured cloning can transport data between processes but cannot express a named export or the factory import needed to recreate a recipe. The serializer handles plain data and the metadata supplied by vanilla-extract. Unsupported functions, malformed metadata, and cycles produce errors.

The serializer allocates private aliases around public names and emits dependencies before their users. A shared reference can be significant to the consumer. Factory arguments preserve composition identifiers exposed through public class-name objects. Ordinary class lists can omit an identifier that the renderer proved unused.

The CSS transform must run with the same collector installed. In particular, a selector can mark a composition used during rendering. Reversing the order would produce class lists that fail to match the final selectors. The upstream features and sprinkles browser cases cover this interaction.

## CSS ownership and extraction

### Why separate file scopes?

A single stylesheet per entry would duplicate shared themes and give the entire graph one base directory for asset URLs. Each originating scope instead produces a sheet with its own relative file path. Bun receives each through the regular `css` loader. Applying CSS Modules again would rename the class names that vanilla-extract already scoped.

Short virtual IDs refer to a build-local registry. Their identity includes the originating file and content. A change produces a new identity, and repeated imports of an unchanged file can share one result. A hash collision must not silently substitute another sheet. The loader keeps relative asset resolution with the declaring file.

| CSS consumer                            | Required information                    | Appropriate representation    |
| --------------------------------------- | --------------------------------------- | ----------------------------- |
| Current build                           | Origin, text, and mappings              | Registry ID                   |
| Another process reading intermediate JS | Self-contained CSS content              | Encoded URL                   |
| SSR route                               | CSS linked to one entry                 | Output metadata and artifacts |
| Runtime application                     | Live entries loaded so far              | Application-owned store       |
| Published design system                 | Standalone stylesheet and copied assets | `styles.css`                  |

### Why retain the portable codec?

A pre-bundle consumer can read a self-contained `vanilla-extract:virtual.css` import in another process. That format uses base64url and optionally Zstandard. Above 1,000 UTF-8 bytes, the encoder retains compressed data only if it saves space after accounting for the flag. The initial `#` must be escaped inside a URL. Both ends use the same codec. An upstream gzip payload has a different format.

The normal worker response contains CSS once. A portable compilation can still expose a merged string, its encoding, and the generated JavaScript, but ordinary bundling no longer transports all three strings.

### Why use emitted assets for SSR?

Bun resolves virtual imports while linking JavaScript. The compiler's input URLs may have disappeared completely by the time an application reads its final bundle. Follow the entry's static output imports and [metafile CSS associations](https://bun.com/docs/bundler#metafile) instead. An unrecognized entry is an error. A recognized entry with no associated styles is valid.

`HTMLRewriter` can inject a style into a streamed response without searching arbitrary strings for a closing head tag. Its document-end handler covers fragments. Escaping closing style sequences keeps user-authored CSS strings inside the style element. Tests check the first delivered chunk before the producer closes the body, as well as status, headers, and the final HTML.

### Why separate precompilation?

Design systems can publish JavaScript and CSS independently of the plugin. Rendering the serializer's declaration and factory sections preserves module semantics without a regular expression that removes imports. Parallel compilation may finish out of order, so collect results in explicit entry order and emit each shared sheet once. Validate output containment before writing. Bun bytecode is opt-in and requires a compatible consumer runtime.

## Watch, cache, and HMR decisions

The optional [style session](applications.md) caches a result for one physical entry with a configuration identity and worker input hashes. The ordinary plugin retains its pending-only policy. A coordinated build rejects source drift after compiling the server. Reusing a result assumes deterministic style evaluation. Recreate a session after changing implicit environment values or package resolution rules.

The browser needs both the last working stylesheet and a chance to repair a failed new import. Failed jobs report attempted paths independently of their CSS. The development graph subscribes to those paths without publishing a partial stylesheet. A successful job replaces the subscriptions.

A pending compile belongs to the request that started it. A later invalidation prevents its result from populating a newer cache slot. A retained disk cache can hash all resolved inputs, but file contents alone cannot identify a virtual overlay or a different configuration. The live plugin coalesces pending jobs without retaining a disk snapshot for every load.

Bun's server watches real files. A virtual import in a custom namespace can express an edge in a metafile without producing a filesystem event. The development graph therefore observes the worker's resolved inputs and refreshes a private file for each affected owner. Bun then publishes updated modules and styles. [HMR and watch mode](hmr.md) covers replacement, cleanup, and version differences.

The optional runtime module uses direct `import.meta.hot` calls and the `bun:` events. It cannot assume that `prune`, `invalidate`, or `send` are functional on every supported version. A server-side store and a browser module do not share JavaScript objects.

## Environment, macros, and source maps

A readable class name is a debugging choice. Evaluation mode controls application logic. The test fixture for `NODE_ENV` produces black in production and red in development for both identifier formats. Explicit environment maps are quoted as literals. Prefer a public prefix or named replacements because any value used by a declaration can reach the final CSS.

A macro import declares build-time execution explicitly with `with { type: 'macro' }`. The plugin sees the original source in `onLoad`, then Bun visits the calls and inlines serializable results. A macro should have statically known inputs and must not depend on a plugin registration in its caller's process.

A mapped style call records its line while the adapter collects the rules. This avoids guessing a location from class-name text. Only rules with known declarations and selectors receive markers. Browser output must be checked independently because CSS input-map support differs between Bun versions.

| Evaluation mode | Identifier choice | Example from `env-var.css.ts`   |
| --------------- | ----------------- | ------------------------------- |
| Production      | `short`           | Black with compact class names  |
| Production      | `debug`           | Black with readable class names |
| Development     | `short`           | Red with compact class names    |
| Development     | `debug`           | Red with readable class names   |

## Package and tooling decisions

Both manifests export TypeScript source, the critical CSS helpers, precompilation, the rule plugin, and the two macro modules. A release needs a packed-consumer check because a source import from the checkout cannot expose missing subpaths or undeclared dependencies.

Bun checks types, formats the project, and runs the linter on a supporting version. The seven local rule implementations receive the JavaScript plugin API. Built-in type-aware rules and custom rules have different evidence available for a fix. [Linting](linting.md) records the distinction. [Upstream testing](upstream-testing.md) records which tests exercise the plugin and which require another runtime.

## Alternatives and compatibility limits

| Alternative                                   | Why the current design differs                                                                               | Revisit when                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Run the inner build in the outer loader       | Subprocess isolation protects the adapter and prevents a nested build from blocking the caller's event loop. | A supported API provides equivalent progress and isolation.                |
| Use `import.meta.main` to select the IPC path | Entry-point identity says nothing about which thread is running or whether a process has an IPC channel.     | The transport changes.                                                     |
| Use Vite event names                          | Bun exposes `bun:` events directly. A second prefix risks registering the same action twice.                 | A supported host requires a different event contract.                      |
| Use legacy `assert` syntax for macros         | The supported Bun versions accept `with` attributes.                                                         | The runtime support policy changes.                                        |
| Drive browser updates with `hot.send()`       | The development server already delivers CSS updates.                                                         | The application needs a bidirectional protocol with a supported transport. |
| Infer CSS origin from readable names          | Short hashes and explicit labels make name-based inference unreliable.                                       | The renderer exposes native rule-level source positions.                   |
| Retain cross-build results by path alone      | The same file can have different virtual inputs, modes, aliases, or package identities.                      | A cache can validate every relevant input.                                 |
