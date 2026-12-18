/**
 * Generate an optional JavaScript module for a runtime host that handles `import.meta.hot`.
 *
 * The module publishes the serialized library exports and its CSS. Hot data stores the last applied styles and a separate batch of pending changes.
 * A replacement callback can receive undefined after a syntax error. A multi-dependency callback can contain holes for unchanged imports.
 * A failed update discards the batch. A successful update publishes the pending entries together.
 *
 * This data belongs to the generated module. Browser HTML routes use Bun's CSS loader, while server-side runtime collection uses the application's CSS store.
 *
 * @module hmr
 */
import { dirname, relative } from 'node:path'

import type { CSSCollector } from './adapter'
import { normalizePath } from './fileScope'
import { serializeExports } from './moduleSerializer'

/**
 * Express dependency paths relative to the importing module and keep one slot per distinct dependency.
 * Bun recognizes the direct `import.meta.hot` calls and can remove them during production bundling.
 * @param filePath The stylesheet path relative to the project root.
 * @param exports Live values from the runtime evaluation.
 * @param css The rendered stylesheet to expose as `__ve_css`.
 * @param collector The same collector that tracked composition usage during rendering.
 * @param cssDeps Paths of transitive style inputs relative to the project root.
 */
export function generateHmrModule(
  filePath: string,
  exports: Record<string, unknown>,
  css: string,
  collector: CSSCollector,
  cssDeps: string[],
): string {
  const { functionImports, exportStatements } = serializeExports(exports, collector)
  const dependencies = [...new Set(cssDeps)]
  const directory = dirname(filePath)
  const imports = dependencies.map((dep) => {
    const path = normalizePath(relative(directory, dep))
    return path.startsWith('../') ? path : `./${path}`
  })

  const lines = [
    ...functionImports,
    ...exportStatements,
    `export var __ve_css = ${JSON.stringify(css)};
var __filePath = ${JSON.stringify(filePath)};
var __cssMap = (import.meta.hot.data.__cssMap ??= new Map());
var __pendingUpdates = (import.meta.hot.data.__pendingUpdates ??= new Map());
__cssMap.set(__filePath, __ve_css);

function __flushCss() {
  for (const [file, css] of __pendingUpdates) __cssMap.set(file, css);
  __pendingUpdates.clear();
}

import.meta.hot.dispose(function(data = import.meta.hot.data) {
  data.__previousCss = __cssMap.get(__filePath);
  __cssMap.delete(__filePath);
  __pendingUpdates.delete(__filePath);
});

// Older Bun versions expose prune without invoking its callback.
import.meta.hot.on("bun:beforePrune", function(event) {
  if (event?.paths?.includes(__filePath)) __cssMap.delete(__filePath);
});
import.meta.hot.on("bun:beforeFullReload", __flushCss);
import.meta.hot.on("bun:invalidate", function() { __pendingUpdates.clear(); });
import.meta.hot.on("bun:beforeUpdate", function() { __pendingUpdates.clear(); });
import.meta.hot.on("bun:afterUpdate", __flushCss);
import.meta.hot.on("bun:error", function(error) {
  __pendingUpdates.clear();
  console.error("[vanilla-extract] HMR update failed for " + __filePath, error);
});
import.meta.hot.accept(function(module) {
  if (module && typeof module.__ve_css === "string") __pendingUpdates.set(__filePath, module.__ve_css);
});`,
  ]
  if (imports.length === 1) {
    lines.push(`import.meta.hot.accept(${JSON.stringify(imports[0])}, function(module) {
  if (module && typeof module.__ve_css === "string") __pendingUpdates.set(${JSON.stringify(dependencies[0])}, module.__ve_css);
});`)
  } else if (imports.length > 1) {
    lines.push(`import.meta.hot.accept(${JSON.stringify(imports)}, function(modules) {
  const paths = ${JSON.stringify(dependencies)};
  modules.forEach((module, index) => {
    if (module && typeof module.__ve_css === "string") __pendingUpdates.set(paths[index], module.__ve_css);
  });
});`)
  }
  return lines.join('\n')
}
