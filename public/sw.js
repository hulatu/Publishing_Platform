/**
 * 离线壳
 *
 * 目标很克制：断网时还能打开界面、看到已导入的文章和草稿箱。
 * 不做「离线也能生成」—— 那需要把大模型请求也缓存掉，没有意义。
 *
 * 三条策略，各管一件事：
 * - 导航请求 → network-first。在线永远拿最新 HTML，发版后不会卡在旧版本；
 *   断网才回退缓存。这一条是「能不能安全地用 SW」的关键。
 * - /assets/* → cache-first。文件名带内容哈希，内容变了名字就变了，
 *   缓存永远不会命中错的东西。
 * - 其它同源静态资源 → stale-while-revalidate。
 *
 * 跨域请求（AI 接口、图片）一律不碰，直接放行。
 */

// 构建时由 vite.config.ts 的 sw-version 插件替换成 git 短 hash。
// 手改这里没用 —— 下次构建会被覆盖；版本号变了，缓存名跟着变，旧缓存由 activate 清掉。
const VERSION = '__APP_VERSION__'
const SHELL = `shell-${VERSION}`
const RUNTIME = `runtime-${VERSION}`

// 只预缓存入口：assets 的哈希写在 index.html 里，构建时才知道
const SHELL_URLS = ['./', './index.html', './site.webmanifest']

// 懒加载但离线也要能用的 chunk：jszip（「导出全平台」打包 zip 用）。
// 文件名带内容哈希，只有构建完才知道，所以构建时由 vite.config.ts 的
// sw-version 插件扫 dist 注入；开发环境下占位符不会被替换，过滤后为空数组。
const PRECACHE_ASSETS = ['__PRECACHE_ASSETS_JSON__'].filter((u) => u.startsWith('./'))

self.addEventListener('install', (event) => {
  event.waitUntil(
    // 不在这里 skipWaiting：写作工具经常一开就是一整天，
    // 新 SW 立刻接管会删掉旧版本缓存，旧页面随后懒加载的 chunk 可能就 404 了。
    // 等页面提示「新版本可用」，用户点刷新时再通过 message 切换。
    caches.open(SHELL).then((cache) =>
      cache.addAll(SHELL_URLS).then(() =>
        // addAll 只要有一条 404 就整批失败，这里逐条装、失败互不拖累；
        // 预缓存没装上也不该拦住 SW 安装（在线时 jszip 照常网络加载）。
        Promise.allSettled(PRECACHE_ASSETS.map((url) => cache.add(url))),
      ),
    ),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL && k !== RUNTIME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // 图片代理（含体检）是动态结果，而且单张上限 20 MB：
  // 不能进 Cache Storage，否则 runtime 缓存会无限长大，体检结论也会过期。
  if (url.pathname.startsWith('/api/')) return

  // SW 脚本本身、Range 请求（视频 / 音频拖动）交给浏览器网络层。
  if (url.pathname === '/sw.js') return
  if (req.headers.has('range')) return

  // 导航：先网络，失败才吃缓存
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // 只缓存成功的入口：404 / 500 的错误页也写进 ./index.html，
          // 下次断网打开的就是那张错误页。
          if (res.ok) {
            const copy = res.clone()
            caches.open(SHELL).then((c) => c.put('./index.html', copy))
          }
          return res
        })
        .catch(() =>
          caches.match('./index.html').then((hit) => hit || caches.match('./')),
        ),
    )
    return
  }

  // 带哈希的产物：缓存优先，永不失效
  if (url.pathname.indexOf('/assets/') !== -1) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(RUNTIME).then((c) => c.put(req, copy))
            }
            return res
          }),
      ),
    )
    return
  }

  // 图标 / manifest：先用缓存，后台顺手更新
  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(RUNTIME).then((c) => c.put(req, copy))
          }
          return res
        })
        .catch(() => hit)
      return hit || network
    }),
  )
})
