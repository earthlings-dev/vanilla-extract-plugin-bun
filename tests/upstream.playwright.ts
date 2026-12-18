import { resolve } from 'node:path'

import { defineConfig } from '@playwright/test'

import { upstream } from './upstream-helpers'

export default defineConfig({
  testMatch: '*.browser.ts',
  outputDir: resolve(import.meta.dir, '../cov/browser'),
  updateSnapshots: 'none',
  snapshotDir: resolve(upstream, 'tests/e2e/snapshots'),
  snapshotPathTemplate: '{snapshotDir}/{arg}-{projectName}{ext}',
  expect: { toMatchSnapshot: { threshold: 0.2, maxDiffPixelRatio: 0.02 } },
  use: { browserName: 'chromium', channel: 'chromium' },
  projects: [
    { name: 'Desktop - Chromium', use: { viewport: { width: 1200, height: 1080 } } },
    { name: 'Mobile - Chromium', use: { viewport: { width: 414, height: 896 } } },
  ],
})
