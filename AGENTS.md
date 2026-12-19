# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Project Overview

- `@earthlings/vanilla-extract-plugin-bun` is a Bun bundler/runtime plugin for vanilla-extract CSS-in-JS. It compiles `.css.ts` modules with Bun-native worker, build, evaluation, and serialization paths and exports TypeScript source directly without a publication build step.
- A static build and an HTML route emit per-scope CSS through the `ve-css` namespace. Runtime imports return live exports through `loader: 'object'` by default. `docs/architecture.md` owns the diagrams and `docs/internals.md` owns the implementation reference.
- Keep the README, JSDoc, guides, and test explanations aligned with implementation changes. Preserve useful diagrams and comparison tables. Use `$document-typescript-projects` for documentation changes.

## Project Structure & Module Organization

- `src/` contains the Bun plugin implementation (compiler, worker pool, cache, serializer, critical CSS utilities, macros, adapters).
- `tests/` holds Bun test runner suites; fixtures live in `tests/fixtures/`.
- `docs/architecture.md` — system design overview and data flow diagrams.
- `docs/design-decisions.md` — technical rationale and constraints.
- `docs/internals.md` — per-module implementation reference.
- `docs/hmr.md` — HMR and watch mode behavior.
- `docs/plugin-testing.md` documents plugin-focused test guidance.
- `docs/upstream-testing.md` documents how to validate against upstream vanilla-extract fixtures.
- `bunfig.toml` configures Bun runtime + tests (coverage thresholds, randomization, preload files).
- `vendor/` contains upstream fixtures and third-party sources; avoid editing unless a test fixture update is intended.

## Build, Test, and Development Commands

- `AGENT=1 bun test`: run the full test suite (respects `bunfig.toml` settings).
- `AGENT=1 bun test tests/compiler.test.ts`: run a single test file.
- `AGENT=1 bun test --test-name-pattern "pattern"`: run tests matching a name.
- `AGENT=1 bun check` checks project types with Bun. `bun run typecheck` delegates to it.
- `AGENT=1 bun lint --max-warnings 0` runs the native linter on Bun `1.5.0` or a supporting canary.
- `AGENT=1 bun run lint:fix` applies Bun's lint fixes.
- `AGENT=1 bun run format` runs `bun fmt` and nightly Rustfmt for the optional native crate.
- `AGENT=1 bun run check:native` checks the Rust crate, runs Clippy, and builds Rustdoc. Use Rust `1.100` or newer. `AGENT=1 bun run test:native` builds the Linux addon and tests Rust and Bun worker behavior.
- `AGENT=1 bun run test:upstream` runs Vitest with the plugin stylesheet adapter. On macOS, `AGENT=1 bun run test:browser` runs Playwright Chromium and `Bun.WebView` WebKit in parallel. Use `AGENT=1 bun run test:chromium` for Chromium alone. Follow `docs/upstream-testing.md` for setup and the two Node-only files.

## Runtime & Debugging

- Set `VE_DEBUG=1` before launch to trace worker dispatch and completion. Prefix Bun commands with `AGENT=1`.
- `Bun.build({ plugins: [...] })` uses structured worker results and virtual stylesheets.
- `Bun.serve` HTML routes use the static plugin configuration and the development dependency graph.
- `Bun.plugin(...)` uses runtime evaluation and a CSS store. The optional runtime hot module has separate state.

The `package.json` contains `install-fnm`, `npm`, `node`, and related scripts. These are for human use only — do not run, modify, or remove them.

The worker pool is initialized lazily because eager worker creation during Bun's synchronous plugin setup can deadlock. Application and HTML route builds evaluate in worker subprocesses. Runtime imports evaluate sequentially in the main thread because functions cannot cross IPC and evaluations share the adapter.

## Coding Style & Naming Conventions

- TypeScript, ESM-only (`"type": "module"`).
- Use 2-space indentation and keep functions small and composable (see `src/index.ts`).
- Bun's native type-aware rules and seven JavaScript rules run through `bunfig.toml`. See `docs/linting.md` for their boundaries.
- Prefer no file extensions in internal imports (e.g. `./workerPool`).
- Avoid Node-only APIs; prefer Bun-native equivalents (see `docs/design-decisions.md` constraints section).

## Testing Guidelines

- Framework: Bun’s native test runner (`bun:test`).
- `bunfig.toml` randomizes tests and reruns each test 3 times; expect flaky tests to be exposed.
- Coverage is enforced at 90% for lines, functions, and statements via `bunfig.toml`; generated reports and JUnit output live under `cov/`.
- Naming: `*.concurrent.test.ts` for parallel-safe modules; other tests are sequential.
- Preload files are defined in `bunfig.toml` (`tests/preload.ts`, `tests/happydom.ts`).
- When tests touch upstream fixtures, follow `docs/upstream-testing.md` for updating `vendor/`.

## Commit & Pull Request Guidelines

- This repository defines no local commit-format override. Follow the active user-level commit contract, and do not infer commit, staging, verification, push, or publication authority from this section.
- PRs should include a brief summary, the tests run (or rationale for not running them), and any behavioral changes.
- For changes that affect CSS output, include a short before/after note or fixture update.
- If `vendor/` fixtures change, note the upstream source and version in the PR summary.

## Security & Configuration Notes

- Support Bun `1.4.5`, `1.5.0`, and the `1.5.0` canary. When testing on `1.4.5`, use `BUN_LINT` to select a lint-capable executable.
- Upgrade dependency versions and minimum requirements. Compare the manifest and lockfile with the starting versions before committing. Keep historical compatibility fixtures separate from the package requirements.
- Oxc parses modules that need debug names or source mappings. Bun checks TypeScript, bundles code, and handles CSS.
- The package exports TypeScript source directly; there is no build step for publishing.
- `vendor/**` and `node_modules/**` are excluded from coverage; keep tests focused on `src/`.
