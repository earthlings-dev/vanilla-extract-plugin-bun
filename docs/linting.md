# Linting

[Testing](plugin-testing.md) · [Architecture](architecture.md) · [Internals](internals.md)

Bun checks types, runs the linter, and formats this project. The controls live in [`tsconfig.json`](../tsconfig.json) and [`bunfig.toml`](../bunfig.toml). The seven vanilla-extract rules have their own implementation under [`src/eslint/`](../src/eslint/). Their JavaScript plugin API explains the ESLint-compatible names in the source.

## Commands

| Intent                               | Command                                               | Effect                                              |
| ------------------------------------ | ----------------------------------------------------- | --------------------------------------------------- |
| Check the project types              | `bun check` or `bun run typecheck`                    | Check source and tests without emitting JavaScript. |
| Lint with the release policy         | `bun lint --max-warnings 0`                           | Fail on errors or warnings.                         |
| Inspect an effective configuration   | `bun lint --print-config=tests/fixtures/basic.css.ts` | Show how overrides apply to this file.              |
| Identify native and JavaScript rules | `bun lint --doctor`                                   | Report the active rule families and local plugin.   |
| Apply available fixes                | `bun run lint:fix`                                    | Run `bun lint --fix` and write fixes.               |
| Format the project                   | `bun run format`                                      | Run `bun fmt` and write the supported files.        |
| Inspect formatter coverage           | `bun fmt --doctor`                                    | Show which formatters handle project files.         |

Bun `1.4.5` supports the project type check and formatter. Bun `1.5.0` also includes the native linter. Invoke `bun lint` directly.

### Selecting the lint runtime for tests

The local rule tests use `process.execPath` unless `BUN_LINT` identifies another Bun executable. The helper checks whether that executable advertises a linter. A run that skips those cases cannot establish local rule behavior.

```sh
BUN_LINT="$(command -v bun)" bun-1.4.5 test
```

In this example `bun` resolves to `1.5.0` or a lint-capable canary and `bun-1.4.5` represents the compatibility runtime. A development machine needs both only when reproducing the two-version matrix.

## Design principles

```text
                     TypeScript and TSX
                             │
         ┌───────────────────┼───────────────────┐
         ▼                   ▼                   ▼
     bun check            bun lint             bun fmt
     Type contract        Rule diagnostics     Layout and imports
                             │
                  ┌──────────┴──────────┐
                  ▼                     ▼
             Built-in checks      Local style rules
             Type-aware           Syntax and bindings
```

The type checker owns assignability, nullability, and the public TypeScript surface. The linter identifies questionable usage and protects the worker import boundary. The formatter owns layout. Review each command's result separately.

## Rule inventory

### Core JavaScript and TypeScript

Bun `1.5.0` reported the following enabled native families with `bun lint --doctor`. Recheck the inventory when upgrading Bun. Rule names in a config dump can include disabled entries.

| Native family          | Enabled | What it checks here                                                                |
| ---------------------- | ------: | ---------------------------------------------------------------------------------- |
| ESLint-compatible core |      55 | Control flow, exception causes, cleanup, and numerical precision                   |
| `@typescript-eslint`   |      51 | Unsafe values and calls, promises, nullability, type imports, and enum comparisons |
| `bun:test`             |       8 | Focused cases, duplicate titles, and unobserved assertions                         |
| `import`               |       4 | Cycles, self-imports, empty import blocks, and restricted paths                    |
| Oxc                    |      10 | Comparisons, bitwise operations, missing throws, and accumulating spreads          |
| Unicorn                |       5 | Listener cleanup, request options, shared mutable references, and imports          |
| Promise                |       4 | Invalid arity, repeated settlement, and cleanup returns                            |
| Bun                    |       2 | Native addon loading and JSX nesting                                               |
| React                  |       2 | JSX usage and duplicate properties                                                 |

The local plugin contributes seven additional JavaScript rules. The checks cover the same risks as the Solid build tooling where they apply to this plugin. Type-aware rules catch ignored failures, unhandled promises, and values crossing untyped boundaries. Numerical and control-flow rules catch invalid comparisons and precision loss. The public entry graph test independently checks that production cannot import Vite, Rolldown, or the comparison integrations. The native family names do not require installing the old ESLint plugin packages.

### Strict compiler settings

| Setting                                           | Example consequence                                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `strict`                                          | Narrow optional values before dereferencing them.                                               |
| `noUncheckedIndexedAccess`                        | Check an array element or map result before assuming it exists.                                 |
| `exactOptionalPropertyTypes`                      | Omit an absent option instead of explicitly passing `undefined` to a property that excludes it. |
| `noPropertyAccessFromIndexSignature`              | Use an indexed access for a dynamic key.                                                        |
| `noImplicitReturns`, `noFallthroughCasesInSwitch` | Make control-flow decisions explicit.                                                           |
| `verbatimModuleSyntax`                            | Mark type-only imports so they cannot become runtime dependencies.                              |
| `noUnusedLocals`, `noUnusedParameters`            | Keep the implementation and test fixtures free of abandoned bindings.                           |

