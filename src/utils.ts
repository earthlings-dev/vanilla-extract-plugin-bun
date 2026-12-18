/**
 * Recognize style modules and locate the package that owns each input.
 * Keep discovery independent of the working directory so nested packages can supply distinct names for file-scope hashing.
 *
 * @module utils
 */

import { dirname, join, resolve } from 'node:path'
/** Match style scripts, including the `.css.mjs` files shipped by some design systems. Plain CSS and CSS Modules stay with Bun. */
export const CSS_TS_FILTER = /\.css\.(?:[jt]sx?|m[jt]s)$/
/** Preserve an explicit non-script loader such as `text`. Runtime callbacks can omit the loader. */
export function isScriptLoader(loader: string | undefined) {
  return loader === undefined || loader === 'js' || loader === 'jsx' || loader === 'ts' || loader === 'tsx'
}
/** Read the nearest package manifest. An unnamed package or an unavailable manifest produces an empty name. */
export async function findPackageName(filePath: string): Promise<string> {
  const packageJsonPath = await findUp('package.json', filePath)
  if (!packageJsonPath) return ''
  try {
    // Bun.file().json() parses the file as JSON in a single call,
    // avoiding manual readFile + JSON.parse.
    const raw: unknown = await Bun.file(packageJsonPath).json()
    if (raw != null && typeof raw === 'object' && 'name' in raw) {
      return typeof raw.name === 'string' ? raw.name : ''
    }
    return ''
  } catch {
    return ''
  }
}
/** Walk from the source file's directory toward the filesystem root. The closest match wins. */
export async function findUp(filename: string, startDir: string): Promise<null | string> {
  let currentDir = dirname(resolve(startDir))
  while (true) {
    const candidate = join(currentDir, filename)
    // Bun.file().exists() is a non-throwing async check that avoids
    // the overhead of try/catch around fs.access or fs.stat.
    if (await Bun.file(candidate).exists()) {
      return candidate
    }
    const parent = dirname(currentDir)
    if (parent === currentDir) return null
    currentDir = parent
  }
}
