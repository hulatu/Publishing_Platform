/**
 * AI Provider
 *
 * 两种可用实现，按优先级自动选择：
 * 1. byok  —— 使用者自己填 OpenAI 兼容 endpoint + key + model，存 localStorage。
 *             这是主路径：任何打开这个网页的人都能填自己的 Key 拿到 AI 能力。
 * 2. cloud —— WorkBuddy 云服务，免密钥。只在发布后的域名下可用（Origin 精确匹配）
 *
 * 都不可用时由调用方降级到 fallback.ts 的本地抽取。
 *
 * 这里只保留启动路径需要的判断（有没有 Key / 用哪个 provider）。真正的传输实现
 * 在 `transport.ts`，由 provider 的 `complete` 在第一次调用时动态加载 ——
 * 打开页面但不生成的人，不用为几十 KB 的流式/重试代码付首屏。
 *
 * 隐私：Key 只写进本机 localStorage，请求直接从浏览器发往使用者选择的服务商，
 * 不经过本工具的任何服务器（本工具没有服务器）。
 */

import { isCloudConfigured } from '../cloud/config'
import { listCloudModels } from '../cloud/client'
import { byokConfigured, loadByok, type ByokSettings } from './settings'
import type { TokenUsage } from './types'

/* ------------------------------------------------------------------ */
/* 对外类型（传输层也从这里取）                                         */
/* ------------------------------------------------------------------ */

export interface CompleteOptions {
  system: string
  user: string
  signal?: AbortSignal
  onDelta?: (text: string) => void
}

export interface CompleteResult {
  text: string
  /** 是否因 max_tokens 被截断（需要重试而不是当成解析失败） */
  truncated: boolean
  /** 服务商返回的 token 用量；不支持 usage 的服务商为 undefined */
  usage?: TokenUsage
}

export interface AIProvider {
  id: 'cloud' | 'byok'
  label: string
  available(): boolean
  complete(opts: CompleteOptions): Promise<CompleteResult>
}

/* ------------------------------------------------------------------ */
/* 云服务模型选择                                                       */
/* ------------------------------------------------------------------ */

const CLOUD_MODEL_KEY = 'dispatch.cloudModel.v1'

/**
 * 这里必须 try/catch：`loadCloudModel` 会在 render 期间被 `resolveProvider` 调到，
 * 而「禁用所有 Cookie」的浏览器里连读 localStorage 都会抛 SecurityError ——
 * 不兜住就是整页白屏，而不是「没有云服务可用」。
 */
export function loadCloudModel(): string {
  try {
    return localStorage.getItem(CLOUD_MODEL_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveCloudModel(id: string): boolean {
  try {
    localStorage.setItem(CLOUD_MODEL_KEY, id)
    return true
  } catch {
    return false
  }
}

/** 拉取云服务模型列表，供设置页选择 */
export async function fetchCloudModels(): Promise<{ id: string; name: string }[]> {
  if (!isCloudConfigured()) return []
  try {
    return await listCloudModels()
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* 惰性 Provider                                                       */
/* ------------------------------------------------------------------ */

/**
 * 返回一个「壳」：可用性可以同步判断，真正的 complete 到调用时才拉传输层。
 *
 * 这样 `resolveProvider()` 仍然能在 render 里同步执行（App 用它判断
 * providerReady），但 timeout / SSE / retry 这些代码不进入首屏包。
 */
function lazyByokProvider(settings: ByokSettings): AIProvider {
  return {
    id: 'byok',
    label: settings.model || '自带 Key',
    available: () => byokConfigured(settings),
    async complete(opts) {
      const { createByokProvider } = await import('./transport')
      return createByokProvider(settings).complete(opts)
    },
  }
}

function lazyCloudProvider(modelId: string): AIProvider {
  return {
    id: 'cloud',
    label: 'WorkBuddy 云服务（免密钥）',
    available: () => isCloudConfigured() && Boolean(modelId),
    async complete(opts) {
      const { createCloudProvider } = await import('./transport')
      return createCloudProvider(modelId).complete(opts)
    },
  }
}

/* ------------------------------------------------------------------ */
/* 选择当前可用的 Provider                                              */
/* ------------------------------------------------------------------ */

export type ProviderMode = 'byok' | 'cloud' | 'none'

export interface ProviderChoice {
  provider: AIProvider | null
  mode: ProviderMode
  /** 为什么没有可用 provider */
  reason: string
}

export function resolveProvider(): ProviderChoice {
  // 自带 Key 优先：使用者明确填了，就用他填的
  const byok = loadByok()
  if (byokConfigured(byok)) {
    return { provider: lazyByokProvider(byok), mode: 'byok', reason: '' }
  }

  const cloudModel = loadCloudModel()
  if (isCloudConfigured() && cloudModel) {
    return { provider: lazyCloudProvider(cloudModel), mode: 'cloud', reason: '' }
  }

  return {
    provider: null,
    mode: 'none',
    reason: '还没有配置大模型。点右上角「设置」，填入任意 OpenAI 兼容服务的 API Key（推荐 DeepSeek），即可获得 AI 改写。',
  }
}