### Async and regular expression checks

| Area                 | Example rule                              | What to review                                       |
| -------------------- | ----------------------------------------- | ---------------------------------------------------- |
| Pending work         | `@typescript-eslint/no-floating-promises` | Which caller observes the rejection?                 |
| Callbacks            | `@typescript-eslint/no-misused-promises`  | Does the receiving API wait for the callback?        |
| Awaiting a value     | `@typescript-eslint/await-thenable`       | Is the value actually a promise on this Bun version? |
| Pattern construction | `no-invalid-regexp`                       | Does the pattern compile for all supported inputs?   |

### Code quality, safety, and hygiene

| Concern             | Current owner                       | Example                                                    |
| ------------------- | ----------------------------------- | ---------------------------------------------------------- |
| Unsafe values       | Type-aware native rules             | Narrow unknown data before reading a member.               |
| Branch correctness  | Compiler and native rules           | Avoid losing control flow in a `finally` block.            |
| Test isolation      | Bun test rules and behavioral tests | Exercise a worker crash with a dedicated pool.             |
| Unused suppression  | Linter options                      | Remove obsolete directives after a diagnostic is resolved. |
| Public re-exports   | Package entry points and review     | Keep supported imports in both manifests.                  |
| Functional style    | Project review                      | Prefer small functions with explicit resource ownership.   |
| Layout and ordering | Formatter                           | Sort imports while preserving the intended side effects.   |

The native defaults are not a one-to-one port of every old ESLint preset. In particular, earlier anti-barrel, functional-programming, import-order, and non-JavaScript plugins should not be presented as active checks. Use the effective configuration for the exact file.

### Formatting and non-JavaScript files

| Input                | Treatment                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| JS, MJS, TS, and TSX | Bun applies its supported lint and format behavior. There is no standalone ESLint flat-config override for plain JavaScript. |
| JSON and JSONC       | The formatter handles supported manifests and configuration. The compiler owns TypeScript config semantics.                  |
| CSS                  | Bun's bundler processes generated styles. A TypeScript rule does not validate every CSS value.                               |
| Markdown             | The formatter preserves prose wrapping. Check links, diagrams, examples, and tables separately.                              |
| YAML                 | Formatting can change quotes in workflow or dependency configuration. Review those diffs before committing.                  |

| Formatter setting | Value      | Purpose                              |
| ----------------- | ---------- | ------------------------------------ |
| `printWidth`      | 110        | Bound the layout of code.            |
| `tabWidth`        | 2          | Use two-space indentation.           |
| `semi`            | false      | Omit optional statement terminators. |
| `singleQuote`     | true       | Prefer single-quoted strings.        |
| `sortImports`     | true       | Group and order imports.             |
| `proseWrap`       | `preserve` | Keep authored paragraphs intact.     |

## Architectural boundaries

```mermaid
flowchart TD
  Plugin["Plugin entry"] --> Pool["WorkerPool"]
  Pool -->|IPC| Worker["Worker subprocess"]
  Plugin --> Runtime["Runtime evaluation queue"]
  Worker --> Evaluate["Shared evaluator"]
  Runtime --> Evaluate
  Evaluate --> Adapter["Collector and file scope"]
  Worker --> Parser["Oxc transform"]
  Worker --> Render["CSS renderer and serializer"]
  Render --> Adapter
```

The arrows between processes represent messages. An import of the runtime entry from the worker would initialize host-side behavior inside the child. `import/no-restricted-paths` enforces the dependency direction for the configured modules.

| Importer     | Examples                                                             | Forbidden imports                                                                              |
| ------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Worker       | `worker.ts`                                                          | Host registration, evaluation queue, pool, development graph, registry, and CLI-facing helpers |
| Shared       | `evaluateModule.ts`, `adapter.ts`, `ruleLocation.ts`, `sourceMap.ts` | The host group and the worker entry                                                            |
| Main process | `index.ts`, `compiler.ts`, `workerPool.ts`                           | The runtime must not execute the worker message loop. Import worker types with `import type`.  |
| Tests        | `tests/*.test.ts`                                                    | These zones do not restrict tests that verify internals.                                       |

The negative test passes one legal adapter import and one forbidden entry-point import to the actual linter with the filename `src/evaluateModule.ts`. Only the entry-point import should produce a zone error.

## Rule overrides

