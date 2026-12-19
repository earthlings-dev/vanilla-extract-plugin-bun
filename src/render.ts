/** A graph must load the evaluator and vanilla-extract together so both use the same adapter. */
import { evaluateModule } from './evaluateModule'
import { serializeExports } from './moduleSerializer'
import { renderStyles } from './sourceMap'
import type { BundleResult, CompilePayload, CompileResult } from './worker'

/** Selector rewriting records which compositions the serializer must preserve. */
export async function render(
  payload: CompilePayload,
  { bundledCode, watchFiles, sourceLineMaps, contents, hashes }: BundleResult,
): Promise<CompileResult> {
  const { collector, exports } = await evaluateModule(bundledCode, payload.identOption)
  const styles = renderStyles(collector, payload.rootPath, payload.sourcemap, payload.shareGlobals, contents)
  return {
    type: 'compile',
    module: serializeExports(exports, collector),
    styles,
    watchFiles,
    sourceLineMaps,
    hashes,
  }
}

/** Structured results survive disposal. A live runtime import needs its original closures instead. */
export async function compile(payload: CompilePayload, bundle: BundleResult) {
  if (!payload.isolated) return render(payload, bundle)
  const scope: Record<string, unknown> = {}
  Object.setPrototypeOf(scope, globalThis)
  Object.defineProperty(scope, 'globalThis', { value: scope })
  const graph = new Bun.ModuleGraph({ globals: { globalThis: scope } })
  try {
    const instance = await graph.import<{ render: typeof render }>(import.meta.path)
    return await graph.run(instance.render, payload, bundle)
  } finally {
    graph.dispose()
  }
}
