# Measure style compilation

Start with the [plugin tests](plugin-testing.md). A performance report is useful only if the same exports, selectors, and changed values reach the consumer.

## Run a workload

```sh
bun run bench --runs 5 --replacements 500 --output rebuilds.json
bun run bench:longevity --output longevity.json
bun run bench --sizes 32,128 --workers 1,2,4,8 --runs 3 --output pools.json
bun run bench:compare --runs 5 --output comparison.json
bun run bench:native --runs 5 --output native.json
bun run bench --runs 5 --replacements 500 --baseline rebuilds.json --output candidate.json
```

Each output path must be new. Without `--output` the runner writes the JSON report to stdout. Progress goes to stderr. The runner rejects a sample if a child uses a different Bun revision from the parent or if an engine changes versions during a run. The report includes the protocol, CPU, operating system, architecture, Bun revision, runtime versions, plugin versions, graph shape, raw samples, median, and p95. Baseline comparison requires the same workload and machine description while allowing a version upgrade. An increase of more than 15% fails the comparison. Time metrics also require an absolute increase over one millisecond. Repeat small differences on a quiet host before adopting a new baseline.

| Command         | What runs                                                      | What it measures                                                                                        |
| --------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `bench`         | A fresh build and a reused style session                       | Cold compilation, unchanged rebuilds, a leaf edit, a shared token edit, and isolated graph replacements |
| `bench:compare` | This plugin under Bun and the official integrations under Node | Build time, host RSS, and combined JavaScript and CSS transfer sizes                                    |
| `bench:native`  | Debug compilation with and without the local Rust binary       | The cost of passing an Oxc tree through JavaScript on eligible modules                                  |

The reference command uses the [prepared upstream workspace](upstream-testing.md#initial-clone) and `fnm`. Set `--node` to an installed Node version. The reference runner loads the built official plugins from that workspace and resolves each bundler from its plugin. Vite, Rolldown, and esbuild stay outside the published plugin and its dependency manifest.

Each graph contains 1, 32, 128, or 512 independent modules importing one token module. The default is eight labels per module and 32 in the native comparison. Override with `--labels`. The runner alternates target order after an unmeasured warmup, executes the generated module, checks every exported class against the CSS, and verifies edit invalidation counts. A leaf edit recompiles one entry. A shared edit recompiles all importers. Times include bundling the outer graph again.

`buildMs` starts inside the child just before loading the toolchain and includes writing artifacts. `wallMs` also includes launching the process and, for Node, `fnm`. File sizes sum each artifact's raw bytes, default gzip bytes, and Brotli quality 5 bytes separately. `workerBytes` sums the latest available resident memory sample for each Bun worker. It excludes shared-page accounting corrections and is not an instantaneous process-tree peak. The Node targets report only host RSS. The replacement workload samples after every job and compares the last result with the quarter-run sample. A rising high-water mark warrants a longer run.

## Local reference measurements

These are five-sample medians on Linux x64 with Bun `1.5.0` (`9749a871a`), this plugin `0.1.0`, Oxc `0.163.0`, vanilla-extract CSS `1.21.3`, Node `27.0.0-alpha.0.4.0`, Vite `8.3.5` with plugin `5.2.6`, and esbuild `0.28.0` with plugin `2.3.22`. Each Bun pool allowed four workers. The measurements describe these generated graphs and this host.

| Modules | Bun build (ms) | esbuild build (ms) | Vite build (ms) | Bun Brotli (bytes) | esbuild Brotli (bytes) | Vite Brotli (bytes) |
| ------: | -------------: | -----------------: | --------------: | -----------------: | ---------------------: | ------------------: |
|       1 |           64.9 |              178.3 |           657.7 |                178 |                    176 |                 238 |
|      32 |          100.1 |              306.7 |           781.1 |              2,275 |                  2,311 |               2,403 |
|     128 |          155.2 |              568.4 |         1,117.9 |              8,086 |                  8,427 |               8,524 |
|     512 |          403.5 |            1,445.4 |         2,544.0 |             30,978 |                 31,883 |              30,434 |

At 512 modules, Bun built the graph fastest and Vite produced 544 fewer Brotli bytes. Bun had the lowest Brotli totals at 32 and 128 modules. The single-module esbuild output was two bytes smaller than Bun's.

A separate incremental run at 512 modules took 36.7 ms for an unchanged build, 40.9 ms for a leaf edit, and 353.4 ms for a shared token change. The runner checked that these builds compiled zero, one, and 512 style entries, respectively.

The incremental run failed the comparison against an earlier five-sample baseline on Bun `a04efd85d`. The single-module build rose from 50.4 to 68.3 ms, and the wall time rose from 59.4 to 74.1 ms. No edit workload crossed the threshold on `1.5.0`. The baseline and candidate differ in both plugin code and runtime. These samples cannot isolate the cause of the startup difference.

In a three-round sizing run on `a04efd85d` at 128 modules, doubling the pool from four to eight reduced median build time from 175.4 to 165.2 ms while worker RSS rose from 205 to 381 MB. The default pool caps concurrency at four. Pass a measured capacity to `WorkerPool` or `StyleSession` when the workload warrants it.

## Optional Rust labels

The Linux build command needs Rust `1.100` or newer and Cargo. Use `bun run check:native` to check every target, run Clippy with warnings denied, and build the Rust documentation. Run `bun run test:native` to build the release library, test the Rust visitor, and exercise the binary in a Bun worker. The root `bun run format` command uses Bun and nightly Rustfmt. The optional binary stays out of the npm archive.

To opt in from this checkout, pass `nativeAddon: './native/labels.node'` with `identOption: 'debug'`. The safe Rust visitor resolves named `style` imports and module-level declarations through Oxc. Unsupported syntax returns the complete input to the ordinary visitor. Mapped builds always use the full visitor. Production short names bypass both debug paths.

| Modules | Ordinary debug (ms) | Native debug (ms) |
| ------: | ------------------: | ----------------: |
|       1 |                92.3 |              72.9 |
|      32 |               132.9 |             113.5 |
|     128 |               241.1 |             222.4 |
|     512 |               661.9 |             561.3 |

Both paths used Oxc `0.163.0` on Bun `1.5.0`. The release library used Rust `1.100.1`. Each pair produced equal raw, gzip, and Brotli byte counts. The 512-module debug build took 15.2% less time with the native visitor. The reference graphs use 32 eligible calls in each module. Applications that use mostly themes or recipes would still need the general visitor. The measured benefit supports a local opt-in for style-heavy projects. Wider distribution would require measurements on those other workloads and support for each target platform.

## Measure retained memory

On Bun `a04efd85d` the first 500 isolated evaluations took a median 4.62 ms per job. Worker RSS grew by 13.1 MB from the quarter-run sample to the last sample. Extending the run to 3,000 jobs showed continued growth. The worker now asks Bun to collect discarded graphs every 100 isolated jobs. Ordinary builds and runtime imports do not request a collection.

| Completed jobs | Disposal alone (MB) | Disposal and periodic collection (MB) |
| -------------: | ------------------: | ------------------------------------: |
|            500 |                82.0 |                                  64.2 |
|          1,000 |                98.6 |                                  64.4 |
|          2,000 |               133.7 |                                  65.3 |
|          3,000 |               160.6 |                                  65.3 |

The second run peaked at 72.2 MB and took a median 4.15 ms per job. On Bun `1.5.0` (`9749a871a`), a separate 3,000-job run with periodic collection ended at 67.1 MB, peaked at 73.7 MB, and took a median 4.12 ms per job. These samples cannot establish a permanent bound. Inspect the complete `memory` series when changing Bun versions.
