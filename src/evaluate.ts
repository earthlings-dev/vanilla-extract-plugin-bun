/**
 * Evaluate runtime style modules in import order.
 *
 * The CSS adapter is process-wide. A second asynchronous import could otherwise register its adapter while the first module is still running.
 * The queue stores a completion promise that always resolves. Each caller receives the original result or error, and the next evaluation can start after either outcome.
 *
 * Workers can build multiple inputs concurrently. Only main-thread evaluation needs this queue.
 * @module evaluate
 */
import type { IdentOption } from './adapter'
import { evaluateModule } from './evaluateModule'

export type { Evaluation as DevEvalResult } from './evaluateModule'

let lastEvaluation: Promise<void> = Promise.resolve()

/** Serialize access to the main thread's adapter. A failed module must not block the next one. */
export function evaluateInMainThread(code: string, identOption: IdentOption) {
  const result = lastEvaluation.then(() => evaluateModule(code, identOption))
  lastEvaluation = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}
