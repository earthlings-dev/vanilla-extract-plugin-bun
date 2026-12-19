import { getFileScope } from '@vanilla-extract/css/fileScope'

/**
 * Associate all rules emitted by a synchronous style factory with the original zero-based call line.
 *
 * This helper runs inside the bundled module. The adapter sees the same scope object. Restoring the previous value lets an inner factory finish without taking ownership of later rules in an outer call.
 * The mapper can therefore track short class names without deriving locations from selector text.
 */
export function at<T extends unknown[], R>(line: number, fn: (...args: T) => R, column = 0) {
  return (...args: T) => {
    const scope: ReturnType<typeof getFileScope> & { __veLine?: number; __veColumn?: number } = getFileScope()
    const previous = scope.__veLine
    const previousColumn = scope.__veColumn
    scope.__veColumn = column
    scope.__veLine = line
    try {
      return fn(...args)
    } finally {
      if (previous === undefined) delete scope.__veLine
      else scope.__veLine = previous
      if (previousColumn === undefined) delete scope.__veColumn
      else scope.__veColumn = previousColumn
    }
  }
}
