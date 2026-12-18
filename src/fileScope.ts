/**
 * Assign a stable identity to each vanilla-extract source module in the inner build.
 *
 * The CSS package combines the relative path, package name, and declaration counter when it generates a class name.
 * Wrapping only the entry would assign an imported theme's identifiers to the wrong module. Both runtime and static builds wrap every matching input.
 *
 * @module fileScope
 */

import { posix, relative, win32 } from 'node:path'
/** The import and registration each occupy one line. The worker subtracts this offset from Bun's diagnostic locations. */
export const FILE_SCOPE_HEADER_LINES = 2
export interface AddFileScopeParams {
  filePath: string
  packageName: string
  rootPath: string
  source: string
}
/**
 * Register the scope before evaluating declarations and end it after the last statement.
 * Quote both arguments as JavaScript strings so punctuation in a package name or path cannot change the program.
 * If evaluation throws before the footer runs, the evaluator unwinds the outstanding scope.
 */
export function addFileScope({ source, filePath, rootPath, packageName }: AddFileScopeParams): string {
  const normalizedPath = normalizePath(relative(rootPath, filePath))
  // Existing file-scope imports can use the same names as our wrapper.
  const binding = (name: string) => {
    let local = name
    while (source.includes(local)) local = '_' + local
    return { local, specifier: local === name ? name : `${name} as ${local}` }
  }
  const start = binding('setFileScope')
  const end = binding('endFileScope')
  return `\
import { ${start.specifier}, ${end.specifier} } from "@vanilla-extract/css/fileScope";
${start.local}(${JSON.stringify(normalizedPath)}, ${JSON.stringify(packageName)});
${source}
${end.local}();
`
}
/** Keep the same forward-slash spelling on every platform so CSS identifiers stay stable across machines. */
export function normalizePath(filename: string): string {
  return filename.split(win32.sep).join(posix.sep)
}
