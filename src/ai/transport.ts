/**
 * AI 传输层（按需加载）
 *
 * BYOK 的流式请求、两段超时、SSE 解析、网络重试，以及云服务的 SDK 适配。
 * 这些代码只有用户真的点「生成」才会用到；首屏和设置页只依赖 `settings.ts`
 * 与 `provider.ts` 里的同步判断，所以这里被动态 import 进来。
 *
 * 隐私：请求从浏览器直接发往使用者选择的服务商，不经过本工具的任何服务器。
 */

import { getCloudClient } from '../cloud/client'
import { isCloudConfigured } from '../cloud/config'
import { byokConfigured, type ByokSettings } from './settings'
import { addUsage, type TokenUsage } from './types'
import type { AIProvider, CompleteOptions, CompleteResult } from './provider'

/* ------------------------------------------------------------------ */
/* 超时                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 首字节超时：连接建立后多久还没收到第一个字节。
 *
 * 网关挂起、代理缓冲、服务端排队，全都表现为「连上了但不吐字」。
 * 没有这个上限就只能干等，用户唯一的出路是刷新页面 —— 已经流出来的半截文案全丢。
 */
const FIRST_BYTE_TIMEOUT = 45_000

/** 空闲超时：已经开始吐字，但两帧之间超过这个间隔。 */
const IDLE_TIMEOUT = 30_000

/**
 * 被我们自己的超时掐断。
 *
 * 必须和「用户主动取消」分开：前者值得重试一次，后者绝对不能重试
 * （用户点了取消，你还偷偷再发一遍请求，是很糟糕的行为）。
 */
export class AITimeoutError extends Error {
  constructor(
    readonly phase: 'first-byte' | 'idle',
    readonly ms: number,
  ) {
    super(
      phase === 'first-byte'
        ? `等了 ${Math.round(ms / 1000)} 秒还没收到第一个字`
        : `数据流中断超过 ${Math.round(ms / 1000)} 秒`,
    )
    this.name = 'AITimeoutError'
  }
}

interface TimeoutGuard {
  signal: AbortSignal
  /** 收到任何字节时调用（含心跳），重置空闲计时 */
  touch: () => void
  /** 是不是被我们掐断的（而不是用户取消） */
  timedOut: () => boolean
  phase: () => 'first-byte' | 'idle'
  dispose: () => void
}

/**
 * 把「外部 signal」和「两段超时」合成一个 signal。
 *
 * 首字节阶段用 FIRST_BYTE_TIMEOUT；第一次 touch 之后切到 IDLE_TIMEOUT，
 * 之后每来一帧就重置。这样「慢但持续有输出」的长文不会被误杀，
 * 「连上就装死」的才会被掐。
 */
function startTimeoutGuard(external?: AbortSignal): TimeoutGuard {
  const ctrl = new AbortController()
  let phase: 'first-byte' | 'idle' = 'first-byte'
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const arm = (ms: number) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      ctrl.abort()
    }, ms)
  }

  const onAbort = () => ctrl.abort()
  if (external) {
    if (external.aborted) ctrl.abort()
    else external.addEventListener('abort', onAbort, { once: true })
  }

  arm(FIRST_BYTE_TIMEOUT)

  return {
    signal: ctrl.signal,
    touch() {
      phase = 'idle'
      arm(IDLE_TIMEOUT)
    },
    timedOut: () => timedOut,
    phase: () => phase,
    dispose() {
      if (timer) clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    },
  }
}

/* ------------------------------------------------------------------ */
/* 错误信息中文化                                                       */
/* ------------------------------------------------------------------ */

export function describeAIError(err: unknown): string {
  if (err instanceof AITimeoutError) {
    const s = Math.round(err.ms / 1000)
    return err.phase === 'first-byte'
      ? `等了 ${s} 秒没收到任何数据。多半是代理或网关把流缓冲住了，也可能服务商在排队。换个网络、或换一家服务商再试。`
      : `数据流中断超过 ${s} 秒，已收到的内容还在。可以点「重新生成」接着来。`
  }

  const anyErr = err as {
    error?: { code?: string; message?: string }
    status?: number
    message?: string
    name?: string
  }
  const code = anyErr?.error?.code ?? ''
  const msg = anyErr?.error?.message ?? anyErr?.message ?? String(err)

  if (anyErr?.name === 'AbortError') return '已取消'
  if (code.startsWith('auth_')) {
    return '云服务鉴权失败：当前域名不在白名单。云服务按 Origin 精确匹配，localhost 无法调用，请发布后再试，或在设置里改用自带 Key。'
  }
  if (code.startsWith('quota_')) return `云服务额度不足或触发限流：${msg}`
  if (code.startsWith('gateway_') || code.startsWith('model_')) {
    return `模型服务暂时不可用：${msg}。可以点「重新生成」再试一次。`
  }
  if (code === 'request_stream_required') return '调用方式错误：该接口只支持流式返回。'
  if (anyErr?.status === 401 || anyErr?.status === 403) {
    return 'API Key 无效或权限不足。到「设置」里检查 Key 是否填对、是否还有余额。'
  }
  if (anyErr?.status === 402) return '账户余额不足，请到服务商后台充值。'
  if (anyErr?.status === 404) {
    return `接口或模型不存在（404）。检查「接口地址」是否少了 /v1，或「模型名」是否拼错。${msg ? `服务商说：${msg}` : ''}`
  }
  if (anyErr?.status === 429) return '触发限流（429）。等一会儿再试，或换一个模型。'
  if (anyErr?.status === 400) return `请求被拒绝（400）：${msg}`
  if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed')) {
    return '网络请求失败。最常见的原因是这家服务不允许浏览器直接跨域调用（CORS）——换 DeepSeek / 智谱 / 硅基流动通常可以，或改用支持 CORS 的中转地址。'
  }
  return msg
}