| File selection                     | Rule                                          | Severity                         |
| ---------------------------------- | --------------------------------------------- | -------------------------------- |
| Project scripts                    | `import/no-restricted-paths`                  | Error                            |
| Project scripts                    | `vanilla-extract/no-global-style-outside-css` | Warning                          |
| `*.css.ts`, `*.css.tsx`            | Six additional style rules                    | Warning                          |
| Generated output and vendored code | Excluded paths                                | No diagnostics from this project |

The release invocation treats warnings as failures. Inspect a real diagnostic before choosing a fix. Disabling a rule to make a command pass would hide the underlying problem.

## ESM rule plugin for vanilla-extract

### Usage by consumers

The default export at `@earthlings/vanilla-extract-plugin-bun/eslint-plugin` contains a `meta` object and seven rule definitions. Bun can load that subpath from the consuming project's `bunfig.toml`.

```toml
[lint]
typeAware = true
plugins = ["@earthlings/vanilla-extract-plugin-bun/eslint-plugin"]

[[lint.overrides]]
files = ["**/*.css.ts", "**/*.css.tsx"]

[lint.overrides.rules]
"vanilla-extract/omit-redundant-style" = ["warn", { mode = "safe", requireTypeInfoForFix = true }]
"vanilla-extract/no-unused-style" = "warn"
```

A tool that accepts ESLint-style ESM plugins can register the same object under the namespace `vanilla-extract`. Its loader must support the package's TypeScript source.

```js
import plugin from '@earthlings/vanilla-extract-plugin-bun/eslint-plugin'

export default [
  {
    files: ['**/*.css.ts', '**/*.css.tsx'],
    plugins: { 'vanilla-extract': plugin },
    rules: { 'vanilla-extract/no-unused-style': 'warn' },
  },
]
```

### Local rule reference

| Rule                             | Detects                                                                       | Result                                                    |
| -------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| `no-global-style-outside-css`    | Importing `globalStyle` or `globalFontFace` outside a TypeScript style module | Report the import.                                        |
| `no-inline-theme-vars`           | Literal strings such as `var(--accent)` inside supported style objects        | Prefer a theme contract reference.                        |
| `no-single-style-object-array`   | A one-element array containing one object                                     | Offer the object directly when comments can be preserved. |
| `no-unused-style`                | A discarded style call or unused local binding                                | Report the unused style.                                  |
| `omit-redundant-style`           | A single-element composition                                                  | Select a fix or suggestion using the options below.       |
| `prefer-style-array-composition` | Empty selector blocks that only concatenate another class with `&`            | Suggest an array composition.                             |
| `style-export-name`              | Generic names on exports                                                      | Encourage names that describe the element or purpose.     |

### Rule options

| `omit-redundant-style` option  | Rule default | Project policy                                                      |
| ------------------------------ | ------------ | ------------------------------------------------------------------- |
| `mode`                         | `'safe'`     | Safe mode. Aggressive mode can unwrap an array and retain the call. |
| `reportOnly`                   | false        | When true, report without offering edits.                           |
| `allowTemplateWithExpressions` | false        | Opt in before treating interpolated templates as strings.           |
| `requireTypeInfoForFix`        | false        | Enabled here. Require recognized string evidence before autofixing. |

The optional `disallowedNames` list for `style-export-name` replaces the default list. Matching ignores case. The defaults include `style`, `styles`, `class`, `classes`, `className`, `classNames`, `css`, `stylesheet`, and `theme`.

### Type-aware linting and safe fixes

Bun's native rules can use type information. The local JavaScript rule resolves imported bindings and reads explicit syntax. It recognizes a string annotation on a variable declarator. It does not run a TypeScript program to infer every expression's type.

| Input                                                     | Safe action under the project configuration                        |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| `const name: string = 'card'` followed by `style([name])` | The explicit annotation permits dropping the wrapper.              |
| `const name = getClass()` followed by `style([name])`     | Report the uncertain case and leave an automatic edit unavailable. |
| `style([/* keep */ name])`                                | Preserve the comment and report without replacing the call.        |
| `style([base, extra])`                                    | Leave the multi-element composition intact.                        |
| A local function also called `style`                      | Resolve the binding and ignore the unrelated function.             |

## Ignored paths and rule tests

Formatting and linting exclude vendored sources, coverage output, local harness data, and temporary fixture directories. Keep the source and tests in scope. For a new rule, add both a valid input and an invalid one. Check the message ID, suggested output, automatic fix, and a real alias or shadowing case when import identity matters.

```sh
bun test tests/eslint-plugin.test.ts tests/eslint-vanilla-extract-rules.test.ts tests/eslint-vanillaExtractImports.test.ts
```

The test helper passes source and a filename on standard input. It evaluates JavaScript rules with native type-aware linting disabled for those individual cases. The full project lint command exercises the configured type-aware checks.
