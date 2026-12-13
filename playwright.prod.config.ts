import { defineConfig, devices } from '@playwright/test'

/**
 * 生产构建冒烟。
 *
 * 常规 e2e 跑的是 `npm run dev`：它证明的是源码能跑，不是 `dist` 能跑。
 * `base: './'`、文件名哈希、Service Worker 预缓存这些只在构建产物里成立，
 * 所以这里单独起一个 `vite preview`，把「用户真正下载到的那一份」再走一遍。
 *
 * 独立端口与独立配置：不拖慢日常的 dev 冒烟，也不复用 dev server
 * （否则测到的还是源码）。
 */
const PORT = 5184

export default defineConfig({
  testDir: './e2e',
  testMatch: /prod-smoke\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    permissions: ['clipboard-read', 'clipboard-write'],
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  projects: [{ name: 'chromium-prod', use: { ...devices['Desktop Chrome'] } }],
})
