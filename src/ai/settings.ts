/**
 * AI 设置与凭据（启动路径）
 *
 * 只放「首屏和设置页要用、但不发请求」的东西：服务商预设、BYOK 的存取、
 * 预连接。真正的传输实现（超时、SSE、重试、云 SDK）在 `transport.ts`，
 * 只有点「生成」时才动态加载 —— 首屏不该为还没发生的请求付体积。
 *
 * 隐私：Key 只写进本机 localStorage，请求直接从浏览器发往使用者选择的服务商，
 * 不经过本工具的任何服务器（本工具没有服务器）。
 */

export interface ProviderPreset {
  id: string
  name: string
  endpoint: string
  model: string
  /** 该服务是否支持 response_format: json_object */
  jsonMode: boolean
  /** 备选模型，填进 datalist */
  models: string[]
  /** 申请 Key 的地址 */
  consoleUrl: string
  /** 备注：跨域、可用性等 */
  note?: string
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    jsonMode: true,
    models: ['deepseek-chat', 'deepseek-reasoner'],
    consoleUrl: 'https://platform.deepseek.com/api_keys',
    note: '已确认允许浏览器直连，价格低，中文写作表现稳。',
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    endpoint: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2-0905-preview',
    jsonMode: true,
    models: ['kimi-k2-0905-preview', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    jsonMode: true,
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
    consoleUrl: 'https://bigmodel.cn/usercenter/apikeys',
    note: 'glm-4-flash 有免费额度，适合先试。',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    endpoint: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    jsonMode: true,
    models: ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-V3', 'THUDM/glm-4-9b-chat'],
    consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
    note: '一个 Key 可以调很多开源模型。',
  },
  {
    id: 'dashscope',
    name: '通义千问',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    jsonMode: true,
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    consoleUrl: 'https://bailian.console.aliyun.com/',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    jsonMode: true,
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    consoleUrl: 'https://platform.openai.com/api-keys',
    note: '国内网络通常无法直连。',
  },
  {
    id: 'custom',
    name: '自定义',
    endpoint: '',
    model: '',
    jsonMode: true,
    models: [],
    consoleUrl: '',
    note: '任何 OpenAI 兼容接口都可以，包括本地 Ollama / LM Studio / one-api 中转。',
  },
]

export function presetById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}

/* ------------------------------------------------------------------ */
/* BYOK 配置                                                            */
/* ------------------------------------------------------------------ */

export interface ByokSettings {
  /** 预设 id，仅用于 UI 高亮，不参与请求 */
  presetId: string
  endpoint: string
  apiKey: string
  model: string
  /** 该服务是否支持 response_format: json_object */
  jsonMode: boolean
}

const BYOK_KEY = 'dispatch.byok.v1'
/** 关掉「记住 Key」时写这里：关掉标签页就没了 */
const BYOK_SESSION_KEY = 'dispatch.byok.session.v1'
/** 用户的偏好本身不是密钥，永远存 localStorage */
const REMEMBER_KEY = 'dispatch.byok.remember'

const DEEPSEEK = PROVIDER_PRESETS[0]

export const emptyByok: ByokSettings = {
  presetId: DEEPSEEK.id,
  endpoint: DEEPSEEK.endpoint,
  apiKey: '',
  model: DEEPSEEK.model,
  jsonMode: DEEPSEEK.jsonMode,
}

/** 默认记住。关掉之后 Key 只活到这次会话结束 */
export function loadRememberKey(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) !== '0'
  } catch {
    return true
  }
}

export function saveRememberKey(remember: boolean): void {
  try {
    localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0')
  } catch {
    // 存不住就按默认（记住）走，不影响本次使用
  }
}

export function loadByok(): ByokSettings {
  try {
    const raw = localStorage.getItem(BYOK_KEY) ?? sessionStorage.getItem(BYOK_SESSION_KEY)
    if (!raw) return { ...emptyByok }
    const parsed = JSON.parse(raw) as Partial<ByokSettings>
    const merged: ByokSettings = { ...emptyByok, ...parsed }
    // 老版本存的数据没有 presetId：按 endpoint 反查，反查不到就当自定义
    if (!parsed.presetId) {
      const match = PROVIDER_PRESETS.find((p) => p.endpoint && p.endpoint === merged.endpoint)
      merged.presetId = match?.id ?? 'custom'
    }
    return merged
  } catch {
    return { ...emptyByok }
  }
}

/**
 * 保存自带 Key。返回是否真的落盘了。
 *
 * 隐私模式、禁用第三方 Cookie、存储配额耗尽时 `localStorage.setItem` 会抛异常。
 * 静默吞掉会让用户以为存住了，刷新一次才发现要重填 —— 所以要把结果交回给 UI。
 */
export function saveByok(settings: ByokSettings): boolean {
  let ok = false
  try {
    const raw = JSON.stringify(settings)
    if (loadRememberKey()) {
      localStorage.setItem(BYOK_KEY, raw)
      // 免得两份并存，改了偏好之后读到旧的
      sessionStorage.removeItem(BYOK_SESSION_KEY)
    } else {
      sessionStorage.setItem(BYOK_SESSION_KEY, raw)
      localStorage.removeItem(BYOK_KEY)
    }
    ok = true
  } catch {
    // 写不进去不影响本次会话：设置还在内存里，能正常用
  }
  // 预连接是纯优化，跟写盘成功与否无关
  applyPreconnect(settings.endpoint)
  return ok
}

export function clearByok(): boolean {
  try {
    localStorage.removeItem(BYOK_KEY)
    sessionStorage.removeItem(BYOK_SESSION_KEY)
    return true
  } catch {
    return false
  }
}

/** 三项都填了才算配好 */
export function byokConfigured(s: ByokSettings = loadByok()): boolean {
  return Boolean(s.endpoint.trim() && s.apiKey.trim() && s.model.trim())
}

/**
 * 给 AI 服务商的域名预连接。
 *
 * endpoint 是确定的，但浏览器要等第一次 fetch 才去 DNS + TCP + TLS。
 * 访问国内 API 光握手就 100–300ms，而这段时间完全可以和「用户读界面、
 * 选平台、检查合规」重叠掉 —— 插一条 preconnect 就行。
 */
export function applyPreconnect(endpoint: string): void {
  if (typeof document === 'undefined') return

  let origin: string
  try {
    origin = new URL(endpoint).origin
  } catch {
    return
  }
  // 同源没有握手成本；本地 Ollama 之类也不需要
  if (origin === location.origin) return

  // 换服务商时把旧的摘掉，别让 <head> 越堆越多
  document.querySelectorAll('link[data-preconnect]').forEach((node) => {
    if (node.getAttribute('href') !== origin) node.remove()
  })
  if (document.querySelector(`link[data-preconnect][href="${origin}"]`)) return

  const link = document.createElement('link')
  link.rel = 'preconnect'
  link.href = origin
  link.crossOrigin = 'anonymous'
  link.setAttribute('data-preconnect', '1')
  document.head.appendChild(link)
}
