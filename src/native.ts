/** Optional Node-API implementation for simple debug builds. No binary is loaded by default. */
import type { DebugIdResult } from './debugIds'

/** Decline unsupported syntax before applying any label so the general visitor sees the complete original source. */
export function nativeLabels(path: string, source: string): DebugIdResult | undefined {
  const binding: unknown = require(path)
  if (
    !binding ||
    typeof binding !== 'object' ||
    !('labelStyles' in binding) ||
    typeof binding.labelStyles !== 'function'
  )
    throw new TypeError('Expected the vanilla-extract labelStyles addon')
  const invoke = binding.labelStyles as (text: string) => unknown
  const result = invoke(source)
  if (result == null) return
  if (
    typeof result !== 'object' ||
    !('code' in result) ||
    typeof result.code !== 'string' ||
    !('names' in result) ||
    !Array.isArray(result.names) ||
    !('lines' in result) ||
    !Array.isArray(result.lines) ||
    result.names.length !== result.lines.length
  )
    throw new TypeError('Invalid native label result')
  const names: unknown[] = result.names
  const lines: unknown[] = result.lines
  const entries = names.map((name, index) => {
    const line = lines[index]
    if (typeof name !== 'string' || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0)
      throw new TypeError('Invalid native label location')
    return [name, line] as const
  })
  return { code: result.code, sourceLineByDebugId: Object.fromEntries(entries) }
}
