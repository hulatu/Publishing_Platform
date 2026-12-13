import { expect, test } from '@playwright/test'

/**
 * 生产构建冒烟：只测「源码能跑、构建产物跑不了」的那类问题。
 *
 * - 哈希资源 + `base: './'`：入口能加载，说明 index.html 引用的 chunk 都在
 * - 懒加载 chunk：导出 zip 要走 jszip 的动态 import
 * - Service Worker：预缓存清单在构建时注入，只有 dist 里才有
 */

test('生产构建：加载 → 导入 → 导出 zip', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ad.openPublishOnCopy.v1', '0')
  })

  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  await page.goto('/')
  await page.getByRole('button', { name: '载入示例文章' }).first().click()
  await expect(page.getByRole('heading', { name: '公众号' })).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page.locator('summary', { hasText: '更多' }).click()
  await page.getByRole('button', { name: '导出全平台' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/全平台\.zip$/)

  expect(pageErrors).toEqual([])
})

/**
 * SW 预缓存清单由 `vite.config.ts` 在构建时扫 dist 注入。
 * 这条断言的就是「断网导出」依赖的那个 jszip chunk 真的进了缓存 ——
 * README 里曾把它写成「没预缓存」，文档和实现各说各的。
 */
test('生产构建：SW 预缓存里有 jszip', async ({ page }) => {
  await page.goto('/')

  const cached = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return []
    const ready = await Promise.race([
      navigator.serviceWorker.ready.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
    ])
    if (!ready) return []

    const urls: string[] = []
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) urls.push(request.url)
    }
    return urls
  })

  expect(cached.some((url) => /\/assets\/jszip[^/]*\.js$/.test(url))).toBe(true)
})
