import { rm } from 'node:fs/promises'

// Remove fixture directories left by interrupted runs.
for (const path of new Bun.Glob('.tmp-*').scanSync({
  cwd: import.meta.dir,
  absolute: true,
  onlyFiles: false,
  dot: true,
})) {
  await rm(path, { recursive: true, force: true })
}