/* ------------------------------------------------------------------ */
/* 请求工具                                                             */
/* ------------------------------------------------------------------ */

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

/**
 * 逐行解析 SSE，产出每个 data: 负载。
 *
 * onActivity 在「收到任何字节」时触发，包括注释行（`: keep-alive`）——
 * 服务商发心跳就是在说「我还活着」，不该因为心跳不是 data 帧就判定流已死。
 */
async function* readSse(
  body: ReadableStream<Uint8Array>,
  onActivity?: () => void,
): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      onActivity?.()
      buffer += decoder.decode(value, { stream: true })

      let idx: number
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line.startsWith('data:')) yield line.slice(5).trim()
      }
    }
    const tail = buffer.trim()
    if (tail.startsWith('data:')) yield tail.slice(5).trim()
  } finally {
    reader.releaseLock()
  }
}

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: { message?: string }; message?: string }
    return j?.error?.message ?? j?.message ?? `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

/** 把「被中止」翻译成调用方看得懂的错误：用户取消原样抛，超时换成 AITimeoutError */
function asTimeout(err: unknown, guard: TimeoutGuard): unknown {
  if (!guard.timedOut()) return err
  const phase = guard.phase()
  return new AITimeoutError(phase, phase === 'first-byte' ? FIRST_BYTE_TIMEOUT : IDLE_TIMEOUT)
}

/* ------------------------------------------------------------------ */
/* BYOK Provider                                                       */
/* ------------------------------------------------------------------ */

export function createByokProvider(settings: ByokSettings): AIProvider {
  return {
    id: 'byok',
    label: settings.model || '自带 Key',
    available: () => byokConfigured(settings),
    async complete({ system, user, signal, onDelta }) {
      const payload: Record<string, unknown> = {
        model: settings.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: true,
        temperature: 0.55,
      }
      if (settings.jsonMode) payload.response_format = { type: 'json_object' }
      // 让兼容 OpenAI 的服务商在流末尾带 usage；不支持的服务商会忽略这个字段
      payload.stream_options = { include_usage: true }

      const guard = startTimeoutGuard(signal)
      try {
        const res = await fetch(joinUrl(settings.endpoint, '/chat/completions'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${settings.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: guard.signal,
        })

        if (!res.ok || !res.body) {
          const detail = await readErrorDetail(res)
          const err = new Error(detail) as Error & { status?: number }
          err.status = res.status
          throw err
        }

        let text = ''
        let truncated = false
        let usage: TokenUsage | undefined

        for await (const data of readSse(res.body, guard.touch)) {
          if (!data || data === '[DONE]') continue
          try {
            const chunk = JSON.parse(data) as {
              choices?: { delta?: { content?: string }; finish_reason?: string }[]
              usage?: { prompt_tokens?: number; completion_tokens?: number }
            }
            const choice = chunk.choices?.[0]
            const delta = choice?.delta?.content
            if (delta) {
              text += delta
              onDelta?.(delta)
            }
            if (choice?.finish_reason === 'length') truncated = true
            if (chunk.usage) {
              usage = addUsage(usage, {
                input: chunk.usage.prompt_tokens ?? 0,
                output: chunk.usage.completion_tokens ?? 0,
              })
            }
          } catch {
            /* 跳过无法解析的帧 */
          }
        }

        return { text, truncated, usage }
      } catch (err) {
        throw asTimeout(err, guard)
      } finally {
        guard.dispose()
      }
    },
  }
}

/* ------------------------------------------------------------------ */
/* 网络重试                                                             */
/* ------------------------------------------------------------------ */

/** 网络层重试次数（不含首次） */
const NET_RETRIES = 2

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * 这次失败值不值得原样重试。
 *
 * 判断标准只有一个：重试有没有可能得到不同结果。
 * - 超时、限流、5xx、fetch 失败：过几秒网络状况就变了，值得
 * - 401/402/403/404/400：Key 错了、余额没了、模型名拼错了，重试一百次也一样
 */
export function isRetryableAIError(err: unknown): boolean {
  if (err instanceof AITimeoutError) return true
  const status = (err as { status?: number })?.status
  if (status === 429) return true
  if (typeof status === 'number' && status >= 500) return true
  const msg = String((err as { message?: string })?.message ?? err)
  return /Failed to fetch|NetworkError|Load failed|fetch failed|network error/i.test(msg)
}

/**
 * 包一层「网络失败自动重试」。
 *
 * 生成类请求一次要跑几十秒，一次 Failed to fetch（Wi-Fi 切 4G、代理抖一下、
 * 502 网关重启）就整段作废，代价太高。但重试必须用原始 prompt ——
 * 上一次可能一个字都没产出，接不上残文。
 */
export async function completeWithRetry(
  provider: AIProvider,
  opts: CompleteOptions,
  onRetry?: () => void,
): Promise<CompleteResult> {
  let last: unknown
  for (let i = 0; i <= NET_RETRIES; i++) {
    try {
      return await provider.complete(opts)
    } catch (err) {
      last = err
      // 用户主动取消：一次都不重试
      if (opts.signal?.aborted) throw err
      if (!isRetryableAIError(err) || i === NET_RETRIES) throw err
      // 退避加抖动：固定间隔会让同时失败的请求撞在同一个时刻重试
      await sleep(1200 * (i + 1) + Math.random() * 1000)
      onRetry?.()
    }
  }
  throw last
}

/* ------------------------------------------------------------------ */
/* 连接测试                                                             */
/* ------------------------------------------------------------------ */

export interface PingResult {
  ok: boolean
  message: string
  /** 往返毫秒 */
  ms: number
}

/**
 * 用最小代价验证 Key / 地址 / 模型三件套是否可用。
 * 不用流式，只让模型回一个字符，避免浪费额度。
 */
export async function pingByok(settings: ByokSettings): Promise<PingResult> {
  const started = Date.now()
  if (!byokConfigured(settings)) {
    return { ok: false, message: '接口地址、API Key、模型名三项都要填。', ms: 0 }
  }

  // 手动超时：AbortSignal.timeout 在 Safari 16 以下不存在，直接用会抛 TypeError，
  // 结果会被当成「连接失败」，提示全错。手动兜一层（和 fetchOnce 同一套做法）。
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), 20_000)
  try {
    const res = await fetch(joinUrl(settings.endpoint, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages: [{ role: 'user', content: '回复 ok' }],
        max_tokens: 8,
        stream: false,
      }),
      signal: ctrl.signal,
    })

    const ms = Date.now() - started

    if (!res.ok) {
      const detail = await readErrorDetail(res)
      const err = new Error(detail) as Error & { status?: number }
      err.status = res.status
      return { ok: false, message: describeAIError(err), ms }
    }

    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const reply = j?.choices?.[0]?.message?.content?.trim() ?? ''
    return {
      ok: true,
      message: `连接正常，${ms} ms${reply ? `（模型回：${reply.slice(0, 12)}）` : ''}`,
      ms,
    }
  } catch (err) {
    const ms = Date.now() - started
    if (err instanceof Error && err.name === 'TimeoutError') {
      return { ok: false, message: '请求超时 20 秒。地址可能不通，或该服务不允许浏览器直连。', ms }
    }
    return { ok: false, message: describeAIError(err), ms }
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------------------------------------------ */
/* Cloud Provider                                                      */
/* ------------------------------------------------------------------ */

export function createCloudProvider(modelId: string): AIProvider {
  return {
    id: 'cloud',
    label: 'WorkBuddy 云服务（免密钥）',
    available: () => isCloudConfigured() && Boolean(modelId),
    async complete({ system, user, signal, onDelta }) {
      const client = await getCloudClient()
      if (!client) throw new Error('云服务未配置')

      let text = ''
      let truncated = false
      let usage: TokenUsage | undefined

      const guard = startTimeoutGuard(signal)
      try {
        const stream = client.llm.chat.completions.create({
          model: modelId,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          stream: true,
          temperature: 0.55,
          response_format: { type: 'json_object' },
          stream_options: { include_usage: true },
          signal: guard.signal,
        })

        for await (const chunk of stream) {
          guard.touch()
          const choice = chunk.choices?.[0]
          const delta = choice?.delta?.content
          if (delta) {
            text += delta
            onDelta?.(delta)
          }
          if (choice?.finish_reason === 'length') truncated = true
          const u = (chunk as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage
          if (u) {
            usage = addUsage(usage, {
              input: u.prompt_tokens ?? 0,
              output: u.completion_tokens ?? 0,
            })
          }
        }

        return { text, truncated, usage }
      } catch (err) {
        throw asTimeout(err, guard)
      } finally {
        guard.dispose()
      }
    },
  }
}
