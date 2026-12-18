/**
 * Shared evaluation for a live runtime import and a worker's production compilation.
 *
 * Bun caches modules by URL. Give each evaluation a fresh blob URL so the module's top-level style calls run again.
 * The File's TypeScript extension lets Bun execute the module as ESM. The blob avoids a base64 copy of the executable code.
 * Capture the previous file scope before the import so a failure unwinds only this evaluation's scopes.
 *
 * @module evaluateModule
 */
import { removeAdapter, setAdapter } from '@vanilla-extract/css/adapter'
import { endFileScope, getFileScope, hasFileScope } from '@vanilla-extract/css/fileScope'

import { createCollector, createCSSAdapter, type CSSCollector, type IdentOption } from './adapter'

/** Values that stay together until rendering records which class compositions the selectors actually use. */
export interface Evaluation {
  /** Rules, classes, and composition metadata registered during this import. */
  collector: CSSCollector
  /** Live module bindings. Functions still refer to their original closures here. */
  exports: Record<string, unknown>
}

/**
 * Install a fresh adapter and import the bundled module. Return the live namespace together with the recorded rules.
 * Always release the file scopes, adapter, and URL in that order, including when a module throws.
 */
export async function evaluateModule(code: string, identOption: IdentOption): Promise<Evaluation> {
  const previous = hasFileScope() ? getFileScope() : undefined
  const collector = createCollector()
  const url = URL.createObjectURL(new File([code], 'module.ts'))
  try {
    setAdapter(createCSSAdapter(collector, identOption))
    try {
      const exports = (await import(url)) as Record<string, unknown>
      return { collector, exports }
    } finally {
      try {
        // A throwing module can skip the endFileScope call at its footer.
        while (hasFileScope() && getFileScope() !== previous) endFileScope()
      } finally {
        removeAdapter()
      }
    }
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  } finally {
    URL.revokeObjectURL(url)
  }
}
