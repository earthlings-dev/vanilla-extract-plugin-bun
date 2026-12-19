/** A browser in another process can still be serving fixtures when the unit runner exits. */
import { rmSync } from 'node:fs'
process.once('exit', () => {
  const own = new Bun.Glob(`.tmp-${process.pid}-*`)
  for (const path of own.scanSync({ cwd: import.meta.dir, absolute: true, onlyFiles: false, dot: true })) {
    rmSync(path, { recursive: true, force: true })
  }
})
